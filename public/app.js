(() => {
  const $ = (selector) => document.querySelector(selector);
  const nameInput = $('#player-name');
  const codeInput = $('#room-code');
  const lobby = $('#lobby');
  const game = $('#game');
  const notice = $('#lobby-notice');
  const connectionLabel = $('#connection-label');
  const socket = io({ transports: ['polling', 'websocket'] });

  let playerId = sessionStorage.getItem('arena-player-id');
  if (!playerId) {
    playerId = crypto.randomUUID();
    sessionStorage.setItem('arena-player-id', playerId);
  }
  nameInput.value = localStorage.getItem('arena-player-name') || '';

  let activeState = null;
  let toastTimer;

  const messages = {
    not_found: 'Tuhle místnost se nepodařilo najít. Zkontroluj kód.',
    full: 'Místnost už je plná nebo hra právě probíhá.',
    not_playing: 'Hra ještě nezačala. Počkej na druhého hráče.',
    not_your_turn: 'Teď hraje soupeř. Chvilku vydrž.',
    invalid_move: 'Tohle políčko už je obsazené.',
    invalid_input: 'Zkontroluj přezdívku a kód místnosti.',
    server_error: 'Server právě nemůže požadavek zpracovat. Zkus to znovu.',
    create_failed: 'Místnost se nepodařilo vytvořit. Zkus to znovu.'
  };

  function currentName() {
    const name = nameInput.value.trim().slice(0, 20);
    if (!name) {
      showNotice('Nejdřív si zvol přezdívku.');
      nameInput.focus();
      return '';
    }
    localStorage.setItem('arena-player-name', name);
    return name;
  }

  function showNotice(text) {
    notice.textContent = text;
  }

  function toast(text) {
    const node = $('#toast');
    node.textContent = text;
    node.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('visible'), 2600);
  }

  function enterGame(state) {
    activeState = state;
    sessionStorage.setItem('arena-room-code', state.code);
    lobby.classList.add('hidden');
    game.classList.remove('hidden');
    $('#active-code').textContent = state.code;
    renderState(state);
  }

  function renderState(state) {
    activeState = state;
    const me = state.players.find((player) => player.id === playerId);
    const myMark = me ? (state.players.indexOf(me) === 0 ? 'X' : 'O') : '';
    const isMyTurn = state.turn === playerId;
    const board = $('#board');
    board.replaceChildren();

    state.board.forEach((value, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `cell${value ? ` mark-${value.toLowerCase()}` : ''}`;
      button.setAttribute('role', 'gridcell');
      button.setAttribute('aria-label', value ? `Políčko ${index + 1}: ${value}` : `Políčko ${index + 1}, prázdné`);
      button.disabled = Boolean(value) || state.status !== 'playing' || !isMyTurn;
      button.textContent = value || '';
      button.addEventListener('click', () => {
        socket.emit('game:move', { code: state.code, playerId, cell: index }, (result) => {
          if (!result?.ok) toast(messages[result?.error] || 'Tah se nepodařilo provést.');
        });
      });
      board.append(button);
    });

    const players = $('#player-pills');
    players.replaceChildren();
    state.players.forEach((player, index) => {
      const pill = document.createElement('div');
      pill.className = `player-pill${state.turn === player.id && state.status === 'playing' ? ' active' : ''}`;
      const mark = document.createElement('span');
      mark.className = `player-mark ${index === 0 ? 'mark-x' : 'mark-o'}`;
      mark.textContent = index === 0 ? 'X' : 'O';
      const label = document.createElement('span');
      label.textContent = player.name + (player.id === playerId ? ' (ty)' : '');
      pill.append(mark, label);
      players.append(pill);
    });

    const symbol = $('#turn-symbol');
    const title = $('#status-title');
    const subtitle = $('#status-subtitle');
    if (state.status === 'waiting') {
      symbol.textContent = '…';
      symbol.className = 'turn-symbol waiting-symbol';
      title.textContent = 'Čeká se na soupeře';
      subtitle.textContent = 'Pošli kód místnosti kamarádovi.';
    } else if (state.status === 'finished') {
      const winner = state.players.find((player) => player.id === state.winner);
      const winnerMark = winner ? (state.players.indexOf(winner) === 0 ? 'X' : 'O') : '';
      symbol.textContent = winnerMark;
      symbol.className = `turn-symbol ${winnerMark === 'X' ? 'mark-x' : 'mark-o'}`;
      title.textContent = state.winner === playerId ? 'Vyhrál/a jsi!' : `${winner?.name || 'Soupeř'} vyhrává`;
      subtitle.textContent = 'Dobrá hra. Vytvoř novou místnost a dejte si odvetu.';
    } else if (state.status === 'draw') {
      symbol.textContent = '＝';
      symbol.className = 'turn-symbol waiting-symbol';
      title.textContent = 'Remíza!';
      subtitle.textContent = 'To bylo těsné. Co takhle odveta?';
    } else {
      symbol.textContent = isMyTurn ? myMark : (myMark === 'X' ? 'O' : 'X');
      symbol.className = `turn-symbol ${symbol.textContent === 'X' ? 'mark-x' : 'mark-o'}`;
      title.textContent = isMyTurn ? 'Jsi na tahu' : 'Hraje soupeř';
      const next = state.players.find((player) => player.id === state.turn);
      subtitle.textContent = isMyTurn ? 'Vyber políčko na hrací desce.' : `Teď hraje ${next?.name || 'soupeř'}.`;
    }

    $('#game').classList.toggle('game-finished', ['finished', 'draw'].includes(state.status));
  }

  $('#create-button').addEventListener('click', () => {
    const name = currentName();
    if (!name) return;
    showNotice('');
    socket.emit('room:create', { name, playerId }, (result) => {
      if (!result?.ok) return showNotice(messages[result?.error] || 'Vytvoření hry se nezdařilo.');
      enterGame(result.state);
    });
  });

  $('#join-button').addEventListener('click', () => {
    const name = currentName();
    if (!name) return;
    const code = codeInput.value.trim().toUpperCase();
    showNotice('');
    socket.emit('room:join', { code, name, playerId }, (result) => {
      if (!result?.ok) return showNotice(messages[result?.error] || 'Do místnosti se nepodařilo připojit.');
      enterGame(result.state);
    });
  });

  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  codeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('#join-button').click();
  });

  $('#copy-button').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(activeState.code);
      toast('Kód místnosti zkopírován.');
    } catch {
      toast(`Kód místnosti: ${activeState.code}`);
    }
  });

  $('#leave-button').addEventListener('click', () => {
    sessionStorage.removeItem('arena-room-code');
    activeState = null;
    game.classList.add('hidden');
    lobby.classList.remove('hidden');
    showNotice('');
  });

  socket.on('connect', () => {
    connectionLabel.textContent = 'Připojeno';
    $('.live-dot').classList.add('connected');
    const savedCode = localStorage.getItem('arena-room-code');
    const name = localStorage.getItem('arena-player-name');
    if (savedCode && name) {
      socket.emit('room:join', { code: savedCode, name, playerId }, (result) => {
        if (result?.ok) enterGame(result.state);
        else {
          sessionStorage.removeItem('arena-room-code');
          if (activeState) {
            activeState = null;
            game.classList.add('hidden');
            lobby.classList.remove('hidden');
          }
        }
      });
    }
  });
  socket.on('disconnect', () => {
    connectionLabel.textContent = 'Obnovuji spojení…';
    $('.live-dot').classList.remove('connected');
  });
  socket.on('game:state', (state) => {
    if (activeState?.code === state.code) renderState(state);
  });
})();
