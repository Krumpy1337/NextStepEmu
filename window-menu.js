'use strict';

(() => {
  const menus = [];
  function closeMenus() {
    menus.forEach(({ button, list }) => {
      button.setAttribute('aria-expanded', 'false');
      list.hidden = true;
    });
  }
  function canSave(app) {
    return ['notes', 'writer', 'sheet', 'slides', 'code'].includes(app) ||
      (app === 'files' && window.fileViewerHasOpenFile());
  }
  function save(app) {
    if (app === 'notes') document.getElementById('note-text').dispatchEvent(new Event('input', { bubbles: true }));
    else if (app === 'files') window.fileViewerSave();
    else if (app === 'code') window.codeEditorSave();
    else if (Object.hasOwn(window.officeActions, app)) window.officeActions[app]();
  }
  function addAction(list, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      closeMenus();
      action();
    });
    list.append(button);
    return button;
  }
  function addMenu(bar, name) {
    const group = document.createElement('div');
    group.className = 'window-menu';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.setAttribute('aria-expanded', 'false');
    const list = document.createElement('div');
    list.className = 'window-menu-list';
    list.hidden = true;
    group.append(button, list);
    bar.append(group);
    menus.push({ button, list });
    button.addEventListener('click', () => {
      const open = list.hidden;
      closeMenus();
      list.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    });
    return { button, list };
  }

  document.querySelectorAll('[data-window]').forEach(app => {
    const bar = document.createElement('div');
    bar.className = 'window-menubar';
    const file = addMenu(bar, 'File');
    addAction(file.list, 'Open File Viewer', () => openWindow('files'));
    const saveButton = addAction(file.list, 'Save', () => save(app.dataset.window));
    file.button.addEventListener('click', () => { saveButton.disabled = !canSave(app.dataset.window); });
    const windowMenu = addMenu(bar, 'Window');
    addAction(windowMenu.list, 'Minimize', () => app.querySelector('.window-minimize').click());
    addAction(windowMenu.list, 'Close', () => app.querySelector('.window-close').click());
    addAction(windowMenu.list, 'Arrange Windows', () => document.getElementById('tidy').click());
    app.querySelector('.titlebar').after(bar);
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.window-menu')) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMenus();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      const app = event.target.closest('.window');
      if (app && canSave(app.dataset.window)) {
        event.preventDefault();
        save(app.dataset.window);
      }
    }
  });
})();
