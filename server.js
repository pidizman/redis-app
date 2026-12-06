const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createClient } = require('redis');

const PORT = Number(process.env.PORT || 3000);
const POD_NAME = process.env.POD_NAME || process.env.HOSTNAME || os.hostname();
const COUNTER_KEY = 'redis-pod-demo:counter';
const EVENTS_KEY = 'redis-pod-demo:events';
const PODS_KEY = 'redis-pod-demo:active-pods';
const POD_PREFIX = 'redis-pod-demo:pod:';
const HEARTBEAT_MS = 5_000;
const POD_TTL_SECONDS = 30;

const COUNTER_SCRIPT = `
local value
if ARGV[1] == 'reset' then
  redis.call('SET', KEYS[1], '0')
  value = '0'
else
  value = tostring(redis.call('INCRBY', KEYS[1], tonumber(ARGV[2])))
end
local eventId = redis.call(
  'XADD', KEYS[2], 'MAXLEN', '~', 200, '*',
  'type', ARGV[1], 'delta', ARGV[2], 'value', value,
  'pod', ARGV[3], 'at', ARGV[4]
)
return {value, eventId}
`;

const NOTE_SCRIPT = `
return redis.call(
  'XADD', KEYS[1], 'MAXLEN', '~', 200, '*',
  'type', 'note', 'text', ARGV[1], 'pod', ARGV[2], 'at', ARGV[3]
)
`;

function redisOptions() {
  if (process.env.REDIS_URL) return { url: process.env.REDIS_URL };
  return {
    socket: {
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 6379)
    },
    password: process.env.REDIS_PASSWORD || undefined
  };
}

function streamEvent(id, fields) {
  return {
    id,
    type: fields.type || 'event',
    text: fields.text || '',
    delta: fields.delta === undefined ? null : Number(fields.delta),
    value: fields.value === undefined ? null : Number(fields.value),
    pod: fields.pod || 'unknown',
    at: fields.at || ''
  };
}

async function main() {
  const redis = createClient(redisOptions());
  redis.on('error', (error) => console.error('Redis error:', error.message));
  await redis.connect();

  const startedAt = new Date().toISOString();
  const podKey = `${POD_PREFIX}${POD_NAME}`;

  async function heartbeat() {
    const now = Date.now();
    await redis.multi()
      .zAdd(PODS_KEY, [{ score: now, value: POD_NAME }])
      .hSet(podKey, { pod: POD_NAME, startedAt, lastSeen: String(now) })
      .expire(podKey, POD_TTL_SECONDS)
      .exec();
  }

  async function recordRequest() {
    await Promise.all([
      redis.hIncrBy(podKey, 'requests', 1),
      redis.zAdd(PODS_KEY, [{ score: Date.now(), value: POD_NAME }]),
      redis.expire(podKey, POD_TTL_SECONDS)
    ]);
  }

  await heartbeat();
  const heartbeatTimer = setInterval(() => {
    heartbeat().catch((error) => console.error('Pod heartbeat failed:', error.message));
  }, HEARTBEAT_MS);
  heartbeatTimer.unref();

  const app = express();
  const server = http.createServer(app);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-App-Pod', POD_NAME);
    next();
  });

  app.get('/healthz', (_req, res) => res.status(200).type('text').send('ok'));
  app.get('/readyz', async (_req, res) => {
    try {
      await redis.ping();
      res.status(200).type('text').send('ready');
    } catch {
      res.status(503).type('text').send('redis unavailable');
    }
  });

  app.use('/api', async (_req, _res, next) => {
    try {
      await recordRequest();
      next();
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/pod', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ pod: POD_NAME, request: req.query.request || null, at: new Date().toISOString() });
  });

  app.get('/api/state', async (_req, res, next) => {
    try {
      const now = Date.now();
      await redis.zRemRangeByScore(PODS_KEY, '-inf', now - POD_TTL_SECONDS * 1000);

      const [rawCounter, rows, podNames] = await Promise.all([
        redis.get(COUNTER_KEY),
        redis.xRevRange(EVENTS_KEY, '+', '-', { COUNT: 16 }),
        redis.zRange(PODS_KEY, 0, -1)
      ]);
      const pods = await Promise.all(podNames.map(async (name) => {
        const details = await redis.hGetAll(`${POD_PREFIX}${name}`);
        return {
          name,
          requests: Number(details.requests || 0),
          startedAt: details.startedAt || null,
          lastSeen: Number(details.lastSeen || 0)
        };
      }));

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        counter: Number(rawCounter || 0),
        events: rows.map(({ id, message }) => streamEvent(id, message)).reverse(),
        pods,
        servedBy: POD_NAME,
        redis: 'online',
        updatedAt: new Date().toISOString()
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/counter', async (req, res, next) => {
    const delta = req.body?.delta;
    if (delta !== 1 && delta !== -1) {
      return res.status(400).json({ error: 'delta must be 1 or -1' });
    }

    try {
      const action = delta === 1 ? 'increment' : 'decrement';
      const result = await redis.eval(COUNTER_SCRIPT, {
        keys: [COUNTER_KEY, EVENTS_KEY],
        arguments: [action, String(delta), POD_NAME, new Date().toISOString()]
      });
      res.json({ value: Number(result[0]), eventId: result[1], servedBy: POD_NAME });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/reset', async (_req, res, next) => {
    try {
      const result = await redis.eval(COUNTER_SCRIPT, {
        keys: [COUNTER_KEY, EVENTS_KEY],
        arguments: ['reset', '0', POD_NAME, new Date().toISOString()]
      });
      res.json({ value: Number(result[0]), eventId: result[1], servedBy: POD_NAME });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/notes', async (req, res, next) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 100) : '';
    if (!text) return res.status(400).json({ error: 'Zadej krátkou poznámku.' });

    try {
      const eventId = await redis.eval(NOTE_SCRIPT, {
        keys: [EVENTS_KEY],
        arguments: [text, POD_NAME, new Date().toISOString()]
      });
      res.status(201).json({ eventId, servedBy: POD_NAME });
    } catch (error) {
      next(error);
    }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.use((_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  app.use((error, _req, res, _next) => {
    console.error('Request failed:', error.message);
    res.status(503).json({ error: 'Služba je dočasně nedostupná.' });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Redis Pod Lab listening on ${PORT}; pod=${POD_NAME}`);
  });

  const shutdown = () => {
    clearInterval(heartbeatTimer);
    server.close(async () => {
      try {
        await redis.zRem(PODS_KEY, POD_NAME);
        await redis.del(podKey);
        await redis.quit();
      } finally {
        process.exit(0);
      }
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error) => {
  console.error('Application startup failed:', error);
  process.exit(1);
});
