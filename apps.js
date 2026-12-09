'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const desktop = $('desktop');
  const read = (key, fallback, status) => {
    try {
      const value = workspaceStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch (error) {
      console.error(`Unable to load ${key}:`, error);
      $(status).textContent = 'Saved data could not be loaded. Changes may not persist.';
      return null;
    }
  };
  const save = (key, value, status) => {
    try {
      workspaceStorage.setItem(key, JSON.stringify(value));
      $(status).textContent = 'Saved.';
      return true;
    } catch (error) {
      console.error(`Unable to save ${key}:`, error);
      $(status).textContent = `Unable to save: ${error.message}`;
      return false;
    }
  };

  const canvas = $('paint-canvas');
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let painting = false;
  let previous = null;
  function draw(event) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(canvas.width - 1, Math.floor((event.clientX - rect.left) * canvas.width / rect.width)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.floor((event.clientY - rect.top) * canvas.height / rect.height)));
    ctx.strokeStyle = $('paint-tool').value === 'eraser' ? '#ffffff' : $('paint-color').value;
    ctx.lineWidth = 3;
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo(previous?.x ?? x, previous?.y ?? y);
    ctx.lineTo(x + 0.01, y + 0.01);
    ctx.stroke();
    previous = { x, y };
  }
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    painting = true;
    previous = null;
    canvas.setPointerCapture(event.pointerId);
    draw(event);
  });
  canvas.addEventListener('pointermove', event => { if (painting) draw(event); });
  canvas.addEventListener('pointerup', () => { painting = false; previous = null; });
  canvas.addEventListener('pointercancel', () => { painting = false; previous = null; });
  $('paint-clear').addEventListener('click', () => {
    if (!confirm('Clear the drawing?')) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  });
  $('paint-save').addEventListener('click', () => {
    const filename = prompt('Save PNG on your virtual Desktop as:', 'Drawing.png');
    if (filename === null) return;
    try {
      if (!/^[^/\\\x00-\x1f]{1,90}\.png$/i.test(filename)) throw new Error('Choose a valid filename ending in .png.');
      const directory = `${window.virtualFS.home}/Desktop`;
      const creationWarning = window.virtualFS.create(directory, filename, 'file');
      const writeWarning = window.virtualFS.write(`${directory}/${filename}`, canvas.toDataURL('image/png'));
      if (creationWarning || writeWarning) throw new Error(writeWarning || creationWarning);
      $('paint-status').textContent = `Saved ${filename} to the virtual Desktop.`;
    } catch (error) {
      console.error('Paint save failed:', error);
      $('paint-status').textContent = `Unable to save: ${error.message}`;
    }
  });

  let studio = read('nextstep-studio', {}, 'studio-status');
  if (studio && (typeof studio !== 'object' || Array.isArray(studio))) studio = null;
  function applyStudio() {
    if (!studio) return;
    for (const [field, variable] of [['title', '--title-top'], ['accent', '--window-accent'], ['desktop', '--desktop-color']]) {
      if (/^#[0-9a-f]{6}$/i.test(studio[field] || '')) {
        desktop.style.setProperty(variable, studio[field]);
        $(`studio-${field}`).value = studio[field];
      } else desktop.style.removeProperty(variable);
    }
    desktop.style.backgroundImage = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(studio.wallpaper || '') ? `url("${studio.wallpaper}")` : '';
    if (studio.wallpaper) desktop.style.backgroundSize = 'cover';
    else desktop.style.removeProperty('background-size');
    desktop.dataset.iconStyle = studio.icons === 'mono' ? 'mono' : 'color';
    $('studio-icons').value = desktop.dataset.iconStyle;
    $('studio-sounds').checked = studio.sounds === true;
  }
  applyStudio();
  $('studio-apply').addEventListener('click', () => {
    if (!studio) return;
    studio.title = $('studio-title').value;
    studio.accent = $('studio-accent').value;
    studio.desktop = $('studio-desktop').value;
    studio.icons = $('studio-icons').value;
    studio.sounds = $('studio-sounds').checked;
    applyStudio();
    save('nextstep-studio', studio, 'studio-status');
  });
  $('studio-reset').addEventListener('click', () => {
    if (!studio) return;
    studio = {};
    applyStudio();
    save('nextstep-studio', studio, 'studio-status');
  });
  $('paint-wallpaper').addEventListener('click', () => {
    if (!studio) { $('paint-status').textContent = 'Theme settings could not be loaded.'; return; }
    studio.wallpaper = canvas.toDataURL('image/png');
    applyStudio();
    if (save('nextstep-studio', studio, 'paint-status')) $('paint-status').textContent = 'Drawing set as wallpaper.';
  });
  let audioContext;
  document.addEventListener('click', event => {
    if (!studio?.sounds || !event.target.closest('[data-open], .window-close, .window-minimize')) return;
    try {
      audioContext ||= new AudioContext();
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 620;
      gain.gain.setValueAtTime(0.035, audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.06);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start();
      oscillator.stop(audioContext.currentTime + 0.06);
    } catch (error) {
      console.error('Interface sound failed:', error);
      $('studio-status').textContent = `Interface sound unavailable: ${error.message}`;
    }
  });
  document.querySelectorAll('.swatch').forEach(button => button.addEventListener('click', () => {
    if (!studio) return;
    delete studio.wallpaper;
    applyStudio();
    save('nextstep-studio', studio, 'studio-status');
  }));
  document.querySelectorAll('.theme-swatch').forEach(button => button.addEventListener('click', () => {
    if (!studio) return;
    delete studio.title;
    delete studio.accent;
    applyStudio();
    save('nextstep-studio', studio, 'studio-status');
  }));

  let notes = read('nextstep-stickies', [], 'sticky-status');
  if (notes && !Array.isArray(notes)) notes = null;
  const stickyLayer = document.createElement('div');
  desktop.append(stickyLayer);
  let stickyVisible = true;
  function storeNotes() { if (notes) save('nextstep-stickies', notes, 'sticky-status'); }
  function renderNotes() {
    stickyLayer.replaceChildren();
    if (!notes || !stickyVisible) return;
    notes.forEach(note => {
      const element = document.createElement('div');
      element.className = 'sticky-note';
      element.style.left = `${Math.max(0, Math.min(Number(note.x) || 0, desktop.clientWidth - 180))}px`;
      element.style.top = `${Math.max(0, Math.min(Number(note.y) || 0, desktop.clientHeight - 160))}px`;
      const header = document.createElement('header');
      const title = document.createElement('span');
      title.textContent = 'Sticky Note';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Delete sticky note');
      remove.addEventListener('click', () => {
        if (!confirm('Delete this sticky note?')) return;
        notes = notes.filter(item => item.id !== note.id);
        storeNotes();
        renderNotes();
      });
      header.append(title, remove);
      const text = document.createElement('textarea');
      text.setAttribute('aria-label', 'Sticky note text');
      text.maxLength = 10000;
      text.value = typeof note.text === 'string' ? note.text : '';
      text.addEventListener('input', () => { note.text = text.value; storeNotes(); });
      header.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.target.closest('button')) return;
        const x = event.clientX - element.offsetLeft;
        const y = event.clientY - element.offsetTop;
        header.setPointerCapture(event.pointerId);
        const move = e => {
          note.x = Math.max(0, Math.min(desktop.clientWidth - element.offsetWidth, e.clientX - x));
          note.y = Math.max(0, Math.min(desktop.clientHeight - element.offsetHeight, e.clientY - y));
          element.style.left = `${note.x}px`;
          element.style.top = `${note.y}px`;
        };
        const finish = () => {
          header.removeEventListener('pointermove', move);
          header.removeEventListener('pointerup', finish);
          header.removeEventListener('pointercancel', finish);
          storeNotes();
        };
        header.addEventListener('pointermove', move);
        header.addEventListener('pointerup', finish);
        header.addEventListener('pointercancel', finish);
      });
      element.append(header, text);
      stickyLayer.append(element);
    });
  }
  $('sticky-add').addEventListener('click', () => {
    if (!notes) return;
    if (notes.length >= 30) { $('sticky-status').textContent = 'Maximum 30 notes.'; return; }
    notes.push({ id: crypto.randomUUID(), x: 120 + notes.length * 12, y: 80 + notes.length * 12, text: '' });
    stickyVisible = true;
    storeNotes();
    renderNotes();
  });
  $('sticky-show').addEventListener('click', () => { stickyVisible = true; renderNotes(); });
  $('sticky-hide').addEventListener('click', () => { stickyVisible = false; renderNotes(); });
  window.addEventListener('resize', renderNotes);
  renderNotes();

  let events = read('nextstep-calendar', [], 'calendar-status');
  if (events && !Array.isArray(events)) events = null;
  function renderEvents() {
    $('calendar-list').replaceChildren();
    if (!events) return;
    [...events].sort((a, b) => a.when.localeCompare(b.when)).forEach(item => {
      const row = document.createElement('div');
      const text = document.createElement('span');
      const date = new Date(item.when);
      text.textContent = `${item.done ? '✓ ' : ''}${Number.isNaN(date.getTime()) ? item.when : date.toLocaleString()} — ${item.title} `;
      const done = document.createElement('button');
      done.textContent = item.done ? 'Undo' : 'Done';
      done.addEventListener('click', () => { item.done = !item.done; save('nextstep-calendar', events, 'calendar-status'); renderEvents(); });
      const remove = document.createElement('button');
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => {
        events = events.filter(entry => entry.id !== item.id);
        save('nextstep-calendar', events, 'calendar-status');
        renderEvents();
      });
      row.append(text, done, remove);
      $('calendar-list').append(row);
    });
  }
  $('calendar-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!events) return;
    const title = $('calendar-title').value.trim();
    const date = new Date($('calendar-date').value);
    if (!title || Number.isNaN(date.getTime())) { $('calendar-status').textContent = 'Enter a valid date and title.'; return; }
    events.push({ id: crypto.randomUUID(), title, when: date.toISOString(), done: false, reminded: false });
    save('nextstep-calendar', events, 'calendar-status');
    $('calendar-title').value = '';
    renderEvents();
  });
  function checkReminders() {
    if (!events) return;
    const due = events.filter(item => !item.done && !item.reminded && new Date(item.when).getTime() <= Date.now());
    if (!due.length) return;
    due.forEach(item => { item.reminded = true; });
    save('nextstep-calendar', events, 'calendar-status');
    $('calendar-status').textContent = `Reminder: ${due.map(item => item.title).join(', ')}`;
    window.workspaceWindows.open('calendar');
  }
  renderEvents();
  setInterval(checkReminders, 30000);
  checkReminders();

  let mediaDirectory = `${window.virtualFS.home}/Desktop`;
  let mediaStack = [];
  let mediaMode = 'virtual';
  let objectUrl = null;
  function clearPreview() {
    $('media-preview').replaceChildren();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
  function preview(source, type) {
    clearPreview();
    const element = document.createElement(type.startsWith('image/') ? 'img' : type.startsWith('video/') ? 'video' : 'audio');
    if (element.tagName !== 'IMG') element.controls = true;
    if (element.tagName === 'IMG') element.alt = 'Selected image';
    element.src = source;
    $('media-preview').append(element);
  }
  function addMediaEntry(name, action) {
    const button = document.createElement('button');
    button.textContent = name;
    button.addEventListener('click', action);
    $('media-files').append(button);
  }
  async function renderMedia() {
    $('media-files').replaceChildren();
    clearPreview();
    try {
      if (mediaMode === 'virtual') {
        $('media-path').textContent = mediaDirectory;
        for (const entry of window.virtualFS.list(mediaDirectory)) {
          if (entry.type === 'directory') addMediaEntry(`📁 ${entry.name}`, () => { mediaDirectory = entry.path; renderMedia(); });
          else if (/\.(png|jpe?g|gif|webp|mp4|webm|mp3|wav|ogg)$/i.test(entry.name)) addMediaEntry(entry.name, () => {
            const data = window.virtualFS.read(entry.path);
            const match = /^data:((?:image\/(?:png|jpeg|gif|webp)|video\/(?:mp4|webm)|audio\/(?:mpeg|wav|ogg)));base64,[A-Za-z0-9+/=]+$/.exec(data);
            if (!match) {
              $('media-status').textContent = 'This virtual file is not supported media.';
              return;
            }
            preview(data, match[1]);
          });
        }
      } else {
        const current = mediaStack[mediaStack.length - 1];
        if (!current) throw new Error('Connect or reconnect a Local Drive in File Viewer first.');
        $('media-path').textContent = mediaStack.map(item => item.name).join(' / ');
        for await (const entry of current.values()) {
          if (entry.kind === 'directory') addMediaEntry(`📁 ${entry.name}`, () => { mediaStack.push(entry); renderMedia(); });
          else if (/\.(png|jpe?g|gif|webp|mp4|webm|mp3|wav|ogg)$/i.test(entry.name)) addMediaEntry(entry.name, async () => {
            try {
              const file = await entry.getFile();
              if (!/^(image|audio|video)\//.test(file.type)) throw new Error('Unsupported media type.');
              clearPreview();
              objectUrl = URL.createObjectURL(file);
              const url = objectUrl;
              const element = document.createElement(file.type.startsWith('image/') ? 'img' : file.type.startsWith('video/') ? 'video' : 'audio');
              if (element.tagName !== 'IMG') element.controls = true;
              else element.alt = file.name;
              element.src = url;
              $('media-preview').append(element);
            } catch (error) { $('media-status').textContent = error.message; }
          });
        }
      }
      $('media-status').textContent = 'Select a file or folder.';
    } catch (error) {
      console.error('Media browser failed:', error);
      $('media-status').textContent = error.message;
    }
  }
  $('media-virtual').addEventListener('click', () => { mediaMode = 'virtual'; mediaDirectory = `${window.virtualFS.home}/Desktop`; renderMedia(); });
  $('media-local').addEventListener('click', () => { mediaMode = 'local'; mediaStack = window.localDrive.getRoot() ? [window.localDrive.getRoot()] : []; renderMedia(); });
  $('media-up').addEventListener('click', () => {
    if (mediaMode === 'local') { if (mediaStack.length > 1) mediaStack.pop(); }
    else if (mediaDirectory !== '/') mediaDirectory = mediaDirectory.slice(0, mediaDirectory.lastIndexOf('/')) || '/';
    renderMedia();
  });
  window.addEventListener('virtualfschange', () => { if (mediaMode === 'virtual') renderMedia(); });
  renderMedia();

  async function updateMonitor() {
    const target = $('monitor-data');
    target.replaceChildren();
    const lines = [
      `Open windows: ${[...document.querySelectorAll('[data-window]')].filter(item => !item.hidden && !item.inert).map(item => item.querySelector('.titlebar > span').textContent).join(', ') || 'None'}`,
      `Spotify: ${$('music-title').textContent} — ${$('music-artist').textContent}`,
      `Connection: ${navigator.onLine ? 'Online' : 'Offline'}`
    ];
    if (navigator.storage?.estimate) {
      try {
        const estimate = await navigator.storage.estimate();
        lines.push(`Browser storage: ${Math.round((estimate.usage || 0) / 1024)} KiB used of approximately ${Math.round((estimate.quota || 0) / 1024 / 1024)} MiB available.`);
      } catch (error) { lines.push(`Storage estimate unavailable: ${error.message}`); }
    } else lines.push('Browser storage estimate unavailable.');
    lines.forEach(line => { const row = document.createElement('div'); row.textContent = line; target.append(row); });
  }
  $('monitor-refresh').addEventListener('click', updateMonitor);
  setInterval(() => { if (!$('window-monitor').hidden) updateMonitor(); }, 5000);
  updateMonitor();

  const scoreStatus = 'arcade-status';
  let scores = read('nextstep-arcade-scores', { snake: 0, mines: 0 }, scoreStatus);
  if (scores && (typeof scores !== 'object' || Array.isArray(scores))) scores = null;
  let game = 'snake';
  let snakeTimer = null;
  function startSnake() {
    clearInterval(snakeTimer);
    game = 'snake';
    const board = document.createElement('canvas');
    board.width = 300;
    board.height = 300;
    board.tabIndex = 0;
    board.setAttribute('aria-label', 'Snake game. Use arrow keys or direction buttons.');
    const context = board.getContext('2d');
    const directions = document.createElement('div');
    directions.className = 'app-toolbar';
    $('arcade-game').replaceChildren(board, directions);
    let snake = [{ x: 7, y: 7 }, { x: 6, y: 7 }, { x: 5, y: 7 }];
    let dx = 1, dy = 0, nextX = 1, nextY = 0, food, ended = false;
    function placeFood() {
      const empty = [];
      for (let y = 0; y < 15; y++) for (let x = 0; x < 15; x++) {
        if (!snake.some(part => part.x === x && part.y === y)) empty.push({ x, y });
      }
      return empty[Math.floor(Math.random() * empty.length)];
    }
    food = placeFood();
    function status(message = '') {
      $('arcade-status').textContent = `${message} Score: ${snake.length - 3}. Best: ${scores?.snake ?? 'unavailable'}.`;
    }
    function render() {
      context.fillStyle = '#1c2620'; context.fillRect(0, 0, 300, 300);
      context.fillStyle = '#e69494'; if (food) context.fillRect(food.x * 20 + 2, food.y * 20 + 2, 16, 16);
      context.fillStyle = '#a8d89c'; snake.forEach(part => context.fillRect(part.x * 20 + 1, part.y * 20 + 1, 18, 18));
    }
    function turn(x, y) { if (x !== -dx || y !== -dy) { nextX = x; nextY = y; } }
    const moves = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    board.addEventListener('keydown', event => {
      if (!moves[event.key]) return;
      event.preventDefault();
      turn(...moves[event.key]);
    });
    for (const [label, vector] of [['Up', [0, -1]], ['Left', [-1, 0]], ['Down', [0, 1]], ['Right', [1, 0]]]) {
      const button = document.createElement('button');
      button.className = 'classic-button';
      button.textContent = label;
      button.addEventListener('click', () => turn(...vector));
      directions.append(button);
    }
    function finish(message) {
      ended = true;
      clearInterval(snakeTimer);
      if (scores && snake.length - 3 > scores.snake) {
        scores.snake = snake.length - 3;
        if (!save('nextstep-arcade-scores', scores, scoreStatus)) return;
      }
      status(message);
    }
    function tick() {
      if (ended || $('window-arcade').hidden || $('window-arcade').inert) return;
      dx = nextX; dy = nextY;
      const head = { x: snake[0].x + dx, y: snake[0].y + dy };
      const growing = food && head.x === food.x && head.y === food.y;
      const body = growing ? snake : snake.slice(0, -1);
      if (head.x < 0 || head.x >= 15 || head.y < 0 || head.y >= 15 || body.some(part => part.x === head.x && part.y === head.y)) {
        finish('Game over.'); return;
      }
      snake.unshift(head);
      if (!growing) snake.pop();
      else {
        food = placeFood();
        if (!food) { render(); finish('You win!'); return; }
      }
      render(); status();
    }
    render(); status('Use arrow keys or the buttons.');
    snakeTimer = setInterval(tick, 150);
  }
  function startMines() {
    clearInterval(snakeTimer);
    game = 'mines';
    const cells = Array.from({ length: 81 }, () => ({ mine: false, revealed: false, flagged: false, count: 0 }));
    const grid = document.createElement('div');
    grid.className = 'arcade-board';
    grid.setAttribute('aria-label', 'Minesweeper board');
    const controls = document.createElement('div');
    const flag = document.createElement('input');
    flag.type = 'checkbox';
    flag.id = 'mines-flag';
    const label = document.createElement('label');
    label.append(flag, document.createTextNode(' Flag mode'));
    controls.append(label);
    $('arcade-game').replaceChildren(controls, grid);
    let started = false, ended = false;
    const neighbors = index => {
      const x = index % 9, y = Math.floor(index / 9), result = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((dx || dy) && x + dx >= 0 && x + dx < 9 && y + dy >= 0 && y + dy < 9) result.push((y + dy) * 9 + x + dx);
      }
      return result;
    };
    function populate(first) {
      const available = cells.map((_, index) => index).filter(index => index !== first);
      for (let n = 0; n < 10; n++) {
        const index = Math.floor(Math.random() * available.length);
        cells[available.splice(index, 1)[0]].mine = true;
      }
      cells.forEach((cell, index) => { cell.count = neighbors(index).filter(i => cells[i].mine).length; });
      started = true;
    }
    function reveal(index) {
      const cell = cells[index];
      if (cell.revealed || cell.flagged) return;
      cell.revealed = true;
      if (!cell.mine && !cell.count) neighbors(index).forEach(reveal);
    }
    function render() {
      grid.replaceChildren();
      cells.forEach((cell, index) => {
        const button = document.createElement('button');
        button.textContent = cell.flagged ? '⚑' : cell.revealed ? (cell.mine ? '✹' : cell.count || '') : '';
        button.disabled = cell.revealed || ended;
        button.setAttribute('aria-label', `Row ${Math.floor(index / 9) + 1}, column ${index % 9 + 1}${cell.revealed ? `: ${cell.mine ? 'mine' : cell.count}` : cell.flagged ? ': flagged' : ': covered'}`);
        button.addEventListener('click', () => {
          if (flag.checked) { cell.flagged = !cell.flagged; render(); return; }
          if (!started) populate(index);
          reveal(index);
          if (cell.mine) {
            ended = true;
            cells.forEach(item => { if (item.mine) item.revealed = true; });
            $('arcade-status').textContent = 'Mine hit. Game over.';
          } else if (cells.filter(item => item.revealed).length === 71) {
            ended = true;
            let saved = true;
            if (scores) { scores.mines = (scores.mines || 0) + 1; saved = save('nextstep-arcade-scores', scores, scoreStatus); }
            if (saved) $('arcade-status').textContent = `You win! Wins: ${scores?.mines ?? 'unavailable'}.`;
          }
          render();
        });
        grid.append(button);
      });
    }
    $('arcade-status').textContent = `Clear 10 mines. Wins: ${scores?.mines ?? 'unavailable'}.`;
    render();
  }
  $('arcade-snake').addEventListener('click', startSnake);
  $('arcade-mines').addEventListener('click', startMines);
  $('arcade-new').addEventListener('click', () => { if (game === 'snake') startSnake(); else startMines(); });
  startSnake();

  const chatStatus = $('chat-status');
  if (window.nextstepSession.role === 'guest') {
    $('chat-input').disabled = true;
    $('chat-form').querySelector('button').disabled = true;
    chatStatus.textContent = 'Sign in with an account to post.';
  }
  let chatBusy = false;
  async function chatRequest(path, body) {
    const options = body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.nextstepSession.csrf },
      body: JSON.stringify(body)
    } : {};
    const response = await fetch(path, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Chat request failed (${response.status}).`);
    return data;
  }
  async function refreshChat() {
    if (chatBusy || $('window-chat').hidden || $('window-chat').inert) return;
    chatBusy = true;
    try {
      const { messages } = await chatRequest('/api/chat');
      const list = $('chat-messages');
      const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
      list.replaceChildren();
      for (const message of messages) {
        const row = document.createElement('p');
        const author = document.createElement('strong');
        author.textContent = `${message.author} `;
        const time = document.createElement('small');
        time.textContent = `${new Date(message.created * 1000).toLocaleString()}: `;
        const text = document.createElement('span');
        text.textContent = message.message;
        row.append(author, time, text);
        if (window.nextstepSession.role === 'admin') {
          const remove = document.createElement('button');
          remove.textContent = 'Delete';
          remove.addEventListener('click', async () => {
            if (!confirm('Delete this message?')) return;
            try { await chatRequest('/api/chat-delete', { id: message.id }); await refreshChat(); }
            catch (error) { chatStatus.textContent = error.message; }
          });
          row.append(' ', remove);
        }
        list.append(row);
      }
      if (atBottom) list.scrollTop = list.scrollHeight;
      chatStatus.textContent = window.nextstepSession.role === 'guest' ? 'Sign in with an account to post.' : 'Connected. Showing the latest 100 messages.';
    } catch (error) {
      console.error('Chat refresh failed:', error);
      chatStatus.textContent = error.message;
    } finally { chatBusy = false; }
  }
  $('chat-form').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('chat-input');
    const message = input.value.trim();
    if (!message) return;
    const button = $('chat-form').querySelector('button');
    button.disabled = true;
    try {
      await chatRequest('/api/chat', { message });
      input.value = '';
      await refreshChat();
    } catch (error) {
      console.error('Chat post failed:', error);
      chatStatus.textContent = error.message;
    } finally { button.disabled = false; }
  });
  document.querySelector('[data-open="chat"]').addEventListener('click', () => setTimeout(refreshChat, 0));
  setInterval(refreshChat, 4000);
})();
