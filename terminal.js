'use strict';

(() => {
  const form = document.getElementById('terminal-form');
  const input = document.getElementById('terminal-input');
  const promptLabel = form.querySelector('label');
  const output = document.getElementById('terminal-output');
  const scroller = document.querySelector('.terminal-scroller');
  const vimEditor = document.getElementById('vim-editor');
  const vimBuffer = document.getElementById('vim-buffer');
  const vimHighlight = document.getElementById('vim-highlight');
  const vimStatus = document.getElementById('vim-status');
  const vimCommandForm = document.getElementById('vim-command-form');
  const vimCommand = document.getElementById('vim-command');
  const storageKey = 'nextstep-terminal-files-v1';
  const shellUser = window.nextstepSession.display_name;
  const home = `/Users/${window.nextstepSession.username}`;
  const history = [];
  const commands = ['ls', 'cd', 'pwd', 'cat', 'echo', 'grep', 'tree', 'history', 'mkdir', 'touch', 'rm', 'rmdir', 'cp', 'mv', 'vim', 'cc', 'k', 'btop',
    'clear', 'fastfetch', 'uname', 'date', 'whoami', 'hostname', 'id', 'open', 'help'];
  const ansiColors = ['#242424', '#e77c85', '#9bdda4', '#eacb87', '#87b9e8', '#d2a4e7', '#8dd8d8', '#dedede',
    '#808080', '#ff9ba5', '#b4f0ba', '#ffe4a0', '#acd4ff', '#e9c2ff', '#b0f3f0', '#ffffff'];
  let foreground = '';
  let background = '';
  let bold = false;
  let historyIndex = 0;
  let cwd = home;
  let canSave = true;
  let savedLocally = false;
  let knownLocalRaw = null;
  const executablePrefix = '\0NEXTSTEP-WASI:';
  let activeJob = null;
  let commandRunning = false;
  let files = new Map([
    ['/', { type: 'directory' }],
    ['/Users', { type: 'directory' }],
    [home, { type: 'directory' }],
    [`${home}/Desktop`, { type: 'directory' }],
    [`${home}/Documents`, { type: 'directory' }],
    [`${home}/ReadMe.txt`, { type: 'file', content: window.nextstepSession.role === 'guest'
      ? 'Welcome to your virtual NeXT workspace.\nGuest files stay in this browser.\n'
      : 'Welcome to your virtual NeXT workspace.\nAccount files sync with the server and are cached in this browser.\n' }],
    ['/etc', { type: 'directory' }],
    ['/etc/motd', { type: 'file', content: 'NeXTSTEP-inspired browser workspace\n' }]
  ]);

  class ShellError extends Error {}

  function indexedColor(index) {
    if (index < 16) return ansiColors[index];
    if (index < 232) {
      const value = index - 16;
      const component = n => n === 0 ? 0 : 55 + n * 40;
      return `rgb(${component(Math.floor(value / 36))}, ${component(Math.floor(value / 6) % 6)}, ${component(value % 6)})`;
    }
    const gray = 8 + (index - 232) * 10;
    return `rgb(${gray}, ${gray}, ${gray})`;
  }

  function print(text) {
    const line = document.createElement('div');
    const sequence = /\x1b\[([0-9;]*)m/g;
    let start = 0;
    function append(value) {
      if (!value) return;
      const span = document.createElement('span');
      span.textContent = value;
      if (foreground) span.style.color = foreground;
      if (background) span.style.backgroundColor = background;
      if (bold) span.style.fontWeight = 'bold';
      line.append(span);
    }
    for (const match of text.matchAll(sequence)) {
      append(text.slice(start, match.index));
      const codes = match[1] ? match[1].split(';').map(Number) : [0];
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        if (code === 0) { foreground = ''; background = ''; bold = false; }
        else if (code === 1) bold = true;
        else if (code === 22) bold = false;
        else if (code === 39) foreground = '';
        else if (code === 49) background = '';
        else if (code >= 30 && code <= 37) foreground = ansiColors[code - 30];
        else if (code >= 90 && code <= 97) foreground = ansiColors[code - 90 + 8];
        else if (code >= 40 && code <= 47) background = ansiColors[code - 40];
        else if (code >= 100 && code <= 107) background = ansiColors[code - 100 + 8];
        else if ((code === 38 || code === 48) && codes[i + 1] === 5 && codes[i + 2] >= 0 && codes[i + 2] <= 255) {
          const color = indexedColor(codes[i + 2]);
          if (code === 38) foreground = color; else background = color;
          i += 2;
        } else if ((code === 38 || code === 48) && codes[i + 1] === 2 &&
            codes.slice(i + 2, i + 5).length === 3 && codes.slice(i + 2, i + 5).every(value => value >= 0 && value <= 255)) {
          const color = `rgb(${codes[i + 2]}, ${codes[i + 3]}, ${codes[i + 4]})`;
          if (code === 38) foreground = color; else background = color;
          i += 4;
        }
      }
      start = match.index + match[0].length;
    }
    append(text.slice(start));
    output.append(line);
  }

  function parent(path) {
    return path.slice(0, path.lastIndexOf('/')) || '/';
  }

  function name(path) {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  function inside(path, directory) {
    return path === directory || path.startsWith(directory === '/' ? '/' : `${directory}/`);
  }

  function parseFiles(data) {
    if (!Array.isArray(data)) throw new Error('Invalid filesystem data');
    const loaded = new Map(data);
    if (loaded.size !== data.length) throw new Error('Duplicate filesystem paths');
    for (const [path, entry] of loaded) {
      if (typeof path !== 'string' || !/^\/(?:[^/]+(?:\/[^/]+)*)?$/.test(path) ||
          path.split('/').some(part => part === '.' || part === '..') ||
          !entry || !['directory', 'file'].includes(entry.type) ||
          (entry.type === 'file' && typeof entry.content !== 'string')) {
        throw new Error('Invalid filesystem entry');
      }
      if (path !== '/' && loaded.get(parent(path))?.type !== 'directory') throw new Error('Missing parent directory');
    }
    if (loaded.get('/')?.type !== 'directory' || loaded.get(home)?.type !== 'directory') throw new Error('Missing home directory');
    return loaded;
  }

  function loadFiles() {
    try {
      const saved = workspaceStorage.getItem(storageKey);
      knownLocalRaw = saved;
      if (saved === null) return;
      files = parseFiles(JSON.parse(saved));
      savedLocally = true;
    } catch (error) {
      canSave = false;
      console.error('Virtual filesystem could not be loaded:', error);
      print('Warning: saved filesystem unavailable or invalid; this session will not be saved.');
    }
  }

  function saveFiles(updated) {
    if (canSave && workspaceStorage.getItem(storageKey) !== knownLocalRaw) {
      throw new ShellError('Files changed in another tab; retry after they refresh.');
    }
    files = updated;
    let warning = '';
    if (!canSave) warning = 'Warning: changes are temporary; browser storage is unavailable.';
    else {
      try {
        const serialized = JSON.stringify([...files]);
        workspaceStorage.setItem(storageKey, serialized);
        knownLocalRaw = serialized;
        savedLocally = true;
      } catch (error) {
        canSave = false;
        console.error('Virtual filesystem could not be saved:', error);
        warning = 'Warning: could not save changes in this browser.';
      }
    }
    window.dispatchEvent(new Event('virtualfschange'));
    queueFileSync();
    return warning;
  }

  function resolve(path, allowMissing = false, tree = files) {
    if (!path) throw new ShellError('No such file or directory');
    if (path === '~' || path.startsWith('~/')) path = home + path.slice(1);
    let current = path.startsWith('/') ? '/' : cwd;
    const parts = path.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      if (tree.get(current)?.type !== 'directory') throw new ShellError(`${current}: Not a directory`);
      const part = parts[i];
      if (part === '.') continue;
      if (part === '..') {
        current = parent(current);
        continue;
      }
      current = current === '/' ? `/${part}` : `${current}/${part}`;
      if (!tree.has(current) && (!allowMissing || i !== parts.length - 1)) {
        throw new ShellError(`${path}: No such file or directory`);
      }
    }
    if (path.endsWith('/') && tree.has(current) && tree.get(current).type !== 'directory') {
      throw new ShellError(`${path}: Not a directory`);
    }
    return current;
  }

  function tokens(line) {
    const result = [];
    let token = '';
    let quote = '';
    let started = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '\\' && quote !== "'") {
        if (i + 1 === line.length) throw new ShellError('Trailing escape');
        if (quote === '"' && !['\\', '"', '$', '`', '\n'].includes(line[i + 1])) token += '\\';
        else token += line[++i];
        started = true;
      } else if (quote) {
        if (char === quote) quote = '';
        else token += char;
      } else if (char === '"' || char === "'") {
        quote = char;
        started = true;
      } else if (/\s/.test(char)) {
        if (started) result.push(token);
        token = '';
        started = false;
      } else if ('>|&;<'.includes(char)) {
        if (started) result.push(token);
        token = '';
        started = false;
        if (char === '>' && line[i + 1] === '>') {
          result.push({ operator: '>>' });
          i++;
        } else {
          result.push({ operator: char });
        }
      } else {
        token += char;
        started = true;
      }
    }
    if (quote) throw new ShellError('Unterminated quote');
    if (started) result.push(token);
    return result;
  }

  function flags(args, allowed) {
    const options = new Set();
    const operands = [];
    let parsing = true;
    for (const arg of args) {
      if (parsing && arg === '--') parsing = false;
      else if (parsing && arg.startsWith('-') && arg !== '-') {
        for (const flag of arg.slice(1)) {
          if (!allowed.includes(flag)) throw new ShellError(`invalid option -- '${flag}'`);
          options.add(flag);
        }
      } else operands.push(arg);
    }
    return { options, operands };
  }

  function requireCount(args, min, max = min) {
    if (args.length < min) throw new ShellError('missing operand');
    if (args.length > max) throw new ShellError('too many operands');
  }

  function listing(path, options, piped = false) {
    const entry = files.get(path);
    if (entry.type === 'file') return name(path);
    const names = [...files.keys()]
      .filter(item => item !== path && parent(item) === path)
      .map(item => name(item))
      .filter(item => options.has('a') || !item.startsWith('.'))
      .sort();
    if (options.has('a')) names.unshift('.', '..');
    if (!options.has('l')) return names.join(piped ? '\n' : '  ');
    return names.map(item => {
      const target = item === '.' ? path : item === '..' ? parent(path) : path === '/' ? `/${item}` : `${path}/${item}`;
      const itemEntry = files.get(target);
      return `${itemEntry.type === 'directory' ? 'drwxr-xr-x' : '-rw-r--r--'}  ${shellUser}  ${item}`;
    }).join('\n');
  }

  function run(command, args, stdin = null, piped = false) {
    switch (command) {
      case 'help':
        return 'Commands: ls, cd, pwd, cat, echo, grep, tree, history, mkdir, touch, rm, rmdir, cp, mv, vim, cc, k, btop,\nclear, fastfetch, uname, date, whoami, hostname, id, open, help\nPipes and > or >> work with text commands. No command chaining or real shell access.';
      case 'fastfetch':
        return `\x1b[95m    _   _      __  __ _____   \x1b[1;96m${shellUser}@nextstation\x1b[0m\n\x1b[95m   | \\ | | ___ \\ \\/ /|_   _|  \x1b[90m-----------------\x1b[0m\n\x1b[95m   |  \\| |/ _ \\ \\  /   | |    \x1b[96mOS:\x1b[0m NeXTSTEP 3.3 (simulated)\n\x1b[95m   | |\\  |  __/ /  \\   | |    \x1b[96mHost:\x1b[0m NeXTstation (1990)\n\x1b[95m   |_| \\_|\\___|/_/\\_\\  |_|    \x1b[96mCPU:\x1b[0m Motorola 68040 @ 25 MHz\n                               \x1b[96mMemory:\x1b[0m 8 MB\n                               \x1b[96mDisplay:\x1b[0m 1120 x 832\n                               \x1b[96mShell:\x1b[0m browser simulation`;
      case 'pwd': requireCount(args, 0); return cwd;
      case 'whoami': requireCount(args, 0); return shellUser;
      case 'hostname': requireCount(args, 0); return 'nextstation';
      case 'id': requireCount(args, 0); return `uid=1000(${shellUser}) gid=1000(${shellUser}) groups=1000(${shellUser})`;
      case 'date': requireCount(args, 0); return new Date().toString();
      case 'uname':
        if (args.length === 0) return 'NeXT';
        if (args.length === 1 && args[0] === '-a') return 'NeXT nextstation 3.3 simulated m68k';
        throw new ShellError('usage: uname [-a]');
      case 'echo': {
        const escapes = args[0] === '-e';
        const text = (escapes ? args.slice(1) : args).join(' ');
        if (!escapes) return text;
        const replacements = { e: '\x1b', '033': '\x1b', x1b: '\x1b', x1B: '\x1b', n: '\n', t: '\t', r: '\r', '\\': '\\' };
        return text.replace(/\\(033|x1[bB]|[entr\\])/g, (_, key) => replacements[key]);
      }
      case 'cd': {
        requireCount(args, 0, 1);
        const path = resolve(args.length ? args[0] : home);
        if (files.get(path).type !== 'directory') throw new ShellError(`${args[0]}: Not a directory`);
        cwd = path;
        return '';
      }
      case 'ls': {
        const { options, operands } = flags(args, 'al');
        requireCount(operands, 0, 1);
        return listing(resolve(operands.length ? operands[0] : '.'), options, piped);
      }
      case 'cat': {
        if (!args.length && stdin !== null) return stdin;
        requireCount(args, 1, Infinity);
        return args.map(arg => {
          const entry = files.get(resolve(arg));
          if (entry.type !== 'file') throw new ShellError(`${arg}: Is a directory`);
          if (entry.content.startsWith(executablePrefix)) throw new ShellError(`${arg}: Binary executable`);
          return entry.content;
        }).join('');
      }
      case 'grep': {
        const { options, operands } = flags(args, 'invF');
        requireCount(operands, 1, Infinity);
        const pattern = operands[0];
        let expression;
        try {
          expression = new RegExp(options.has('F') ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern, options.has('i') ? 'i' : '');
        } catch (error) {
          throw new ShellError(`grep: invalid pattern: ${error.message}`);
        }
        const sources = operands.slice(1);
        if (!sources.length && stdin === null) throw new ShellError('grep: provide a file or pipe input');
        const inputs = sources.length ? sources.map(path => [path, run('cat', [path])]) : [['', stdin]];
        let result = '';
        for (const [path, text] of inputs) {
          const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
          lines.forEach((line, index) => {
            const content = line.endsWith('\n') ? line.slice(0, -1) : line;
            if (expression.test(content) !== options.has('v')) {
              const prefix = (sources.length > 1 ? `${path}:` : '') + (options.has('n') ? `${index + 1}:` : '');
              result += `${prefix}${content}\n`;
            }
          });
        }
        return result;
      }
      case 'tree': {
        const { options, operands } = flags(args, 'a');
        requireCount(operands, 0, 1);
        const path = resolve(operands[0] || '.');
        const lines = [operands[0] || '.'];
        const walk = (directory, indent) => {
          const children = [...files.keys()].filter(item => item !== directory && parent(item) === directory &&
            (options.has('a') || !name(item).startsWith('.'))).sort();
          children.forEach((child, index) => {
            const last = index === children.length - 1;
            lines.push(`${indent}${last ? '\\-- ' : '|-- '}${name(child)}`);
            if (files.get(child).type === 'directory') walk(child, indent + (last ? '    ' : '|   '));
          });
        };
        if (files.get(path).type === 'directory') walk(path, '');
        return lines.join('\n');
      }
      case 'history':
        requireCount(args, 0);
        return history.map((entry, index) => `${index + 1}  ${entry}`).join('\n');
      case 'mkdir': {
        const { options, operands } = flags(args, 'p');
        requireCount(operands, 1, Infinity);
        const updated = new Map(files);
        for (const operand of operands) {
          if (options.has('p')) {
            const parts = operand.split('/').filter(Boolean);
            let path = operand.startsWith('/') ? '/' : cwd;
            if (parts[0] === '~') { path = home; parts.shift(); }
            for (const part of parts) {
              path = resolve(path === '/' ? `/${part}` : `${path}/${part}`, true, updated);
              if (updated.has(path) && updated.get(path).type !== 'directory') throw new ShellError(`${operand}: Not a directory`);
              if (!updated.has(path)) updated.set(path, { type: 'directory' });
            }
          } else {
            const path = resolve(operand, true, updated);
            if (updated.has(path)) throw new ShellError(`${operand}: File exists`);
            updated.set(path, { type: 'directory' });
          }
        }
        return saveFiles(updated);
      }
      case 'touch': {
        requireCount(args, 1, Infinity);
        const updated = new Map(files);
        for (const arg of args) {
          const path = resolve(arg, true, updated);
          if (arg.endsWith('/') && !updated.has(path)) throw new ShellError(`${arg}: No such file or directory`);
          if (!updated.has(path)) updated.set(path, { type: 'file', content: '' });
        }
        return saveFiles(updated);
      }
      case 'rm':
      case 'rmdir': {
        const { options, operands } = flags(args, command === 'rm' ? 'rf' : '');
        requireCount(operands, 1, Infinity);
        const updated = new Map(files);
        for (const operand of operands) {
          let path;
          try { path = resolve(operand, options.has('f'), updated); }
          catch (error) {
            if (options.has('f') && error instanceof ShellError && error.message.endsWith('No such file or directory')) continue;
            throw error;
          }
          if (!updated.has(path) && options.has('f')) continue;
          const entry = updated.get(path);
          if (entry.type === 'directory') {
            if (inside(cwd, path) || inside(home, path)) throw new ShellError(`${operand}: Cannot remove the current or home directory`);
            if (command === 'rm' && !options.has('r')) throw new ShellError(`${operand}: Is a directory`);
            if (command === 'rmdir' && [...updated.keys()].some(item => item !== path && inside(item, path))) {
              throw new ShellError(`${operand}: Directory not empty`);
            }
          } else if (command === 'rmdir') throw new ShellError(`${operand}: Not a directory`);
          for (const item of updated.keys()) if (inside(item, path)) updated.delete(item);
        }
        return saveFiles(updated);
      }
      case 'cp':
      case 'mv': {
        const { options, operands } = flags(args, command === 'cp' ? 'r' : '');
        requireCount(operands, 2);
        const source = resolve(operands[0]);
        let destination = resolve(operands[1], true);
        const entry = files.get(source);
        if (entry.type === 'directory' && command === 'cp' && !options.has('r')) throw new ShellError(`${operands[0]}: Is a directory (use -r)`);
        if (command === 'mv' && (inside(cwd, source) || inside(home, source))) throw new ShellError('Cannot move the current or home directory');
        if (files.get(destination)?.type === 'directory') destination = destination === '/' ? `/${name(source)}` : `${destination}/${name(source)}`;
        if (inside(destination, source)) throw new ShellError('Source and destination overlap');
        if (files.has(destination)) throw new ShellError(`${operands[1]}: Destination already exists`);
        const updated = new Map(files);
        for (const [path, value] of files) {
          if (inside(path, source)) updated.set(destination + path.slice(source.length), { ...value });
        }
        if (command === 'mv') for (const path of files.keys()) if (inside(path, source)) updated.delete(path);
        return saveFiles(updated);
      }
      case 'open': {
        requireCount(args, 1);
        const apps = { workspace: 'workspace', files: 'files', notes: 'notes', readme: 'notes', terminal: 'terminal', browser: 'browser', preferences: 'preferences', templeos: 'templeos', windowsxp: 'windowsxp' };
        if (!Object.hasOwn(apps, args[0])) throw new ShellError('usage: open workspace | files | notes | terminal | browser | preferences | templeos | windowsxp');
        openWindow(apps[args[0]]);
        return '';
      }
      default: throw new ShellError('command not found');
    }
  }

  function startVim(args) {
    requireCount(args, 1);
    const path = resolve(args[0], true);
    const entry = files.get(path);
    if (args[0].endsWith('/') && !entry) throw new ShellError(`${args[0]}: No such file or directory`);
    if (entry && entry.type !== 'file') throw new ShellError(`${args[0]}: Is a directory`);
    if (entry?.content.startsWith(executablePrefix)) throw new ShellError(`${args[0]}: Binary executable`);
    let original = entry ? entry.content : null;
    let saved = original === null ? '' : original;
    vimBuffer.value = saved;
    const highlight = () => {
      const text = vimBuffer.value;
      vimHighlight.replaceChildren();
      if (!/\.[ch]$/i.test(path)) {
        vimHighlight.textContent = text + '\n';
        return;
      }
      const pattern = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(^[ \t]*#[^\n]*)|\b(auto|break|case|char|const|continue|default|do|double|else|enum|extern|float|for|goto|if|inline|int|long|register|restrict|return|short|signed|sizeof|static|struct|switch|typedef|union|unsigned|void|volatile|while|_Bool)\b|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/gm;
      let end = 0;
      for (const match of text.matchAll(pattern)) {
        vimHighlight.append(document.createTextNode(text.slice(end, match.index)));
        const span = document.createElement('span');
        span.className = match[1] ? 'vim-comment' : match[2] ? 'vim-string' : match[3] ? 'vim-directive' : match[4] ? 'vim-keyword' : 'vim-number';
        span.textContent = match[0];
        vimHighlight.append(span);
        end = match.index + match[0].length;
      }
      vimHighlight.append(document.createTextNode(text.slice(end) + '\n'));
    };
    const syncScroll = () => {
      vimHighlight.scrollTop = vimBuffer.scrollTop;
      vimHighlight.scrollLeft = vimBuffer.scrollLeft;
    };
    highlight();
    syncScroll();
    vimBuffer.readOnly = true;
    vimCommandForm.hidden = true;
    scroller.hidden = true;
    vimEditor.hidden = false;
    const status = message => { vimStatus.textContent = message || `"${path}"  NORMAL  (i: insert, :w, :q)`; };
    const close = () => {
      vimBuffer.onkeydown = null;
      vimBuffer.oninput = null;
      vimBuffer.onscroll = null;
      vimCommandForm.onsubmit = null;
      vimCommand.onkeydown = null;
      vimEditor.hidden = true;
      scroller.hidden = false;
      input.focus();
    };
    vimBuffer.oninput = () => { highlight(); syncScroll(); status('-- INSERT --'); };
    vimBuffer.onscroll = syncScroll;
    vimBuffer.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        vimBuffer.readOnly = true;
        status();
      } else if (vimBuffer.readOnly && (event.key === 'i' || event.key === 'a')) {
        event.preventDefault();
        if (event.key === 'a') vimBuffer.selectionStart = vimBuffer.selectionEnd = Math.min(vimBuffer.selectionEnd + 1, vimBuffer.value.length);
        vimBuffer.readOnly = false;
        status('-- INSERT --');
      } else if (vimBuffer.readOnly && event.key === ':') {
        event.preventDefault();
        vimCommandForm.hidden = false;
        vimCommand.value = '';
        vimCommand.focus();
      } else if (!vimBuffer.readOnly && event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault();
        vimBuffer.setRangeText('\t', vimBuffer.selectionStart, vimBuffer.selectionEnd, 'end');
        vimBuffer.dispatchEvent(new Event('input'));
      }
    };
    vimCommand.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        vimCommandForm.hidden = true;
        vimBuffer.focus();
      }
    };
    vimCommandForm.onsubmit = event => {
      event.preventDefault();
      const command = vimCommand.value.trim();
      vimCommandForm.hidden = true;
      vimBuffer.focus();
      if (!['w', 'q', 'wq', 'q!'].includes(command)) {
        status(`Not an editor command: ${command}`);
        return;
      }
      if (command === 'q' && vimBuffer.value !== saved) {
        status('No write since last change (use :q! to discard)');
        return;
      }
      if (command === 'w' || command === 'wq') {
        const current = files.get(path);
        if ((current ? current.type !== 'file' || current.content !== original : original !== null) ||
            files.get(parent(path))?.type !== 'directory') {
          status('File changed outside Vim; save cancelled.');
          return;
        }
        const updated = new Map(files);
        updated.set(path, { type: 'file', content: vimBuffer.value });
        const warning = saveFiles(updated);
        if (warning) {
          original = vimBuffer.value;
          status(warning);
          return;
        }
        original = saved = vimBuffer.value;
        status(`"${path}" written`);
      }
      if (command !== 'w') close();
    };
    status();
    vimBuffer.focus();
  }

  function runWorker(payload, timeout) {
    return new Promise((resolveJob, rejectJob) => {
      const worker = new Worker(payload.action === 'k' ? 'k-worker.js?v=1' : 'compiler-worker.js?v=1', { type: 'module' });
      let finished = false;
      const finish = (error, result) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        worker.terminate();
        activeJob = null;
        if (error) rejectJob(new ShellError(error));
        else resolveJob(result);
      };
      const timer = setTimeout(() => finish('Execution timed out.'), timeout);
      activeJob = () => finish('Interrupted.');
      worker.onerror = event => finish(`Worker error: ${event.message}`);
      worker.onmessage = event => {
        if (!event.data.ok) finish(event.data.error);
        else finish(null, event.data);
      };
      worker.postMessage(payload);
    });
  }

  function encodeBinary(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return executablePrefix + btoa(binary);
  }

  async function compileC(args) {
    let sourceName = '', outputName = 'a.out';
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-o') {
        if (i + 1 >= args.length) throw new ShellError('cc: -o requires an output file');
        outputName = args[++i];
      } else if (args[i].startsWith('-')) throw new ShellError(`cc: unsupported option ${args[i]}`);
      else if (sourceName) throw new ShellError('cc: only one source file is supported');
      else sourceName = args[i];
    }
    if (!sourceName) throw new ShellError('usage: cc source.c [-o output]');
    const sourcePath = resolve(sourceName);
    const source = files.get(sourcePath);
    if (source.type !== 'file' || source.content.startsWith(executablePrefix)) throw new ShellError('cc: source must be a text file');
    const sourceDirectory = parent(sourcePath);
    if (sourceDirectory.includes('"')) throw new ShellError('cc: quotes in the source directory are not supported');
    const outputPath = resolve(outputName, true);
    if (outputName.endsWith('/') && !files.has(outputPath)) throw new ShellError(`${outputName}: No such file or directory`);
    const previous = files.get(outputPath);
    if (previous?.type === 'directory') throw new ShellError(`${outputName}: Is a directory`);
    if (outputPath === sourcePath) throw new ShellError('cc: output cannot overwrite the source file');
    const extraFiles = {};
    for (const [path, entry] of files) {
      if (entry.type === 'file' && !entry.content.startsWith(executablePrefix)) extraFiles[`/workspace${path}`] = entry.content;
    }
    print('Compiling in the browser... (Ctrl+C to cancel)');
    const result = await runWorker({ action: 'compile', source: source.content, includeDirectory: `/workspace${sourceDirectory}`, extraFiles }, 120000);
    if (result.diagnostics) print(result.diagnostics.trimEnd());
    if (!result.binary) throw new ShellError('cc: compilation failed');
    const currentSource = files.get(sourcePath);
    const currentOutput = files.get(outputPath);
    if (!currentSource || currentSource.type !== 'file' || currentSource.content !== source.content ||
        files.get(parent(outputPath))?.type !== 'directory' ||
        (previous ? !currentOutput || currentOutput.type !== previous.type || currentOutput.content !== previous.content : Boolean(currentOutput))) {
      throw new ShellError('cc: source or output changed during compilation; output was not saved');
    }
    const updated = new Map(files);
    updated.set(outputPath, { type: 'file', content: encodeBinary(result.binary) });
    const warning = saveFiles(updated);
    if (warning) print(warning);
  }

  async function runExecutable(command, args) {
    const entry = files.get(resolve(command));
    if (entry.type !== 'file' || !entry.content.startsWith(executablePrefix)) throw new ShellError(`${command}: Not a compiled program`);
    if (args.some(arg => /[^\x20-\x7e]/.test(arg))) throw new ShellError('Program arguments must be ASCII.');
    let binary;
    try {
      binary = Uint8Array.from(atob(entry.content.slice(executablePrefix.length)), char => char.charCodeAt(0));
    } catch (error) {
      throw new ShellError(`${command}: Invalid executable`);
    }
    print('Running in the browser... (Ctrl+C to cancel)');
    const result = await runWorker({ action: 'run', binary, args }, 10000);
    if (result.text) print(result.text.replace(/\n$/, ''));
    if (result.code !== 0) print(`Program exited with status ${result.code}.`);
  }

  async function runK(args) {
    const usage = 'usage: k lex|parse|check|emit <file.k...> | k compile <file.k...> <output.s> [target] | k help';
    const subcommand = args[0];
    if (!subcommand || ['help', '--help', '-h'].includes(subcommand)) {
      if (args.length > 1) throw new ShellError(usage);
      print(usage);
      return;
    }
    if (!['lex', 'parse', 'check', 'emit', 'compile'].includes(subcommand)) throw new ShellError(usage);
    const operands = [];
    let outputName = null;
    let target = null;
    const targets = ['x86_64-unknown-linux-gnu', 'x86_64-krumpyos', 'aarch64-krumpyos'];
    for (let i = 1; i < args.length; i++) {
      if (subcommand === 'compile' && args[i] === '-o') {
        if (outputName || i + 1 >= args.length) throw new ShellError('k: -o requires one output file');
        outputName = args[++i];
      } else if (subcommand === 'compile' && targets.includes(args[i])) {
        if (target) throw new ShellError('k: only one target may be specified');
        target = args[i];
      } else if (args[i].startsWith('-')) throw new ShellError(`k: unsupported option ${args[i]}`);
      else operands.push(args[i]);
    }
    if (subcommand === 'compile' && !outputName) outputName = operands.pop();
    if (!operands.length || (subcommand === 'lex' && operands.length !== 1) || (subcommand === 'compile' && !outputName)) {
      throw new ShellError(usage);
    }
    const sources = operands.map(operand => {
      const path = resolve(operand);
      const entry = files.get(path);
      if (entry.type !== 'file' || entry.content.startsWith(executablePrefix)) throw new ShellError(`k: ${operand}: source must be a text file`);
      return { path, content: entry.content };
    });
    let outputPath, previous;
    if (outputName) {
      outputPath = resolve(outputName, true);
      if (outputName.endsWith('/') && !files.has(outputPath)) throw new ShellError(`${outputName}: No such file or directory`);
      previous = files.get(outputPath);
      if (previous?.type === 'directory') throw new ShellError(`${outputName}: Is a directory`);
      if (sources.some(source => source.path === outputPath)) throw new ShellError('k: output cannot overwrite a source file');
    }
    const workerArgs = [subcommand, ...sources.map((_, index) => `input${index}.k`)];
    if (outputPath) workerArgs.push('-o', 'output.s');
    if (target) workerArgs.push(target);
    print('Running K compiler in the browser... (Ctrl+C to cancel)');
    const result = await runWorker({ action: 'k', args: workerArgs, sources: sources.map(source => source.content), output: Boolean(outputPath) }, 120000);
    if (result.text) {
      const text = subcommand === 'check' && result.code === 0
        ? operands.map(operand => `ok: ${operand}`).join('\n')
        : result.text.replace(/\n$/, '');
      print(text);
    }
    if (result.code !== 0) throw new ShellError(`k: compiler exited with status ${result.code}`);
    if (outputPath) {
      if (result.assembly === null) throw new ShellError('k: compiler produced no output');
      const currentOutput = files.get(outputPath);
      if (sources.some(source => files.get(source.path)?.type !== 'file' || files.get(source.path).content !== source.content) ||
          files.get(parent(outputPath))?.type !== 'directory' ||
          (previous ? !currentOutput || currentOutput.type !== previous.type || currentOutput.content !== previous.content : Boolean(currentOutput))) {
        throw new ShellError('k: source or output changed during compilation; output was not saved');
      }
      const updated = new Map(files);
      updated.set(outputPath, { type: 'file', content: result.assembly });
      const warning = saveFiles(updated);
      if (warning) print(warning);
    }
  }

  async function execute(line) {
    const parts = tokens(line);
    if (!parts.length) return;
    if (parts.some(part => typeof part !== 'string' && ['&', ';', '<'].includes(part.operator))) throw new ShellError('Command chaining and input redirection are not supported');
    const redirectIndex = parts.findIndex(part => typeof part !== 'string' && ['>', '>>'].includes(part.operator));
    let redirect;
    if (redirectIndex !== -1) {
      if (redirectIndex === 0 || redirectIndex !== parts.length - 2 || typeof parts[redirectIndex + 1] !== 'string') {
        throw new ShellError('Invalid output redirection');
      }
      redirect = { append: parts[redirectIndex].operator === '>>', path: parts[redirectIndex + 1] };
      parts.splice(redirectIndex);
    }
    const hasPipe = parts.some(part => typeof part !== 'string' && part.operator === '|');
    if (hasPipe) {
      const stages = [[]];
      for (const part of parts) {
        if (typeof part !== 'string') {
          if (part.operator !== '|' || !stages[stages.length - 1].length) throw new ShellError('Invalid pipeline');
          stages.push([]);
        } else stages[stages.length - 1].push(part);
      }
      if (!stages[stages.length - 1].length) throw new ShellError('Invalid pipeline');
      const supported = ['echo', 'cat', 'grep', 'tree', 'history', 'pwd', 'ls', 'whoami', 'hostname', 'id', 'date', 'uname', 'fastfetch', 'help'];
      for (const stage of stages) {
        if (!supported.includes(stage[0])) throw new ShellError(`${stage[0]}: pipelines are not supported`);
      }
      let text = null;
      for (const [command, ...args] of stages) {
        const result = run(command, args, text, true);
        text = ['cat', 'grep'].includes(command) ? result : result + (result || command === 'echo' ? '\n' : '');
      }
      if (redirect) {
        const path = resolve(redirect.path, true);
        if (redirect.path.endsWith('/') && !files.has(path)) throw new ShellError(`${redirect.path}: No such file or directory`);
        if (files.get(path)?.type === 'directory') throw new ShellError(`${redirect.path}: Is a directory`);
        const updated = new Map(files);
        const previous = redirect.append && updated.has(path) ? updated.get(path).content : '';
        updated.set(path, { type: 'file', content: previous + text });
        const warning = saveFiles(updated);
        if (warning) print(warning);
      } else if (text) print(text.replace(/\n$/, ''));
      return;
    }
    const command = parts.shift();
    if (command === 'clear') {
      requireCount(parts, 0);
      if (redirect) throw new ShellError('clear does not support redirection');
      output.replaceChildren();
      return;
    }
    if (command === 'vim') {
      if (redirect) throw new ShellError('vim does not support redirection');
      startVim(parts);
      return;
    }
    if (command === 'btop') {
      if (redirect) throw new ShellError('btop does not support redirection');
      requireCount(parts, 0);
      if (!window.nextstepBtop) throw new ShellError('btop: unavailable');
      scroller.hidden = true;
      window.nextstepBtop.start({
        user: shellUser,
        role: window.nextstepSession.role,
        files: () => files,
        onExit: hadFocus => {
          scroller.hidden = false;
          if (hadFocus) input.focus();
          form.scrollIntoView({ block: 'nearest' });
        }
      });
      return;
    }
    if (command === 'cc') {
      if (redirect) throw new ShellError('cc does not support redirection');
      await compileC(parts);
      return;
    }
    if (command === 'k') {
      if (redirect) throw new ShellError('k does not support redirection');
      await runK(parts);
      return;
    }
    if (command.includes('/')) {
      if (redirect) throw new ShellError('Programs do not support redirection');
      await runExecutable(command, parts);
      return;
    }
    if (redirect && !['echo', 'cat', 'grep', 'tree', 'history', 'pwd', 'ls', 'whoami', 'hostname', 'id', 'date', 'uname', 'fastfetch', 'help'].includes(command)) {
      throw new ShellError(`${command}: redirection is not supported`);
    }
    const result = run(command, parts);
    if (redirect) {
      const path = resolve(redirect.path, true);
      if (redirect.path.endsWith('/') && !files.has(path)) throw new ShellError(`${redirect.path}: No such file or directory`);
      if (files.get(path)?.type === 'directory') throw new ShellError(`${redirect.path}: Is a directory`);
      const updated = new Map(files);
      const previous = redirect.append && updated.has(path) ? updated.get(path).content : '';
      updated.set(path, { type: 'file', content: previous + result + (['cat', 'grep'].includes(command) ? '' : '\n') });
      const warning = saveFiles(updated);
      if (warning) print(warning);
    } else if (result) print(result);
  }

  print(run('fastfetch', []));
  print('Virtual filesystem • type help for commands.');
  loadFiles();
  function shellPrompt() {
    const location = window.nextstepSession.provider === 'discord' && inside(cwd, home) ? `~${cwd.slice(home.length)}` : cwd;
    return `${shellUser}@nextstation ${location} >`;
  }
  promptLabel.textContent = shellPrompt();
  const syncStatus = document.getElementById('file-sync-status');
  const syncKey = 'nextstep-terminal-sync-v1';
  let syncTimer;
  let syncInFlight = null;
  function setSyncStatus(message) {
    syncStatus.textContent = message;
    document.getElementById('terminal-sync-status').textContent = message;
  }
  function sortedTree(tree) { return [...tree].sort((a, b) => a[0].localeCompare(b[0])); }
  function treeText(tree) { return JSON.stringify(sortedTree(tree)); }
  function refreshFromStorage() {
    const raw = workspaceStorage.getItem(storageKey);
    if (raw === knownLocalRaw) return;
    if (raw === null) throw new Error('Local files were removed in another tab; reload before syncing.');
    files = parseFiles(JSON.parse(raw));
    knownLocalRaw = raw;
    savedLocally = true;
    if (files.get(cwd)?.type !== 'directory') cwd = home;
    promptLabel.textContent = shellPrompt();
    window.dispatchEvent(new Event('virtualfschange'));
  }
  function preserveLocal(remote, local) {
    const result = new Map(remote);
    const label = new Date().toISOString().replace(/[:.]/g, '-');
    let destination = `${home}/Recovered files ${label}`;
    let suffix = 1;
    while (result.has(destination)) destination = `${home}/Recovered files ${label} ${suffix++}`;
    result.set(destination, { type: 'directory' });
    for (const [path, entry] of sortedTree(local)) {
      if (path !== '/') result.set(destination + path, { ...entry });
    }
    return { result, destination };
  }
  async function fileRequest(method, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const options = { method, signal: controller.signal };
      if (body) {
        options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': window.nextstepSession.csrf };
        options.body = JSON.stringify(body);
      }
      const response = await fetch('/api/files', options);
      const data = await response.json();
      if (!response.ok) {
        const error = new Error(data.error || `Server error ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }
  async function synchronizeFiles() {
    if (!canSave) throw new Error('Local storage is unavailable; file sync is paused.');
    refreshFromStorage();
    const metadataText = workspaceStorage.getItem(syncKey);
    const metadata = metadataText === null ? { revision: 0, base: null } : JSON.parse(metadataText);
    if (!Number.isSafeInteger(metadata.revision) || metadata.revision < 0 ||
        (metadata.base !== null && typeof metadata.base !== 'string')) {
      throw new Error('Invalid local sync state; local files were not overwritten.');
    }
    const remote = await fileRequest('GET');
    if (!Number.isSafeInteger(remote.revision) || remote.revision < 0 ||
        (remote.tree === null) !== (remote.revision === 0)) throw new Error('Invalid server filesystem.');
    refreshFromStorage();
    let revision = metadata.revision;
    let base = metadata.base;
    let recovery = typeof metadata.recovery === 'string' ? metadata.recovery : '';
    if (remote.revision !== revision || (base === null && remote.tree !== null)) {
      if (remote.revision < revision || remote.tree === null) {
        throw new Error('Server file history moved backwards; local files were not overwritten.');
      }
      const remoteFiles = parseFiles(remote.tree);
      const localChanged = base === null ? savedLocally : treeText(files) !== base;
      let replacement = remoteFiles;
      if (localChanged && treeText(files) !== treeText(remoteFiles)) {
        const preserved = preserveLocal(remoteFiles, files);
        replacement = preserved.result;
        recovery = preserved.destination;
      }
      const raw = JSON.stringify([...replacement]);
      workspaceStorage.setItem(storageKey, raw);
      files = replacement;
      knownLocalRaw = raw;
      savedLocally = true;
      if (files.get(cwd)?.type !== 'directory') cwd = home;
      promptLabel.textContent = shellPrompt();
      window.dispatchEvent(new Event('virtualfschange'));
      revision = remote.revision;
      base = treeText(remoteFiles);
      workspaceStorage.setItem(syncKey, JSON.stringify({ revision, base, recovery }));
    }
    const serialized = treeText(files);
    if (serialized !== base) {
      const tree = JSON.parse(serialized);
      const result = await fileRequest('POST', { revision, tree });
      if (!Number.isSafeInteger(result.revision) || result.revision !== revision + 1) {
        throw new Error('Invalid server revision.');
      }
      workspaceStorage.setItem(syncKey, JSON.stringify({ revision: result.revision, base: serialized, recovery }));
      refreshFromStorage();
      if (treeText(files) !== serialized) queueFileSync();
    }
    setSyncStatus(recovery && files.has(recovery) ? `File conflict preserved in ${recovery}` : 'Account files synced.');
  }
  function queueFileSync() {
    if (window.nextstepSession.role === 'guest') return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { window.syncWorkspaceFiles(); }, 600);
  }
  window.syncWorkspaceFiles = async () => {
    if (window.nextstepSession.role === 'guest') return true;
    if (syncInFlight) return syncInFlight;
    if (!navigator.locks) {
      setSyncStatus('File sync unavailable: this browser does not support safe multi-tab locking.');
      return false;
    }
    setSyncStatus('Syncing account files...');
    syncInFlight = navigator.locks.request(`nextstep-files-${window.nextstepSession.id}`, synchronizeFiles)
      .then(() => true)
      .catch(error => {
        console.error('File sync failed:', error);
        setSyncStatus(`File sync failed: ${error.message}. Changes remain in this browser.`);
        return false;
      })
      .finally(() => { syncInFlight = null; });
    return syncInFlight;
  };
  window.filesSyncPending = () => {
    if (window.nextstepSession.role === 'guest') return false;
    const raw = workspaceStorage.getItem(syncKey);
    if (!raw) return true;
    const metadata = JSON.parse(raw);
    return treeText(files) !== metadata.base;
  };
  if (window.nextstepSession.role === 'guest') {
    setSyncStatus('Guest files are stored in this browser only.');
  } else {
    queueFileSync();
    setInterval(queueFileSync, 15000);
    window.addEventListener('online', queueFileSync);
    window.addEventListener('storage', event => {
      if (event.key === workspaceStorage.prefix + storageKey || event.key === workspaceStorage.prefix + syncKey) {
        try { refreshFromStorage(); queueFileSync(); }
        catch (error) {
          console.error('Local file refresh failed:', error);
          setSyncStatus(`Local file refresh failed: ${error.message}`);
        }
      }
    });
  }
  function completeInput() {
    if (input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length) return;
    const line = input.value;
    let word = '', start = 0, quote = '', inWord = false, previousWords = 0;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '\\' && quote !== "'") {
        if (i + 1 === line.length) return;
        if (!inWord) { inWord = true; start = i; }
        if (quote === '"' && !['\\', '"', '$', '`', '\n'].includes(line[i + 1])) word += '\\';
        else word += line[++i];
      } else if (quote) {
        if (char === quote) quote = '';
        else word += char;
      } else if (char === '"' || char === "'") {
        if (!inWord) { inWord = true; start = i; }
        quote = char;
      } else if (/\s/.test(char)) {
        if (inWord) previousWords++;
        inWord = false;
        word = '';
        start = i + 1;
      } else if (char === '>') {
        previousWords++;
        inWord = false;
        word = '';
        if (line[i + 1] === '>') i++;
        start = i + 1;
      } else if (char === '|') {
        previousWords = 0;
        inWord = false;
        word = '';
        start = i + 1;
      } else if ('&;<'.includes(char)) {
        return;
      } else {
        if (!inWord) { inWord = true; start = i; }
        word += char;
      }
    }
    let candidates;
    if (!previousWords && !word.includes('/')) {
      candidates = commands.filter(command => command.startsWith(word));
    } else {
      const slash = word.lastIndexOf('/');
      const prefix = slash === -1 ? '' : word.slice(0, slash + 1);
      const partial = word.slice(slash + 1);
      let directory;
      try { directory = resolve(prefix || '.'); }
      catch (error) {
        if (error instanceof ShellError) return;
        throw error;
      }
      if (files.get(directory).type !== 'directory') return;
      candidates = [...files].filter(([path]) => path !== directory && parent(path) === directory)
        .filter(([path]) => name(path).startsWith(partial) && (partial.startsWith('.') || !name(path).startsWith('.')))
        .map(([path, entry]) => prefix + name(path) + (entry.type === 'directory' ? '/' : ''));
    }
    if (!candidates.length) return;
    candidates.sort();
    let common = candidates[0];
    for (const candidate of candidates.slice(1)) {
      while (!candidate.startsWith(common)) common = common.slice(0, -1);
    }
    if (candidates.length > 1 && common === word) {
      print(candidates.join('  '));
      form.scrollIntoView({ block: 'nearest' });
      return;
    }
    const escaped = common.replace(/[\\\s'"|&;<>]/g, '\\$&');
    input.value = line.slice(0, start) + escaped + (candidates.length === 1 && !common.endsWith('/') ? ' ' : '');
  }
  window.virtualFS = {
    home,
    list(path) {
      const directory = resolve(path);
      if (files.get(directory).type !== 'directory') throw new ShellError(`${path}: Not a directory`);
      return [...files].filter(([item]) => item !== directory && parent(item) === directory)
        .map(([item, entry]) => ({ name: name(item), path: item, type: entry.type }))
        .sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1);
    },
    read(path) {
      const entry = files.get(resolve(path));
      if (entry.type !== 'file') throw new ShellError(`${path}: Is a directory`);
      if (entry.content.startsWith(executablePrefix)) throw new ShellError(`${path}: Binary executable`);
      return entry.content;
    },
    create(directory, filename, type, content = '') {
      if (!filename || filename === '.' || filename === '..' || /[\/\x00-\x1f]/.test(filename)) {
        throw new ShellError('Enter a valid file or folder name.');
      }
      if (!['file', 'directory'].includes(type)) throw new ShellError('Invalid item type.');
      if (typeof content !== 'string') throw new ShellError('Invalid file content.');
      const base = resolve(directory);
      if (files.get(base).type !== 'directory') throw new ShellError(`${directory}: Not a directory`);
      const path = base === '/' ? `/${filename}` : `${base}/${filename}`;
      if (files.has(path)) throw new ShellError(`${filename}: File exists`);
      const updated = new Map(files);
      updated.set(path, type === 'directory' ? { type } : { type, content });
      return saveFiles(updated);
    },
    write(path, content) {
      const resolved = resolve(path);
      if (files.get(resolved).type !== 'file') throw new ShellError(`${path}: Is a directory`);
      const updated = new Map(files);
      updated.set(resolved, { type: 'file', content });
      return saveFiles(updated);
    },
    remove(path) { return run('rm', ['-r', path]); }
  };
  window.openTerminalAt = path => {
    if (commandRunning || !vimEditor.hidden || !document.getElementById('btop').hidden) {
      throw new ShellError('Terminal is busy. Finish the current task before changing directory.');
    }
    run('cd', [path]);
    promptLabel.textContent = shellPrompt();
    window.workspaceWindows.open('terminal');
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (commandRunning) return;
    commandRunning = true;
    input.readOnly = true;
    const line = input.value;
    input.value = '';
    const prompt = document.createElement('div');
    const marker = document.createElement('span');
    marker.className = 'terminal-prompt';
    marker.textContent = `${shellPrompt()} `;
    prompt.append(marker, document.createTextNode(line));
    output.append(prompt);
    if (line.trim()) history.push(line);
    historyIndex = history.length;
    try {
      await execute(line);
    } catch (error) {
      if (error instanceof ShellError) print(error.message);
      else {
        console.error('Terminal error:', error);
        print('Unexpected terminal error; see the browser console.');
      }
    }
    commandRunning = false;
    input.readOnly = false;
    promptLabel.textContent = shellPrompt();
    form.scrollIntoView({ block: 'nearest' });
  });
  input.addEventListener('keydown', event => {
    if (event.ctrlKey && event.key.toLowerCase() === 'c' && activeJob) {
      event.preventDefault();
      activeJob();
    } else if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      completeInput();
    } else if (event.key === 'ArrowUp' && historyIndex > 0) {
      event.preventDefault();
      input.value = history[--historyIndex];
    } else if (event.key === 'ArrowDown' && historyIndex < history.length) {
      event.preventDefault();
      historyIndex++;
      input.value = history[historyIndex] || '';
    }
  });
})();
