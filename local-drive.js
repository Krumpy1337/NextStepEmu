'use strict';

(() => {
  const panel = document.getElementById('local-drive');
  const location = document.getElementById('local-drive-location');
  const items = document.getElementById('local-drive-items');
  const status = document.getElementById('local-drive-status');
  const path = document.getElementById('local-drive-path');
  const connect = document.getElementById('local-drive-connect');
  const reconnect = document.getElementById('local-drive-reconnect');
  const forget = document.getElementById('local-drive-forget');
  const up = document.getElementById('local-drive-up');
  const key = window.nextstepSession.role === 'guest' ? 'guest' : `account-${window.nextstepSession.id}`;
  let savedHandle = null;
  let stack = [];
  let selected = null;
  let renderId = 0;
  let mappingTouched = false;

  function report(error) {
    if (error.name === 'AbortError') {
      status.textContent = 'Folder selection cancelled.';
      return;
    }
    console.error('Local Drive error:', error);
    status.textContent = `Local Drive: ${error.message}`;
  }
  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('nextstep-local-drive', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drives');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }
  async function stored(action, value) {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('drives', action === 'get' ? 'readonly' : 'readwrite');
        const store = transaction.objectStore('drives');
        const request = action === 'get' ? store.get(key) : action === 'put' ? store.put(value, key) : store.delete(key);
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error('Drive storage was aborted.'));
      });
    } finally { db.close(); }
  }
  function refreshControls() {
    reconnect.hidden = !savedHandle || stack.length > 0;
    forget.hidden = !savedHandle;
    up.disabled = stack.length < 2;
    path.textContent = stack.length ? stack.map(handle => handle.name).join(' / ') : 'No folder connected';
  }
  async function render() {
    const id = ++renderId;
    refreshControls();
    items.replaceChildren();
    if (!stack.length) return;
    try {
      const entries = [];
      for await (const entry of stack[stack.length - 1].values()) entries.push(entry);
      if (id !== renderId) return;
      entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
      entries.forEach(entry => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-pressed', String(selected === entry.name));
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', entry.kind === 'directory' ? '#icon-folder' : '#icon-note');
        svg.append(use);
        const label = document.createElement('span');
        label.textContent = entry.name;
        button.append(svg, label);
        button.addEventListener('click', () => {
          if (selected === entry.name) activate(entry);
          else { selected = entry.name; render(); }
        });
        button.addEventListener('contextmenu', event => {
          selected = entry.name;
          items.querySelectorAll('button').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
          window.workspaceContextMenu.show(event, [
            { label: 'Open', action: () => activate(entry) },
            { label: 'Delete...', action: () => remove(entry) }
          ]);
        });
        items.append(button);
      });
    } catch (error) { if (id === renderId) report(error); }
  }
  async function activate(entry) {
    if (entry.kind === 'directory') {
      stack.push(entry);
      selected = null;
      status.textContent = 'Local folder open.';
      await render();
    } else await window.codeEditorOpenHandle(entry);
  }
  async function create(kind) {
    const directory = stack[stack.length - 1];
    if (!directory) return;
    const name = window.prompt(kind === 'directory' ? 'New local folder name:' : 'New local file name:');
    if (name === null) return;
    if (!name.trim() || name === '.' || name === '..' || /[\/\\\x00-\x1f]/.test(name)) {
      status.textContent = 'Enter a valid local file or folder name.';
      return;
    }
    try {
      for await (const entry of directory.values()) {
        if (entry.name === name) throw new Error('An item with that name already exists.');
      }
      if (kind === 'directory') await directory.getDirectoryHandle(name, { create: true });
      else await directory.getFileHandle(name, { create: true });
      selected = null;
      status.textContent = 'Created on your device.';
      await render();
      window.dispatchEvent(new Event('localdrivechange'));
    } catch (error) { report(error); }
  }
  async function remove(entry) {
    const directory = stack[stack.length - 1];
    if (!directory || !window.confirm(`Permanently delete "${entry.name}" from your device${entry.kind === 'directory' ? ' and everything inside it' : ''}? This cannot be undone here.`)) return;
    try {
      await directory.removeEntry(entry.name, { recursive: entry.kind === 'directory' });
      selected = null;
      status.textContent = 'Deleted from your device.';
      await render();
      window.dispatchEvent(new Event('localdrivechange'));
    } catch (error) { report(error); }
  }
  location.addEventListener('click', () => {
    document.querySelectorAll('[data-location]').forEach(button => button.removeAttribute('aria-current'));
    location.setAttribute('aria-current', 'page');
    document.querySelector('.viewer-main').hidden = true;
    document.querySelector('.viewer-content > .viewer-toolbar').hidden = true;
    document.getElementById('viewer-create').hidden = true;
    panel.hidden = false;
    render();
  });
  async function connectFolder() {
    if (!window.showDirectoryPicker) {
      throw new Error('Local Drive requires a browser that supports folder access, such as a current Chromium browser.');
    }
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    mappingTouched = true;
    savedHandle = handle;
    stack = [handle];
    selected = null;
    status.textContent = 'Folder connected with read and write access.';
    try { await stored('put', handle); }
    catch (error) {
      console.error('Unable to remember Local Drive:', error);
      status.textContent = 'Folder connected, but could not be remembered after reload.';
    }
    await render();
    window.dispatchEvent(new Event('localdrivechange'));
    return handle;
  }
  window.localDrive = { getRoot: () => stack[0] || null, connect: connectFolder };
  connect.addEventListener('click', async () => {
    try { await connectFolder(); } catch (error) { report(error); }
  });
  reconnect.addEventListener('click', async () => {
    try {
      const permission = await savedHandle.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') throw new Error('Folder permission was not granted.');
      stack = [savedHandle];
      selected = null;
      status.textContent = 'Folder reconnected.';
      await render();
      window.dispatchEvent(new Event('localdrivechange'));
    } catch (error) { report(error); }
  });
  forget.addEventListener('click', async () => {
    try {
      mappingTouched = true;
      await stored('delete');
      savedHandle = null;
      stack = [];
      selected = null;
      status.textContent = 'Drive forgotten. Browser permission may remain until revoked in site settings.';
      await render();
      window.dispatchEvent(new Event('localdrivechange'));
    } catch (error) { report(error); }
  });
  up.addEventListener('click', () => {
    if (stack.length < 2) return;
    stack.pop();
    selected = null;
    render();
  });
  items.addEventListener('contextmenu', event => {
    if (event.defaultPrevented || event.target.closest('button') || !stack.length) return;
    window.workspaceContextMenu.show(event, [
      { label: 'New File...', action: () => create('file') },
      { label: 'New Folder...', action: () => create('directory') }
    ]);
  });
  stored('get').then(handle => {
    if (mappingTouched) return;
    savedHandle = handle || null;
    refreshControls();
    if (savedHandle) status.textContent = 'Select Reconnect to restore folder access.';
  }).catch(error => {
    console.error('Unable to load saved Local Drive:', error);
    status.textContent = 'Saved drive unavailable; choose a folder to connect.';
  });
})();
