(() => {
  const $ = (selector) => document.querySelector(selector);
  const redisDot = $('#redis-dot');
  const redisStatus = $('#redis-status');
  const toastNode = $('#toast');
  let toastTimer;
  let polling = false;

  function showToast(message) {
    toastNode.textContent = message;
    toastNode.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastNode.classList.remove('visible'), 2600);
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function markOnline(online) {
    redisDot.classList.toggle('offline', !online);
    redisStatus.textContent = online ? 'Redis připojen' : 'Redis nedostupný';
  }

  function timeLabel(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date);
  }

  function renderPods(pods) {
    const podList = $('#pod-list');
    $('#pod-count').textContent = String(pods.length);
    podList.replaceChildren();

    if (!pods.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Zatím se neohlásil žádný pod.';
      podList.append(empty);
      return;
    }

    [...pods].sort((a, b) => a.name.localeCompare(b.name)).forEach((pod, index) => {
      const row = document.createElement('div');
      row.className = 'pod-row';
      const icon = document.createElement('span');
      icon.className = `pod-icon pod-color-${index % 4}`;
      icon.textContent = 'P';
      const details = document.createElement('div');
      details.className = 'pod-details';
      const name = document.createElement('code');
      name.textContent = pod.name;
      const meta = document.createElement('span');
      meta.textContent = `${pod.requests} API požadavků · start ${timeLabel(pod.startedAt)}`;
      details.append(name, meta);
      const alive = document.createElement('span');
      alive.className = 'pod-alive';
      alive.title = `Poslední heartbeat ${timeLabel(Number(pod.lastSeen))}`;
      row.append(icon, details, alive);
      podList.append(row);
    });
  }

  function eventDescription(event) {
    if (event.type === 'increment') return `Počítadlo +1 → ${event.value}`;
    if (event.type === 'decrement') return `Počítadlo −1 → ${event.value}`;
    if (event.type === 'reset') return 'Počítadlo vynulováno';
    if (event.type === 'note') return event.text;
    return 'Nová událost';
  }

  function renderEvents(events) {
    const list = $('#event-list');
    list.replaceChildren();
    if (!events.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Zatím tu nejsou žádné události.';
      list.append(empty);
      return;
    }

    [...events].reverse().forEach((event) => {
      const row = document.createElement('div');
      row.className = 'event-row';
      const marker = document.createElement('span');
      marker.className = `event-marker event-${event.type}`;
      marker.textContent = event.type === 'note' ? '“' : event.type === 'reset' ? '↺' : '↗';
      const description = document.createElement('div');
      description.className = 'event-description';
      const title = document.createElement('strong');
      title.textContent = eventDescription(event);
      const meta = document.createElement('span');
      meta.textContent = `${event.pod} · ${timeLabel(event.at)}`;
      description.append(title, meta);
      const id = document.createElement('code');
      id.className = 'event-id';
      id.textContent = event.id.split('-').at(-1);
      row.append(marker, description, id);
      list.append(row);
    });
  }

  async function loadState() {
    if (polling) return;
    polling = true;
    try {
      const state = await request('/api/state');
      markOnline(true);
      $('#counter-value').textContent = new Intl.NumberFormat('cs-CZ').format(state.counter);
      $('#served-by').textContent = state.servedBy;
      $('#served-by-footer').textContent = state.servedBy;
      $('#last-updated').textContent = `Aktualizováno ${timeLabel(state.updatedAt)}`;
      renderPods(state.pods);
      renderEvents(state.events);
    } catch (error) {
      markOnline(false);
      $('#last-updated').textContent = 'Čekám na Redis';
    } finally {
      polling = false;
    }
  }

  async function changeCounter(delta) {
    const buttons = [$('#increment-button'), $('#decrement-button'), $('#reset-button')];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await request('/api/counter', {
        method: 'POST',
        body: JSON.stringify({ delta })
      });
      await loadState();
    } catch (error) {
      showToast(error.message);
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  $('#increment-button').addEventListener('click', () => changeCounter(1));
  $('#decrement-button').addEventListener('click', () => changeCounter(-1));
  $('#reset-button').addEventListener('click', async () => {
    if (!window.confirm('Opravdu vynulovat sdílené počítadlo?')) return;
    try {
      await request('/api/reset', { method: 'POST', body: '{}' });
      await loadState();
    } catch (error) {
      showToast(error.message);
    }
  });

  $('#note-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#note-input');
    const text = input.value.trim();
    if (!text) return;
    try {
      await request('/api/notes', { method: 'POST', body: JSON.stringify({ text }) });
      input.value = '';
      await loadState();
    } catch (error) {
      showToast(error.message);
    }
  });

  $('#probe-button').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Testuji pody…';
    try {
      const results = await Promise.all(Array.from({ length: 16 }, (_, index) =>
        request(`/api/pod?request=${Date.now()}-${index}`)
      ));
      const counts = new Map();
      results.forEach(({ pod }) => counts.set(pod, (counts.get(pod) || 0) + 1));
      const resultNode = $('#probe-result');
      resultNode.replaceChildren();
      const summary = document.createElement('span');
      summary.textContent = `16 požadavků obsloužilo ${counts.size} ${counts.size === 1 ? 'pod' : 'pody'}:`;
      resultNode.append(summary);
      counts.forEach((count, pod) => {
        const chip = document.createElement('code');
        chip.textContent = `${pod} × ${count}`;
        resultNode.append(chip);
      });
      await loadState();
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
      button.innerHTML = 'Otestovat rozložení požadavků <span>↗</span>';
    }
  });

  loadState();
  setInterval(loadState, 1800);
})();
