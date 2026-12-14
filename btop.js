'use strict';

(() => {
  const terminalWindow = document.getElementById('window-terminal');
  const container = document.getElementById('btop');
  const canvas = document.getElementById('btop-screen');
  const ctx = canvas.getContext('2d');
  const fontSize = 12;
  const fontFamily = 'Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Courier New", monospace';
  const theme = {
    bg: '#111214', fg: '#cccccc', title: '#eeeeee', hi: '#b54040', inactive: '#404040', muted: '#808080',
    selectedBg: '#6a2f2f', selectedFg: '#eeeeee', cpuBox: '#3d7b46', memBox: '#8a882e', netBox: '#423ba5', procBox: '#923535',
    cpu: ['#77ca9b', '#cbc06c', '#dc4c4c'], used: ['#592b26', '#c4554a', '#d9626d'], storage: ['#163350', '#2a77b4', '#74e6fc'],
    alloc: ['#4e5900', '#9db63d', '#c1e060'], download: ['#291f75', '#4f43a3', '#b0a9de'], upload: ['#620665', '#7d4180', '#dcafde']
  };
  const programs = {
    workspace: 'Welcome', files: 'FileViewer', office: 'Office', writer: 'Writer', sheet: 'Spreadsheet', slides: 'Slides',
    browser: 'WebBrowser', templeos: 'TempleOS', windowsxp: 'WindowsXP', notes: 'Notes', terminal: 'Terminal', preferences: 'Preferences',
    users: 'UserManager', system: 'SystemInfo'
  };
  const systemProcesses = [[1, 'mach_init', 'root'], [2, 'kern_loader', 'root'], [18, 'syslogd', 'root'], [23, 'nmserver', 'root'],
    [41, 'lookupd', 'root'], [57, 'WindowServer', 'root'], [63, 'loginwindow', 'root'], [72, 'pbs', null], [88, 'Workspace', null]];
  const lines = {
    '─': [0, 0, 1, 1], '│': [1, 1, 0, 0], '┌': [0, 1, 0, 1], '┐': [0, 1, 1, 0], '└': [1, 0, 0, 1], '┘': [1, 0, 1, 0],
    '├': [1, 1, 0, 1], '┤': [1, 1, 1, 0], '╭': [0, 1, 0, 1, 1], '╮': [0, 1, 1, 0, 1], '╰': [1, 0, 0, 1, 1], '╯': [1, 0, 1, 0, 1]
  };
  const brailleDots = [[0x01, 0, 0], [0x02, 0, 1], [0x04, 0, 2], [0x40, 0, 3], [0x08, 1, 0], [0x10, 1, 1], [0x20, 1, 2], [0x80, 1, 3]];
  const appPids = new Map();
  let pidCounter = 240;
  let shellPid = null;
  let templePid = null;
  let xpPid = null;
  let session = null;

  function nextPid() {
    pidCounter += 1 + Math.floor(Math.random() * 6);
    return pidCounter;
  }

  function hexToRgb(hex) {
    const value = parseInt(hex.slice(1), 16);
    return [value >> 16, (value >> 8) & 255, value & 255];
  }

  function gradient(stops, t) {
    t = Math.min(1, Math.max(0, t));
    const scaled = t * (stops.length - 1);
    const index = Math.min(stops.length - 2, Math.floor(scaled));
    const a = hexToRgb(stops[index]);
    const b = hexToRgb(stops[index + 1]);
    const mix = scaled - index;
    return `rgb(${a.map((value, i) => Math.round(value + (b[i] - value) * mix)).join(', ')})`;
  }

  function formatBytes(bytes, perSecond = false) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = Math.max(0, bytes);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
    const text = unit === 0 ? String(Math.round(value)) : value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0);
    return `${text} ${units[unit]}${perSecond ? '/s' : ''}`;
  }

  function formatUptime(ms) {
    const total = Math.floor(ms / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = String(Math.floor(total / 60) % 60).padStart(2, '0');
    const seconds = String(total % 60).padStart(2, '0');
    return `${hours}:${minutes}:${seconds}`;
  }

  function fit(text, width) {
    if (width <= 0) return '';
    const chars = Array.from(text);
    return chars.length <= width ? text : chars.slice(0, Math.max(0, width - 1)).join('') + '…';
  }

  function createGrid(cols, rows) {
    return { cols, rows, cells: Array.from({ length: cols * rows }, () => ({ ch: ' ', fg: theme.fg, bg: null, bold: false })) };
  }

  function put(grid, x, y, text, fg = theme.fg, options = {}) {
    if (y < 0 || y >= grid.rows) return;
    let column = x;
    for (const ch of Array.from(text)) {
      if (column >= grid.cols) break;
      if (column >= 0) Object.assign(grid.cells[y * grid.cols + column], { ch, fg, bg: options.bg ?? null, bold: Boolean(options.bold) });
      column++;
    }
  }

  function fillBackground(grid, x, y, width, bg) {
    for (let column = x; column < x + width && column < grid.cols; column++) grid.cells[y * grid.cols + column].bg = bg;
  }

  function label(grid, x, y, color, segments) {
    put(grid, x, y, '┐', color);
    let column = x + 1;
    for (const [text, fg, bold] of segments) {
      put(grid, column, y, text, fg, { bold });
      column += Array.from(text).length;
    }
    put(grid, column, y, '┌', color);
    return column + 1;
  }

  function labelWidth(segments) {
    return segments.reduce((sum, [text]) => sum + Array.from(text).length, 2);
  }

  function box(grid, x, y, width, height, color, number, title) {
    for (let column = x + 1; column < x + width - 1; column++) {
      put(grid, column, y, '─', color);
      put(grid, column, y + height - 1, '─', color);
    }
    for (let row = y + 1; row < y + height - 1; row++) {
      put(grid, x, row, '│', color);
      put(grid, x + width - 1, row, '│', color);
    }
    put(grid, x, y, '╭', color);
    put(grid, x + width - 1, y, '╮', color);
    put(grid, x, y + height - 1, '╰', color);
    put(grid, x + width - 1, y + height - 1, '╯', color);
    if (title) label(grid, x + 1, y, color, number ? [[number, theme.hi], [title, theme.title, true]] : [[title, theme.title, true]]);
  }

  function meter(grid, x, y, width, ratio, stops) {
    const filled = Math.round(Math.min(1, Math.max(0, ratio)) * width);
    for (let i = 0; i < width; i++) put(grid, x + i, y, '■', i < filled ? gradient(stops, i / Math.max(1, width - 1)) : theme.inactive);
  }

  function graph(grid, x, y, width, height, history, stops) {
    if (width <= 0 || height <= 0) return;
    const samples = history.slice(-width * 2);
    while (samples.length < width * 2) samples.unshift(0);
    const levels = height * 4;
    for (let column = 0; column < width; column++) {
      const left = Math.round(Math.min(1, samples[column * 2]) * levels);
      const right = Math.round(Math.min(1, samples[column * 2 + 1]) * levels);
      for (let row = 0; row < height; row++) {
        const base = (height - 1 - row) * 4;
        const leftDots = Math.min(4, Math.max(0, left - base));
        const rightDots = Math.min(4, Math.max(0, right - base));
        let bits = 0;
        [0x40, 0x04, 0x02, 0x01].slice(0, leftDots).forEach(bit => { bits |= bit; });
        [0x80, 0x20, 0x10, 0x08].slice(0, rightDots).forEach(bit => { bits |= bit; });
        if (bits) put(grid, x + column, y + row, String.fromCodePoint(0x2800 + bits), gradient(stops, 1 - row / Math.max(1, height - 1)));
      }
    }
  }

  function windowOpen(app) {
    return (!app.hidden && !app.inert) || Boolean(window.workspaceWindows?.isMinimized(app));
  }

  function processes() {
    const user = session.user;
    const list = systemProcesses.map(([pid, name, owner]) => ({ pid, name, user: owner || user, state: 'S', window: '-', kind: 'system' }));
    if (session.role !== 'guest') list.push({ pid: 94, name: 'syncd', user: 'root', state: 'S', window: '-', kind: 'system' });
    const focused = document.activeElement?.closest?.('.window');
    for (const app of document.querySelectorAll('.window[data-window]')) {
      const name = app.dataset.window;
      if (!windowOpen(app)) {
        appPids.delete(name);
        if (name === 'terminal') shellPid = null;
        continue;
      }
      if (!appPids.has(name)) appPids.set(name, nextPid());
      const minimized = Boolean(window.workspaceWindows?.isMinimized(app));
      const title = app.querySelector('.titlebar > span')?.textContent || name;
      list.push({ pid: appPids.get(name), name: programs[name] || name, user, state: app === focused ? 'R' : 'S',
        window: minimized ? `${title} (minimized)` : title, kind: 'app', app });
      if (name === 'terminal') {
        shellPid ??= nextPid();
        session.pid ??= nextPid();
        list.push({ pid: shellPid, name: '-sh', user, state: 'S', window: title, kind: 'shell', app });
        list.push({ pid: session.pid, name: 'btop', user, state: 'R', window: title, kind: 'btop', app });
      }
    }
    const templeState = window.templeState ? window.templeState() : 'off';
    if (templeState === 'off') templePid = null;
    else {
      templePid ??= nextPid();
      list.push({ pid: templePid, name: 'v86-cpu', user, state: templeState === 'running' ? 'R' : 'D', window: 'TempleOS — Virtual Machine',
        kind: 'temple', app: document.getElementById('window-templeos') });
    }
    const xpState = window.windowsXpState ? window.windowsXpState() : 'off';
    if (xpState === 'off') xpPid = null;
    else {
      xpPid ??= nextPid();
      list.push({ pid: xpPid, name: 'v86-cpu', user, state: xpState === 'running' ? 'R' : 'D', window: 'Windows XP — Virtual Machine',
        kind: 'windowsxp', app: document.getElementById('window-windowsxp') });
    }
    return list.sort((a, b) => a.pid - b.pid);
  }

  function setMessage(text) {
    session.message = text;
    session.messageUntil = performance.now() + 2500;
  }

  function kill(process) {
    if (process.kind === 'system' || process.kind === 'shell') {
      setMessage(`kill: (${process.pid}) - Operation not permitted`);
    } else if (process.kind === 'btop') {
      stop();
    } else if (process.kind === 'temple') {
      setMessage(`Sent SIGTERM to v86-cpu (${process.pid})`);
      window.templeShutdown?.();
    } else if (process.kind === 'windowsxp') {
      setMessage(`Sent SIGTERM to v86-cpu (${process.pid})`);
      window.windowsXpShutdown?.().catch(error => console.error('Windows XP shutdown failed:', error));
    } else if (process.app.dataset.window === 'terminal') {
      stop();
      window.workspaceWindows.close(process.app);
    } else {
      if (process.app.dataset.window === 'templeos') window.templeShutdown?.();
      if (process.app.dataset.window === 'windowsxp') window.windowsXpShutdown?.().catch(error => console.error('Windows XP shutdown failed:', error));
      window.workspaceWindows.close(process.app);
      setMessage(`Sent SIGTERM to ${process.name} (${process.pid})`);
    }
  }

  function show(process) {
    const app = process.app;
    if (!app) setMessage(`${process.name} has no window`);
    else window.workspaceWindows.open(app.dataset.window);
  }

  function sample() {
    const now = performance.now();
    const elapsed = now - session.lastSample;
    if (elapsed <= 0) return;
    const load = document.hidden ? session.cpuHistory.at(-1) ?? 0 : Math.min(1, session.busy / elapsed);
    session.busy = 0;
    session.cpuHistory.push(load);
    session.cpu = load;
    for (const [minutes, key] of [[1, 'load1'], [5, 'load5'], [15, 'load15']]) {
      const decay = Math.exp(-elapsed / (minutes * 60000));
      session[key] = session[key] * decay + load * (1 - decay);
    }
    const downloaded = session.bytes - session.lastBytes;
    session.downRate = downloaded / elapsed * 1000;
    session.requestRate = (session.requests - session.lastRequests) / elapsed * 1000;
    session.topDown = Math.max(session.topDown, session.downRate);
    session.netHistory.push(session.downRate);
    session.lastBytes = session.bytes;
    session.lastRequests = session.requests;
    session.fps = session.frames / elapsed * 1000;
    session.frames = 0;
    session.lastSample = now;
    for (const history of [session.cpuHistory, session.netHistory]) if (history.length > 600) history.splice(0, history.length - 600);
    navigator.storage?.estimate?.().then(estimate => { if (session) session.storage = estimate; }).catch(() => {});
  }

  function drawCpu(grid, x, y, width, height) {
    box(grid, x, y, width, height, theme.cpuBox, '¹', 'cpu');
    const clock = new Date().toLocaleTimeString([], { hour12: false });
    put(grid, x + Math.floor((width - clock.length) / 2), y, clock, theme.title, { bold: true });
    const interval = [['-', theme.hi, true], [` ${session.interval}ms `, theme.title], ['+', theme.hi, true]];
    label(grid, x + width - 2 - labelWidth(interval), y, theme.cpuBox, interval);
    const innerWidth = width - 2;
    const innerHeight = height - 2;
    const infoWidth = Math.min(36, Math.max(24, Math.floor(innerWidth * 0.34)));
    const graphWidth = innerWidth - infoWidth - 1;
    graph(grid, x + 1, y + 1, graphWidth, innerHeight, session.cpuHistory, theme.cpu);
    put(grid, x + 2, y + 1, `${Math.round(session.cpu * 100)}% main thread`, theme.muted);
    const infoX = x + width - 1 - infoWidth;
    box(grid, infoX, y + 1, infoWidth, innerHeight, theme.cpuBox, '', 'nextstation');
    const textWidth = infoWidth - 4;
    const rows = [
      () => {
        const percent = `${Math.round(session.cpu * 100)}%`.padStart(4);
        put(grid, infoX + 2, y + 2, 'CPU', theme.title, { bold: true });
        meter(grid, infoX + 6, y + 2, Math.max(1, textWidth - 9), session.cpu, theme.cpu);
        put(grid, infoX + infoWidth - 2 - percent.length, y + 2, percent, theme.title);
      },
      ['Threads', String(navigator.hardwareConcurrency || '?')],
      ['Load AVG', [session.load1, session.load5, session.load15].map(value => value.toFixed(2)).join(' ')],
      ['Frames', `${Math.round(session.fps)} fps`],
      ['Uptime', formatUptime(performance.now())],
      ['Processes', String(session.processCount)]
    ];
    rows.slice(0, innerHeight - 2).forEach((row, index) => {
      if (typeof row === 'function') return row();
      const [name, value] = row;
      put(grid, infoX + 2, y + 2 + index, name, theme.fg);
      put(grid, infoX + infoWidth - 2 - value.length, y + 2 + index, fit(value, textWidth - name.length - 1), theme.title);
    });
  }

  function drawMem(grid, x, y, width, height) {
    box(grid, x, y, width, height, theme.memBox, '²', 'mem');
    const innerWidth = width - 4;
    const rows = [];
    const valueRow = (name, value) => rows.push(row => {
      put(grid, x + 2, row, name, theme.title, { bold: true });
      put(grid, x + 2 + innerWidth - value.length, row, value, theme.title);
    });
    const meterRow = (ratio, stops) => rows.push(row => {
      const percent = `${Math.round(ratio * 100)}%`.padStart(5);
      meter(grid, x + 3, row, innerWidth - percent.length - 2, ratio, stops);
      put(grid, x + 2 + innerWidth - percent.length, row, percent, theme.fg);
    });
    const heap = performance.memory;
    if (heap) {
      valueRow('Heap used:', formatBytes(heap.usedJSHeapSize));
      meterRow(heap.usedJSHeapSize / heap.jsHeapSizeLimit, theme.used);
      valueRow('Heap alloc:', formatBytes(heap.totalJSHeapSize));
      meterRow(heap.totalJSHeapSize / heap.jsHeapSizeLimit, theme.alloc);
      valueRow('Heap limit:', formatBytes(heap.jsHeapSizeLimit));
    } else {
      rows.push(row => put(grid, x + 2, row, fit('JS heap: not reported by this browser', innerWidth), theme.muted));
    }
    if (session.storage?.quota) {
      valueRow('Storage:', `${formatBytes(session.storage.usage || 0)} / ${formatBytes(session.storage.quota)}`);
      meterRow((session.storage.usage || 0) / session.storage.quota, theme.storage);
    }
    if (navigator.deviceMemory) valueRow('Device RAM:', `${navigator.deviceMemory} GiB+`);
    let count = 0;
    let size = 0;
    for (const entry of session.files().values()) {
      if (entry.type === 'file') { count++; size += entry.content.length; }
    }
    valueRow('Files:', `${count} (${formatBytes(size)})`);
    rows.slice(0, height - 2).forEach((draw, index) => draw(y + 1 + index));
  }

  function drawNet(grid, x, y, width, height) {
    box(grid, x, y, width, height, theme.netBox, '³', 'net');
    const innerHeight = height - 2;
    if (innerHeight <= 0) return;
    const statsWidth = 20;
    const graphWidth = width - 2 - statsWidth - 1;
    const scale = Math.max(1024, ...session.netHistory.slice(-graphWidth * 2));
    if (graphWidth >= 8) graph(grid, x + 1, y + 1, graphWidth, innerHeight, session.netHistory.map(value => value / scale), theme.download);
    const statsX = graphWidth >= 8 ? x + width - 1 - statsWidth : x + 2;
    const stats = [
      ['▼ Download', '', theme.download[2]],
      ['  Rate', formatBytes(session.downRate, true), theme.title],
      ['  Top', formatBytes(session.topDown, true), theme.fg],
      ['  Total', formatBytes(session.bytes), theme.fg],
      ['▲ Requests', '', theme.upload[2]],
      ['  Rate', `${session.requestRate.toFixed(1)}/s`, theme.title],
      ['  Total', String(session.requests), theme.fg]
    ];
    stats.slice(0, innerHeight).forEach(([name, value, color], index) => {
      put(grid, statsX, y + 1 + index, name, color, { bold: !value });
      put(grid, statsX + statsWidth - 1 - value.length, y + 1 + index, value, color);
    });
  }

  function drawProc(grid, x, y, width, height) {
    box(grid, x, y, width, height, theme.procBox, '⁴', 'proc');
    const list = processes();
    session.processCount = list.length;
    if (!list.some(process => process.pid === session.selectedPid)) {
      session.selectedPid = list[Math.min(session.selectedIndex ?? 0, list.length - 1)]?.pid;
    }
    const selectedIndex = Math.max(0, list.findIndex(process => process.pid === session.selectedPid));
    session.selectedIndex = selectedIndex;
    const count = `${list.length} procs`;
    label(grid, x + width - 2 - count.length - 2, y, theme.procBox, [[count, theme.title]]);
    const innerWidth = width - 2;
    const columns = { pid: 7, program: Math.min(14, Math.max(8, innerWidth - 28)), user: 10, state: 3 };
    const windowWidth = innerWidth - 1 - columns.pid - columns.program - columns.user - columns.state;
    const header = 'Pid:'.padStart(columns.pid - 1) + ' ' + 'Program:'.padEnd(columns.program) + 'User:'.padEnd(columns.user) +
      'S:'.padEnd(columns.state) + (windowWidth > 6 ? 'Window:' : '');
    put(grid, x + 1, y + 1, fit(header, innerWidth), theme.title, { bold: true });
    const visibleRows = Math.max(0, height - 3);
    session.scroll = Math.min(Math.max(0, session.scroll), Math.max(0, list.length - visibleRows));
    if (selectedIndex < session.scroll) session.scroll = selectedIndex;
    if (selectedIndex >= session.scroll + visibleRows) session.scroll = selectedIndex - visibleRows + 1;
    session.procLayout = { x: x + 1, y: y + 2, width: innerWidth, rows: visibleRows, scroll: session.scroll, list };
    list.slice(session.scroll, session.scroll + visibleRows).forEach((process, index) => {
      const row = y + 2 + index;
      const selected = process.pid === session.selectedPid;
      const text = String(process.pid).padStart(columns.pid - 1) + ' ' + fit(process.name, columns.program - 1).padEnd(columns.program) +
        fit(process.user, columns.user - 1).padEnd(columns.user) + process.state.padEnd(columns.state) +
        (windowWidth > 6 ? fit(process.window, windowWidth) : '');
      const color = selected ? theme.selectedFg : process.kind === 'system' ? theme.muted : theme.fg;
      if (selected) fillBackground(grid, x + 1, row, innerWidth, theme.selectedBg);
      put(grid, x + 1, row, fit(text, innerWidth), color, { bg: selected ? theme.selectedBg : null, bold: selected });
      if (!selected && process.state === 'R') put(grid, x + 1 + columns.pid + columns.program + columns.user, row, 'R', '#0de756');
    });
    const footerY = y + height - 1;
    const prompt = session.confirm ? `Kill ${session.confirm.name} (${session.confirm.pid})? y/n` :
      performance.now() < session.messageUntil ? session.message : '';
    if (prompt) {
      label(grid, x + 2, footerY, theme.procBox, [[fit(prompt, innerWidth - 4), theme.title, true]]);
      return;
    }
    let column = x + 2;
    for (const [key, text] of [['↑↓', ' select'], ['⏎', ' show'], ['k', ' kill'], ['q', ' quit']]) {
      const segments = [[key, theme.hi, true], [text, theme.title]];
      if (column + labelWidth(segments) >= x + width - 1) break;
      column = label(grid, column, footerY, theme.procBox, segments) + 1;
    }
  }

  function render() {
    if (!session || container.hidden) return;
    const { cols, rows } = session;
    const grid = createGrid(cols, rows);
    if (cols < 60 || rows < 18) {
      const message = ['Terminal size too small:', ` Width = ${cols} Height = ${rows}`, '', 'Needed for current config:', ' Width = 60 Height = 18'];
      message.forEach((line, index) => {
        put(grid, Math.max(0, Math.floor((cols - 26) / 2)), Math.floor((rows - message.length) / 2) + index, line,
          index === 1 ? theme.hi : theme.title, { bold: true });
      });
    } else {
      const cpuHeight = Math.max(7, Math.round(rows * 0.34));
      const lowerHeight = rows - cpuHeight;
      const leftWidth = Math.max(30, Math.round(cols * 0.42));
      const memHeight = Math.ceil(lowerHeight * 0.55);
      drawProc(grid, leftWidth, cpuHeight, cols - leftWidth, lowerHeight);
      drawCpu(grid, 0, 0, cols, cpuHeight);
      drawMem(grid, 0, cpuHeight, leftWidth, memHeight);
      drawNet(grid, 0, cpuHeight + memHeight, leftWidth, lowerHeight - memHeight);
    }
    paint(grid);
  }

  function paint(grid) {
    const { cellWidth, cellHeight, offsetX, offsetY } = session;
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    grid.cells.forEach((cell, index) => {
      const px = offsetX + (index % grid.cols) * cellWidth;
      const py = offsetY + Math.floor(index / grid.cols) * cellHeight;
      if (cell.bg) {
        ctx.fillStyle = cell.bg;
        ctx.fillRect(px, py, cellWidth, cellHeight);
      }
      if (cell.ch === ' ') return;
      ctx.fillStyle = ctx.strokeStyle = cell.fg;
      const code = cell.ch.codePointAt(0);
      const connection = lines[cell.ch];
      if (code >= 0x2800 && code <= 0x28ff) {
        const size = Math.max(1.5, Math.min(cellWidth / 2, cellHeight / 4) * 0.72);
        for (const [bit, column, row] of brailleDots) {
          if ((code - 0x2800) & bit) ctx.fillRect(px + (column + 0.5) * cellWidth / 2 - size / 2, py + (row + 0.5) * cellHeight / 4 - size / 2, size, size);
        }
      } else if (connection) {
        const cx = px + Math.floor(cellWidth / 2) + 0.5;
        const cy = py + Math.floor(cellHeight / 2) + 0.5;
        const [up, down, left, right, round] = connection;
        ctx.beginPath();
        if (round) {
          ctx.moveTo(left ? px : px + cellWidth, cy);
          ctx.quadraticCurveTo(cx, cy, cx, up ? py : py + cellHeight);
        } else {
          if (up) { ctx.moveTo(cx, cy); ctx.lineTo(cx, py); }
          if (down) { ctx.moveTo(cx, cy); ctx.lineTo(cx, py + cellHeight); }
          if (left) { ctx.moveTo(cx, cy); ctx.lineTo(px, cy); }
          if (right) { ctx.moveTo(cx, cy); ctx.lineTo(px + cellWidth, cy); }
        }
        ctx.stroke();
      } else if (cell.ch === '■') {
        ctx.fillRect(px + 1, py + cellHeight * 0.3, cellWidth - 2, cellHeight * 0.4);
      } else {
        ctx.font = `${cell.bold ? 'bold ' : ''}${fontSize}px ${fontFamily}`;
        ctx.fillText(cell.ch, px + cellWidth / 2, py + cellHeight / 2 + 0.5);
      }
    });
  }

  function resize() {
    if (!session) return;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.font = `${fontSize}px ${fontFamily}`;
    session.cellWidth = Math.ceil(ctx.measureText('M').width);
    session.cellHeight = Math.ceil(fontSize * 1.3);
    session.cols = Math.floor(width / session.cellWidth);
    session.rows = Math.floor(height / session.cellHeight);
    session.offsetX = Math.floor((width - session.cols * session.cellWidth) / 2);
    session.offsetY = Math.floor((height - session.rows * session.cellHeight) / 2);
    render();
  }

  function tick() {
    if (!session) return;
    const terminalClosed = (terminalWindow.hidden || terminalWindow.inert) && !window.workspaceWindows?.isMinimized(terminalWindow);
    if (terminalClosed) { stop(); return; }
    sample();
    render();
  }

  function moveSelection(delta) {
    const list = session.procLayout?.list || processes();
    const index = Math.min(list.length - 1, Math.max(0, session.selectedIndex + delta));
    session.selectedIndex = index;
    session.selectedPid = list[index]?.pid;
    render();
  }

  function changeInterval(delta) {
    session.interval = Math.min(5000, Math.max(250, session.interval + delta));
    clearInterval(session.timer);
    session.timer = window.setInterval(tick, session.interval);
    render();
  }

  function onKeyDown(event) {
    if (!session) return;
    const key = event.key;
    event.preventDefault();
    event.stopPropagation();
    if (session.confirm) {
      const process = session.confirm;
      if (key === 'y' || key === 'Y' || key === 'Enter') { session.confirm = null; kill(process); }
      else if (key === 'n' || key === 'N' || key === 'Escape') session.confirm = null;
      if (session) render();
      return;
    }
    if (key === 'q' || key === 'Escape' || (event.ctrlKey && key.toLowerCase() === 'c')) stop();
    else if (key === 'ArrowUp') moveSelection(-1);
    else if (key === 'ArrowDown') moveSelection(1);
    else if (key === 'PageUp') moveSelection(-(session.procLayout?.rows || 10));
    else if (key === 'PageDown') moveSelection(session.procLayout?.rows || 10);
    else if (key === 'Home') moveSelection(-Infinity);
    else if (key === 'End') moveSelection(Infinity);
    else if (key === '+' || key === '=') changeInterval(250);
    else if (key === '-' || key === '_') changeInterval(-250);
    else if (key === 'Enter') {
      const process = session.procLayout?.list[session.selectedIndex];
      if (process) show(process);
    } else if (key === 'k' || key === 'Delete') {
      const process = session.procLayout?.list[session.selectedIndex];
      if (process) { session.confirm = process; render(); }
    }
  }

  function cellAt(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.floor((event.clientX - rect.left - session.offsetX) / session.cellWidth),
      y: Math.floor((event.clientY - rect.top - session.offsetY) / session.cellHeight)
    };
  }

  function onPointerDown(event) {
    if (!session?.procLayout) return;
    canvas.focus();
    const { x, y } = cellAt(event);
    const layout = session.procLayout;
    if (x < layout.x || x >= layout.x + layout.width || y < layout.y || y >= layout.y + layout.rows) return;
    const process = layout.list[layout.scroll + y - layout.y];
    if (!process) return;
    if (process.pid === session.selectedPid && event.detail === 2) show(process);
    session.selectedPid = process.pid;
    session.selectedIndex = layout.scroll + y - layout.y;
    render();
  }

  function onWheel(event) {
    if (!session) return;
    event.preventDefault();
    moveSelection(event.deltaY > 0 ? 3 : -3);
  }

  function growWindow() {
    const parent = terminalWindow.offsetParent || document.body;
    const parentRect = parent.getBoundingClientRect();
    const dock = document.querySelector('.dock')?.getBoundingClientRect();
    const rightLimit = dock && dock.width && dock.left > parentRect.left + 400 ? dock.left - parentRect.left - 10 : parent.clientWidth - 10;
    const bottomLimit = parent.clientHeight - 10;
    const width = Math.min(880, rightLimit - 10);
    const height = Math.min(560, bottomLimit - 10);
    const current = { width: terminalWindow.offsetWidth, height: terminalWindow.offsetHeight };
    if (current.width >= width && current.height >= height) return null;
    const style = terminalWindow.style;
    const saved = { width: style.width, height: style.height, left: style.left, top: style.top };
    style.width = `${Math.max(current.width, width)}px`;
    style.height = `${Math.max(current.height, height)}px`;
    const left = Math.min(terminalWindow.offsetLeft, rightLimit - terminalWindow.offsetWidth);
    const top = Math.min(terminalWindow.offsetTop, bottomLimit - terminalWindow.offsetHeight);
    if (left < terminalWindow.offsetLeft) style.left = `${Math.max(10, left)}px`;
    if (top < terminalWindow.offsetTop) style.top = `${Math.max(10, top)}px`;
    return { saved, width: terminalWindow.offsetWidth, height: terminalWindow.offsetHeight };
  }

  function restoreWindow(grown) {
    if (!grown) return;
    if (Math.abs(terminalWindow.offsetWidth - grown.width) > 1 || Math.abs(terminalWindow.offsetHeight - grown.height) > 1) return;
    Object.assign(terminalWindow.style, grown.saved);
  }

  function stop() {
    if (!session) return;
    const current = session;
    session = null;
    clearInterval(current.timer);
    clearInterval(current.sampler);
    cancelAnimationFrame(current.frame);
    current.resizeObserver.disconnect();
    current.resourceObserver?.disconnect();
    canvas.removeEventListener('keydown', onKeyDown);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('wheel', onWheel);
    const hadFocus = container.contains(document.activeElement);
    container.hidden = true;
    restoreWindow(current.grown);
    current.onExit(hadFocus);
  }

  function start({ user, role, files, onExit }) {
    if (session) stop();
    const now = performance.now();
    session = {
      user, role, files, onExit, pid: null, interval: 1000, busy: 0, lastTick: now, lastSample: now,
      cpu: 0, load1: 0, load5: 0, load15: 0, cpuHistory: [], netHistory: [], frames: 0, fps: 0,
      bytes: 0, requests: 0, lastBytes: 0, lastRequests: 0, downRate: 0, requestRate: 0, topDown: 0,
      storage: null, scroll: 0, selectedIndex: 0, selectedPid: null, confirm: null, message: '', messageUntil: 0, processCount: 0
    };
    const navigation = performance.getEntriesByType('navigation')[0];
    if (navigation) { session.bytes += navigation.transferSize || 0; session.requests++; }
    if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('resource')) {
      session.resourceObserver = new PerformanceObserver(list => {
        if (!session) return;
        for (const entry of list.getEntries()) { session.bytes += entry.transferSize || 0; session.requests++; }
      });
      session.resourceObserver.observe({ type: 'resource', buffered: true });
    }
    session.lastBytes = session.bytes;
    session.lastRequests = session.requests;
    session.sampler = window.setInterval(() => {
      const time = performance.now();
      if (!document.hidden) session.busy += Math.max(0, time - session.lastTick - 100 - 2);
      session.lastTick = time;
    }, 100);
    const countFrame = () => { if (!session) return; session.frames++; session.frame = requestAnimationFrame(countFrame); };
    session.frame = requestAnimationFrame(countFrame);
    container.hidden = false;
    session.grown = growWindow();
    session.resizeObserver = new ResizeObserver(resize);
    session.resizeObserver.observe(container);
    canvas.addEventListener('keydown', onKeyDown);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    session.timer = window.setInterval(tick, session.interval);
    navigator.storage?.estimate?.().then(estimate => { if (session) { session.storage = estimate; render(); } }).catch(() => {});
    resize();
    canvas.focus();
  }

  window.nextstepBtop = { start, stop, running: () => Boolean(session) };
})();
