'use strict';

(() => {
  const text = document.getElementById('code-text');
  const lines = document.getElementById('code-lines');
  const status = document.getElementById('code-status');
  const position = document.getElementById('code-position');
  const tab = document.getElementById('code-tab');
  const explorer = document.getElementById('code-explorer');
  const input = document.getElementById('code-file-input');
  const highlight = document.getElementById('code-highlight');
  const virtualTree = document.getElementById('code-virtual-tree');
  const localTree = document.getElementById('code-local-tree');
  const fs = window.virtualFS;
  const maxBytes = 5 * 1024 * 1024;
  const highlightLimit = 200 * 1024;
  let name = 'Untitled';
  let handle = null;
  let virtualPath = null;
  let virtualOriginal = null;
  let savedText = '';
  let originalBytes = null;
  let newline = '\n';
  let bom = false;
  let busy = false;
  let localRoot = null;
  let localRenderId = 0;
  const virtualExpanded = new Set(['/']);
  const localExpanded = new Set(['']);

  function dirty() { return text.value !== savedText; }
  function language() {
    const extension = name.toLowerCase().split('.').pop();
    if (['html', 'htm', 'xml', 'svg'].includes(extension)) return 'markup';
    if (['js', 'jsx', 'ts', 'tsx', 'json', 'css', 'py', 'c', 'h', 'cpp', 'hpp', 'java', 'sh'].includes(extension)) return extension;
    return 'plain';
  }
  function updateHighlight() {
    const value = text.value;
    const lang = language();
    highlight.replaceChildren();
    if (lang === 'plain' || value.length > highlightLimit) {
      highlight.textContent = value + '\n';
      return;
    }
    const pattern = lang === 'markup'
      ? /(<!--[\s\S]*?(?:-->|$))|(<\/?[A-Za-z][^<>]*>)/g
      : lang === 'css'
        ? /(\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(@[\w-]+|[.#][\w-]+|[\w-]+(?=\s*:))|\b(\d+(?:\.\d+)?)\b/g
      : lang === 'py' || lang === 'sh'
        ? /(#.*)|((?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))|\b(def|class|if|elif|else|for|while|return|import|from|as|try|except|finally|with|async|await|yield|raise|pass|break|continue|and|or|not|in|is|lambda|True|False|None|function|then|fi|do|done)\b|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g
        : /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\])*`?)|\b(const|let|var|function|class|return|if|else|for|while|do|switch|case|break|continue|new|import|export|from|default|async|await|try|catch|throw|true|false|null|undefined|interface|type|public|private|static|void|int|char|struct|typedef|include|auto|float|double|const|unsigned|long|short|using|namespace)\b|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g;
    const fragment = document.createDocumentFragment();
    let end = 0;
    for (const match of value.matchAll(pattern)) {
      fragment.append(document.createTextNode(value.slice(end, match.index)));
      const span = document.createElement('span');
      span.className = match[1] ? 'code-comment' : lang === 'markup' ? 'code-tag' :
        match[2] ? 'code-string' : match[3] ? 'code-keyword' : 'code-number';
      span.textContent = match[0];
      fragment.append(span);
      end = match.index + match[0].length;
    }
    fragment.append(document.createTextNode(value.slice(end) + '\n'));
    highlight.append(fragment);
  }
  function update(renderText = true) {
    const label = `${name}${dirty() ? ' *' : ''}`;
    tab.textContent = label;
    explorer.textContent = label;
    const before = text.value.slice(0, text.selectionStart);
    if (renderText) {
      const count = text.value.split('\n').length;
      lines.textContent = Array.from({ length: count }, (_, index) => index + 1).join('\n');
      updateHighlight();
      highlight.scrollTop = text.scrollTop;
      highlight.scrollLeft = text.scrollLeft;
    }
    position.textContent = `Ln ${before.split('\n').length}, Col ${before.length - before.lastIndexOf('\n')}`;
  }
  function confirmDiscard() {
    return !dirty() || window.confirm('Discard unsaved changes in this editor?');
  }
  function report(error) {
    if (error.name === 'AbortError') {
      status.textContent = 'File operation cancelled.';
      return;
    }
    console.error('Code Editor file operation failed:', error);
    status.textContent = `File operation failed: ${error.message}`;
  }
  function equalBytes(a, b) {
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
  }
  function encode(value) {
    return new TextEncoder().encode((bom ? '\ufeff' : '') + value.replace(/\n/g, newline));
  }
  async function loadFile(file, fileHandle, previousText) {
    if (file.size > maxBytes) throw new Error('File exceeds the 5 MiB limit.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (value.includes('\0')) throw new Error('Binary files cannot be edited.');
    const endings = new Set(value.match(/\r\n|\r|\n/g) || []);
    if (endings.size > 1) throw new Error('Files with mixed line endings cannot be edited safely.');
    if (text.value !== previousText && !confirmDiscard()) return false;
    name = file.name;
    handle = fileHandle;
    virtualPath = null;
    virtualOriginal = null;
    originalBytes = bytes;
    bom = hasBom;
    newline = endings.values().next().value || '\n';
    text.value = value.replace(/\r\n|\r/g, '\n');
    savedText = text.value;
    status.textContent = `Opened ${name} locally.`;
    update();
    text.focus();
    return true;
  }
  window.codeEditorOpenHandle = async fileHandle => {
    if (busy || !confirmDiscard()) return;
    const previousText = text.value;
    busy = true;
    try {
      if (await loadFile(await fileHandle.getFile(), fileHandle, previousText)) {
        window.workspaceWindows.open('code');
        text.focus();
      }
    } catch (error) {
      report(error);
      window.workspaceWindows.open('code');
    } finally { busy = false; }
  };
  document.getElementById('code-new').addEventListener('click', () => {
    if (busy || !confirmDiscard()) return;
    name = 'Untitled';
    handle = null;
    virtualPath = null;
    virtualOriginal = null;
    originalBytes = null;
    savedText = '';
    newline = '\n';
    bom = false;
    text.value = '';
    status.textContent = 'New file. Files stay on your device.';
    update();
    text.focus();
  });
  document.getElementById('code-open').addEventListener('click', async () => {
    if (busy || !confirmDiscard()) return;
    const previousText = text.value;
    if (!window.showOpenFilePicker) {
      input.value = '';
      input.click();
      return;
    }
    busy = true;
    try {
      const [selected] = await window.showOpenFilePicker();
      await loadFile(await selected.getFile(), selected, previousText);
    } catch (error) { report(error); }
    finally { busy = false; }
  });
  input.addEventListener('change', async () => {
    if (!input.files.length || busy) return;
    const previousText = text.value;
    busy = true;
    try { await loadFile(input.files[0], null, previousText); }
    catch (error) { report(error); }
    finally { busy = false; }
  });
  async function save(saveAs = false) {
    if (busy) return;
    busy = true;
    try {
      if (virtualPath && !saveAs) {
        if (fs.read(virtualPath) !== virtualOriginal) {
          status.textContent = 'Virtual file changed elsewhere. Copy your edits before reopening it.';
          return;
        }
        const value = text.value;
        const content = value.replace(/\n/g, newline);
        if (new TextEncoder().encode(content).length > maxBytes) throw new Error('File exceeds the 5 MiB limit.');
        const warning = fs.write(virtualPath, content);
        virtualOriginal = content;
        savedText = value;
        status.textContent = warning || `Saved ${name} to the virtual workspace.`;
        update();
        return;
      }
      let destination = saveAs ? null : handle;
      if (!destination && window.showSaveFilePicker) {
        destination = await window.showSaveFilePicker({ suggestedName: name === 'Untitled' ? 'untitled.txt' : name });
      }
      const value = text.value;
      const bytes = encode(value);
      if (bytes.length > maxBytes) throw new Error('File exceeds the 5 MiB limit.');
      if (!destination) {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = name === 'Untitled' ? 'untitled.txt' : name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        status.textContent = 'Download started. Verify the saved copy; this draft remains unsaved.';
        return;
      }
      if (destination === handle && originalBytes) {
        const currentBytes = new Uint8Array(await (await destination.getFile()).arrayBuffer());
        if (!equalBytes(currentBytes, originalBytes) &&
            !window.confirm('This file changed outside the editor. Overwrite those changes?')) {
          status.textContent = 'Save cancelled; the file changed outside the editor.';
          return;
        }
      }
      const writable = await destination.createWritable();
      await writable.write(bytes);
      await writable.close();
      handle = destination;
      virtualPath = null;
      virtualOriginal = null;
      name = destination.name;
      originalBytes = bytes;
      savedText = value;
      status.textContent = dirty() ? 'File saved; newer edits are unsaved.' : `Saved ${name} locally.`;
      update();
    } catch (error) { report(error); }
    finally { busy = false; }
  }
  window.codeEditorSave = save;
  document.getElementById('code-save').addEventListener('click', () => save());
  document.getElementById('code-save-as').addEventListener('click', () => save(true));
  function openVirtualFile(path, filename) {
    if (busy || !confirmDiscard()) return;
    try {
      const value = fs.read(path);
      if (new TextEncoder().encode(value).length > maxBytes) throw new Error('File exceeds the 5 MiB limit.');
      if (value.includes('\0')) throw new Error('Binary files cannot be edited.');
      const endings = new Set(value.match(/\r\n|\r|\n/g) || []);
      if (endings.size > 1) throw new Error('Files with mixed line endings cannot be edited safely.');
      name = filename;
      handle = null;
      virtualPath = path;
      virtualOriginal = value;
      originalBytes = null;
      newline = endings.values().next().value || '\n';
      bom = false;
      text.value = value.replace(/\r\n|\r/g, '\n');
      savedText = text.value;
      status.textContent = `Opened ${name} from the virtual workspace.`;
      update();
      text.focus();
    } catch (error) { report(error); }
  }
  function treeButton(label, directory, expanded, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${directory ? expanded ? '▾ ' : '▸ ' : '  '}${label}`;
    if (directory) button.setAttribute('aria-expanded', String(expanded));
    button.addEventListener('click', action);
    return button;
  }
  function renderVirtualTree(focusPath = null) {
    function branch(directory) {
      const list = document.createElement('ul');
      fs.list(directory).forEach(entry => {
        const item = document.createElement('li');
        const folder = entry.type === 'directory';
        const expanded = virtualExpanded.has(entry.path);
        const button = treeButton(entry.name, folder, expanded, () => {
          if (!folder) openVirtualFile(entry.path, entry.name);
          else {
            if (expanded) virtualExpanded.delete(entry.path);
            else virtualExpanded.add(entry.path);
            renderVirtualTree(entry.path);
          }
        });
        button.dataset.treeKey = entry.path;
        item.append(button);
        if (folder && expanded) item.append(branch(entry.path));
        list.append(item);
      });
      return list;
    }
    try {
      const root = document.createElement('div');
      const expanded = virtualExpanded.has('/');
      const button = treeButton('/', true, expanded, () => {
        if (expanded) virtualExpanded.delete('/'); else virtualExpanded.add('/');
        renderVirtualTree('/');
      });
      button.dataset.treeKey = '/';
      root.append(button);
      if (expanded) root.append(branch('/'));
      virtualTree.replaceChildren(root);
      if (focusPath !== null) [...virtualTree.querySelectorAll('button')].find(item => item.dataset.treeKey === focusPath)?.focus();
    } catch (error) { report(error); }
  }
  async function renderLocalTree(focusKey = null) {
    const renderId = ++localRenderId;
    if (!localRoot) {
      localTree.textContent = 'No local folder open.';
      return;
    }
    async function branch(directory, key) {
      const entries = [];
      for await (const entry of directory.values()) entries.push(entry);
      entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
      const list = document.createElement('ul');
      for (const entry of entries) {
        const item = document.createElement('li');
        const folder = entry.kind === 'directory';
        const childKey = `${key}/${entry.name}`;
        const expanded = localExpanded.has(childKey);
        const button = treeButton(entry.name, folder, expanded, () => {
          if (!folder) window.codeEditorOpenHandle(entry);
          else {
            if (expanded) localExpanded.delete(childKey);
            else localExpanded.add(childKey);
            renderLocalTree(childKey);
          }
        });
        button.dataset.treeKey = childKey;
        item.append(button);
        if (folder && expanded) item.append(await branch(entry, childKey));
        list.append(item);
      }
      return list;
    }
    try {
      const root = document.createElement('div');
      const expanded = localExpanded.has('');
      const button = treeButton(localRoot.name, true, expanded, () => {
        if (expanded) localExpanded.delete(''); else localExpanded.add('');
        renderLocalTree('');
      });
      button.dataset.treeKey = '';
      root.append(button);
      if (expanded) root.append(await branch(localRoot, ''));
      if (renderId === localRenderId) {
        localTree.replaceChildren(root);
        if (focusKey !== null) [...localTree.querySelectorAll('button')].find(item => item.dataset.treeKey === focusKey)?.focus();
      }
    } catch (error) { if (renderId === localRenderId) report(error); }
  }
  document.getElementById('code-open-folder').addEventListener('click', async () => {
    try {
      if (!window.localDrive) throw new Error('Local Drive is unavailable.');
      await window.localDrive.connect();
      status.textContent = document.getElementById('local-drive-status').textContent;
    } catch (error) { report(error); }
  });
  document.getElementById('code-refresh-folder').addEventListener('click', () => renderLocalTree());
  window.addEventListener('localdrivechange', () => {
    const root = window.localDrive.getRoot();
    if (root !== localRoot) {
      localExpanded.clear();
      localExpanded.add('');
    }
    localRoot = root;
    renderLocalTree();
  });
  window.addEventListener('virtualfschange', () => renderVirtualTree());
  renderVirtualTree();
  renderLocalTree();
  text.addEventListener('input', update);
  text.addEventListener('click', () => update(false));
  text.addEventListener('keyup', () => update(false));
  text.addEventListener('scroll', () => {
    lines.scrollTop = text.scrollTop;
    highlight.scrollTop = text.scrollTop;
    highlight.scrollLeft = text.scrollLeft;
  });
  text.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    text.setRangeText('  ', text.selectionStart, text.selectionEnd, 'end');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  window.addEventListener('beforeunload', event => {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  update();
})();
