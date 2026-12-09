'use strict';

(() => {
  const fs = window.virtualFS;
  const items = document.getElementById('viewer-items');
  const pathLabel = document.getElementById('viewer-path');
  const status = document.getElementById('viewer-status');
  const form = document.getElementById('viewer-create');
  const nameInput = document.getElementById('viewer-name');
  const kindInput = document.getElementById('viewer-kind');
  const remove = document.getElementById('viewer-delete');
  const editor = document.getElementById('viewer-editor');
  const text = document.getElementById('viewer-text');
  const fileLabel = document.getElementById('viewer-file-label');
  const locations = {
    home: fs.home, desktop: `${fs.home}/Desktop`, documents: `${fs.home}/Documents`,
    applications: 'applications', office: 'office'
  };
  const appItems = {
    applications: [
      { name: 'Office', type: 'folder', target: 'office' },
      { name: 'Terminal', type: 'app', target: 'terminal' },
      { name: 'Web Browser', type: 'app', target: 'browser' },
      { name: 'Music Player', type: 'app', target: 'music' },
      { name: 'Code Editor', type: 'app', target: 'code' },
      { name: 'Preferences', type: 'app', target: 'preferences' },
      { name: 'System Properties', type: 'app', target: 'system' },
      { name: 'Notes', type: 'app', target: 'notes' }
    ],
    office: [
      { name: 'Writer', type: 'app', target: 'writer' },
      { name: 'Spreadsheet', type: 'app', target: 'sheet' },
      { name: 'Slides', type: 'app', target: 'slides' }
    ]
  };
  let current = fs.home;
  let selected = null;
  let openFile = null;
  let openedContent = '';

  function isVirtual() { return Object.hasOwn(appItems, current); }
  function closeEditor() { openFile = null; editor.hidden = true; }
  function entries() { return isVirtual() ? appItems[current] : fs.list(current); }
  function navigate(location) {
    try {
      if (!Object.hasOwn(appItems, location)) fs.list(location);
      document.getElementById('local-drive').hidden = true;
      document.querySelector('.viewer-main').hidden = false;
      document.querySelector('.viewer-content > .viewer-toolbar').hidden = false;
      form.hidden = false;
      document.getElementById('local-drive-location').removeAttribute('aria-current');
      current = location;
      selected = null;
      closeEditor();
      status.textContent = isVirtual() ? 'Application shortcuts' : 'See file sync status below.';
      render();
    } catch (error) {
      status.textContent = error.message;
    }
  }
  function activate(item) {
    if (item.type === 'directory') navigate(item.path);
    else if (item.type === 'folder') navigate(item.target);
    else if (item.type === 'app') openWindow(item.target);
    else {
      try {
        openFile = item.path;
        fileLabel.textContent = item.name;
        openedContent = fs.read(item.path);
        text.value = openedContent;
        editor.hidden = false;
        status.textContent = 'File changes save automatically.';
      } catch (error) {
        status.textContent = error.message;
      }
    }
  }
  function createItem(directory, type) {
    const itemName = window.prompt(type === 'directory' ? 'New folder name:' : 'New file name:');
    if (itemName === null) return;
    try {
      const warning = fs.create(directory, itemName.trim(), type);
      status.textContent = warning || 'Item created.';
    } catch (error) {
      status.textContent = error.message;
    }
  }
  function removeItem(path) {
    if (!window.confirm('Delete the selected item and everything inside it?')) return;
    try {
      const warning = fs.remove(path);
      selected = null;
      closeEditor();
      render();
      status.textContent = warning || 'Item deleted.';
    } catch (error) {
      status.textContent = error.message;
    }
  }
  function openTerminal(directory) {
    try { window.openTerminalAt(directory); }
    catch (error) {
      status.textContent = error.message;
      openWindow('files');
    }
  }
  function folderActions(directory) {
    return [
      { label: 'New File...', action: () => createItem(directory, 'file') },
      { label: 'New Folder...', action: () => createItem(directory, 'directory') },
      { label: 'Open Terminal Here', action: () => openTerminal(directory) }
    ];
  }
  function render() {
    let listing;
    try { listing = entries(); }
    catch (error) {
      status.textContent = error.message;
      return;
    }
    pathLabel.textContent = current === 'applications' ? '/ Applications' : current === 'office' ? '/ Applications / Office' : current;
    document.getElementById('viewer-up').disabled = current === '/';
    form.querySelectorAll('input, select, button[type="submit"]').forEach(control => { control.disabled = isVirtual(); });
    document.querySelectorAll('[data-location]').forEach(button => {
      if (locations[button.dataset.location] === current) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    if (selected && !listing.some(item => (item.path || item.target) === selected)) {
      selected = null;
      closeEditor();
    }
    remove.disabled = isVirtual() || !selected;
    items.replaceChildren();
    listing.forEach(item => {
      const key = item.path || item.target;
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(selected === key));
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      const icon = item.type === 'directory' || item.type === 'folder' ? '#icon-folder' : item.type === 'file' ? '#icon-note' : '#icon-computer';
      use.setAttribute('href', icon);
      svg.append(use);
      const label = document.createElement('span');
      label.textContent = item.name;
      button.append(svg, label);
      button.addEventListener('click', () => {
        if (selected === key) activate(item);
        else {
          selected = key;
          closeEditor();
          render();
        }
      });
      button.addEventListener('contextmenu', event => {
        selected = key;
        closeEditor();
        items.querySelectorAll('button').forEach(itemButton => itemButton.setAttribute('aria-pressed', String(itemButton === button)));
        remove.disabled = isVirtual();
        const actions = [{ label: 'Open', action: () => activate(item) }];
        if (item.type === 'directory') actions.push({ label: 'Open Terminal Here', action: () => openTerminal(item.path) });
        if (!isVirtual()) actions.push({ label: 'Delete...', action: () => removeItem(item.path) });
        window.workspaceContextMenu.show(event, actions);
      });
      items.append(button);
    });
  }

  document.querySelectorAll('[data-location]').forEach(button => button.addEventListener('click', () => navigate(locations[button.dataset.location])));
  document.getElementById('viewer-up').addEventListener('click', () => {
    if (current === 'office') navigate('applications');
    else if (current === 'applications') navigate(fs.home);
    else navigate(current.slice(0, current.lastIndexOf('/')) || '/');
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      const warning = fs.create(current, nameInput.value.trim(), kindInput.value);
      nameInput.value = '';
      status.textContent = warning || 'Item created.';
    } catch (error) {
      status.textContent = error.message;
    }
  });
  remove.addEventListener('click', () => {
    if (!selected || isVirtual()) return;
    removeItem(selected);
  });
  document.querySelector('.viewer-main').addEventListener('contextmenu', event => {
    if (event.defaultPrevented || event.target.closest('textarea, input, button')) return;
    if (!isVirtual()) window.workspaceContextMenu.show(event, folderActions(current));
  });
  window.fileViewerOpenDesktop = () => {
    navigate(locations.desktop);
    openWindow('files');
  };
  window.fileViewerCreateOnDesktop = type => {
    window.fileViewerOpenDesktop();
    createItem(locations.desktop, type);
  };
  window.fileViewerTerminalOnDesktop = () => openTerminal(locations.desktop);
  function saveOpenFile() {
    try {
      if (fs.read(openFile) !== openedContent) {
        status.textContent = 'This file changed elsewhere. Copy your edits before reopening it.';
        return;
      }
      const warning = fs.write(openFile, text.value);
      openedContent = text.value;
      status.textContent = warning || 'File saved locally.';
    } catch (error) {
      status.textContent = error.message;
    }
  }
  text.addEventListener('input', saveOpenFile);
  window.fileViewerSave = () => {
    if (!openFile) return;
    saveOpenFile();
  };
  window.fileViewerHasOpenFile = () => Boolean(openFile);
  window.addEventListener('virtualfschange', render);
  render();
})();
