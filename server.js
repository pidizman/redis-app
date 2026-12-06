const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { createClient } = require('redis');
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');

const PORT = Number(process.env.PORT || 3000);
const ROOM_TTL_SECONDS = 12 * 60 * 60;
const ROOM_PREFIX = 'tic-tac-toe:room:';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const JOIN_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return cjson.encode({ok=false, error='not_found'}) end
local room = cjson.decode(raw)
local playerId = ARGV[1]
local playerName = ARGV[2]
local found = false
for _, player in ipairs(room.players) do
  if player.id == playerId then
    player.name = playerName
    found = true
    break
  end
end
if not found then
  if room.status ~= 'waiting' or #room.players >= 2 then
    return cjson.encode({ok=false, error='full'})
  end
  table.insert(room.players, {id=playerId, name=playerName})
  if #room.players == 2 then room.status = 'playing' end
end
redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ARGV[3])
return cjson.encode({ok=true, state=room})
`;

const MOVE_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return cjson.encode({ok=false, error='not_found'}) end
local room = cjson.decode(raw)
local playerId = ARGV[1]
local cell = tonumber(ARGV[2])
if room.status ~= 'playing' then return cjson.encode({ok=false, error='not_playing'}) end
if room.turn ~= playerId then return cjson.encode({ok=false, error='not_your_turn'}) end
local playerIndex = nil
for i, player in ipairs(room.players) do
  if player.id == playerId then playerIndex = i; break end
end
if not playerIndex then return cjson.encode({ok=false, error='not_in_room'}) end
if not cell or cell < 0 or cell > 8 or room.board[cell + 1] ~= cjson.null then
  return cjson.encode({ok=false, error='invalid_move'})
end
local mark = playerIndex == 1 and 'X' or 'O'
room.board[cell + 1] = mark
local wins = {
  {1,2,3}, {4,5,6}, {7,8,9},
  {1,4,7}, {2,5,8}, {3,6,9},
  {1,5,9}, {3,5,7}
}
for _, line in ipairs(wins) do
  if room.board[line[1]] == mark and room.board[line[2]] == mark and room.board[line[3]] == mark then
    room.status = 'finished'
    room.winner = playerId
    break
  end
end
if room.status == 'playing' then
  local full = true
  for i = 1, 9 do if room.board[i] == cjson.null then full = false; break end end
  if full then room.status = 'draw' else room.turn = room.players[playerIndex == 1 and 2 or 1].id end
end
redis.call('SET', KEYS[1], cjson.encode(room), 'EX', ARGV[3])
return cjson.encode({ok=true, state=room})
`;

function normalizeName(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, 20);
}

function normalizePlayerId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(value) ? value : '';
}

function normalizeCode(value) {
  return typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) : '';
}

function parseResult(result) {
  return JSON.parse(result);
}

async function main() {
  const redisOptions = process.env.REDIS_URL
    ? { url: process.env.REDIS_URL }
    : {
        socket: {
          host: process.env.REDIS_HOST || '127.0.0.1',
          port: Number(process.env.REDIS_PORT || 6379)
        },
        password: process.env.REDIS_PASSWORD || undefined
      };
  const pubClient = createClient(redisOptions);
  pubClient.on('error', (error) => console.error('Redis connection error:', error.message));
  const subClient = pubClient.duplicate();
  subClient.on('error', (error) => console.error('Redis subscriber error:', error.message));
  await Promise.all([pubClient.connect(), subClient.connect()]);

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    // Allow polling fallback if the ingress does not pass WebSocket upgrades.
    // Kubernetes ingress affinity keeps polling requests on the same replica.
    transports: ['polling', 'websocket'],
    cors: { origin: process.env.CORS_ORIGIN || true }
  });
  io.adapter(createAdapter(pubClient, subClient));

  app.get('/healthz', (_req, res) => res.status(200).send('ok'));
  app.get('/readyz', async (_req, res) => {
    try {
      await pubClient.ping();
      res.status(200).send('ready');
    } catch {
      res.status(503).send('redis unavailable');
    }
  });
  app.use(express.static(path.join(__dirname, 'public')));
  app.use((_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  async function saveAndBroadcast(roomCode, state) {
    io.to(`room:${roomCode}`).emit('game:state', state);
  }

  io.on('connection', (socket) => {
    socket.on('room:create', async (payload = {}, callback = () => {}) => {
      const name = normalizeName(payload.name);
      const playerId = normalizePlayerId(payload.playerId);
      if (!name || !playerId) return callback({ ok: false, error: 'invalid_input' });

      try {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          let code = '';
          for (let i = 0; i < 6; i += 1) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
          const state = {
            code,
            players: [{ id: playerId, name }],
            board: Array(9).fill(null),
            turn: playerId,
            status: 'waiting',
            winner: null,
            createdAt: new Date().toISOString()
          };
          const created = await pubClient.set(`${ROOM_PREFIX}${code}`, JSON.stringify(state), {
            NX: true,
            EX: ROOM_TTL_SECONDS
          });
          if (created) {
            await socket.join(`room:${code}`);
            callback({ ok: true, state, playerId });
            return;
          }
        }
        callback({ ok: false, error: 'create_failed' });
      } catch (error) {
        console.error('Unable to create room:', error.message);
        callback({ ok: false, error: 'server_error' });
      }
    });

    socket.on('room:join', async (payload = {}, callback = () => {}) => {
      const code = normalizeCode(payload.code);
      const name = normalizeName(payload.name);
      const playerId = normalizePlayerId(payload.playerId);
      if (code.length !== 6 || !name || !playerId) return callback({ ok: false, error: 'invalid_input' });

      try {
        const result = parseResult(await pubClient.eval(JOIN_SCRIPT, {
          keys: [`${ROOM_PREFIX}${code}`],
          arguments: [playerId, name, String(ROOM_TTL_SECONDS)]
        }));
        if (!result.ok) return callback(result);
        await socket.join(`room:${code}`);
        await saveAndBroadcast(code, result.state);
        callback({ ok: true, state: result.state, playerId });
      } catch (error) {
        console.error('Unable to join room:', error.message);
        callback({ ok: false, error: 'server_error' });
      }
    });

    socket.on('game:move', async (payload = {}, callback = () => {}) => {
      const code = normalizeCode(payload.code);
      const playerId = normalizePlayerId(payload.playerId);
      const cell = Number(payload.cell);
      if (code.length !== 6 || !playerId || !Number.isInteger(cell)) {
        return callback({ ok: false, error: 'invalid_input' });
      }

      try {
        const result = parseResult(await pubClient.eval(MOVE_SCRIPT, {
          keys: [`${ROOM_PREFIX}${code}`],
          arguments: [playerId, String(cell), String(ROOM_TTL_SECONDS)]
        }));
        if (!result.ok) return callback(result);
        await saveAndBroadcast(code, result.state);
        callback({ ok: true, state: result.state });
      } catch (error) {
        console.error('Unable to process move:', error.message);
        callback({ ok: false, error: 'server_error' });
      }
    });

    socket.on('disconnect', () => {
      // Room state remains in Redis so a player can reconnect with the same browser.
    });
  });

  server.listen(PORT, '0.0.0.0', () => console.log(`Game server listening on port ${PORT}`));
}

main().catch((error) => {
  console.error('Application startup failed:', error);
  process.exit(1);
});
