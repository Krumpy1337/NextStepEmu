'use strict';

const desktop = document.getElementById('desktop');
const windows = [...document.querySelectorAll('[data-window]')];
const dockButtons = [...document.querySelectorAll('.dock [data-open]')];
const menu = document.getElementById('workspace-menu');
const minimizedStrip = document.getElementById('minimized-windows');
const minimized = new Set();
const windowFocus = new WeakMap();
const menuLauncher = document.getElementById('workspace-launcher');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const windowAnimations = new WeakMap();
const motionSelect = document.getElementById('window-motion');
let motionMode = 'always';
try {
  const savedMotion = workspaceStorage.getItem('nextstep-window-motion');
  if (['always', 'system', 'off'].includes(savedMotion)) motionMode = savedMotion;
} catch (error) {
  console.error('Unable to load window animation preference:', error);
  document.querySelector('.prefs-footnote').textContent = 'Local storage unavailable; changes will not persist.';
}
motionSelect.value = motionMode;
let highestLayer = 2;

function closeMenu() {
  menu.hidden = true;
  menuLauncher.setAttribute('aria-expanded', 'false');
}

function showMenu(x, y) {
  menu.hidden = false;
  menuLauncher.setAttribute('aria-expanded', 'true');
  menu.style.left = `${Math.max(0, Math.min(x, desktop.clientWidth - menu.offsetWidth))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, desktop.clientHeight - menu.offsetHeight))}px`;
}

const contextMenu = document.createElement('div');
contextMenu.className = 'context-menu';
contextMenu.setAttribute('role', 'menu');
contextMenu.hidden = true;
desktop.append(contextMenu);
let contextReturnFocus = null;
function closeContextMenu(restoreFocus = false) {
  contextMenu.hidden = true;
  if (restoreFocus && contextReturnFocus?.isConnected) contextReturnFocus.focus();
}
window.workspaceContextMenu = {
  show(event, actions) {
    event.preventDefault();
    closeMenu();
    contextReturnFocus = document.activeElement;
    contextMenu.replaceChildren();
    actions.forEach(({ label, action }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.textContent = label;
      button.addEventListener('click', () => {
        closeContextMenu();
        action();
      });
      contextMenu.append(button);
    });
    contextMenu.hidden = false;
    const bounds = desktop.getBoundingClientRect();
    const targetBounds = event.target.getBoundingClientRect();
    const x = event.clientX || targetBounds.left;
    const y = event.clientY || targetBounds.bottom;
    contextMenu.style.left = `${Math.max(0, Math.min(x - bounds.left, bounds.width - contextMenu.offsetWidth))}px`;
    contextMenu.style.top = `${Math.max(0, Math.min(y - bounds.top, bounds.height - contextMenu.offsetHeight))}px`;
    contextMenu.querySelector('button')?.focus();
  }
};
desktop.addEventListener('contextmenu', event => {
  const icon = event.target.closest('.desktop-icon');
  if (icon) {
    window.workspaceContextMenu.show(event, [{ label: 'Open', action: () => openWindow(icon.dataset.open) }]);
  } else if (!event.target.closest('.window, .dock, .minimized-windows, .menu, .workspace-launcher, .context-menu')) {
    window.workspaceContextMenu.show(event, [
      { label: 'Open Desktop Folder', action: () => window.fileViewerOpenDesktop() },
      { label: 'New File...', action: () => window.fileViewerCreateOnDesktop('file') },
      { label: 'New Folder...', action: () => window.fileViewerCreateOnDesktop('directory') },
      { label: 'Open Terminal Here', action: () => window.fileViewerTerminalOnDesktop() },
      { label: 'Arrange Windows', action: () => document.getElementById('tidy').click() }
    ]);
  }
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.context-menu')) closeContextMenu();
});
contextMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeContextMenu(true);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const buttons = [...contextMenu.querySelectorAll('button')];
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    const index = buttons.indexOf(document.activeElement);
    buttons[(index + offset + buttons.length) % buttons.length].focus();
  }
});
menuLauncher.addEventListener('click', () => {
  if (!menu.hidden) {
    closeMenu();
    return;
  }
  const bounds = menuLauncher.getBoundingClientRect();
  showMenu(bounds.left, bounds.bottom + 3);
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.menu, .workspace-launcher')) closeMenu();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.hidden) {
    closeMenu();
    menuLauncher.focus();
  }
});
menu.addEventListener('click', event => {
  if (event.target.closest('button')) closeMenu();
});

function refreshDock() {
  dockButtons.forEach(button => {
    const app = windows.find(windowElement => windowElement.dataset.window === button.dataset.open);
    button.classList.toggle('is-open', Boolean(app && ((!app.hidden && !app.inert) || minimized.has(app))));
  });
}

function refreshMinimized() {
  minimizedStrip.replaceChildren();
  for (const app of minimized) {
    const label = app.querySelector('.titlebar > span').textContent;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', `Restore ${label}`);
    button.title = `Restore ${label}`;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    const dock = dockButtons.find(item => item.dataset.open === app.dataset.window);
    use.setAttribute('href', dock?.querySelector('use')?.getAttribute('href') || '#icon-computer');
    svg.append(use);
    const text = document.createElement('span');
    text.textContent = label;
    button.append(svg, text);
    button.addEventListener('click', () => openWindow(app.dataset.window));
    minimizedStrip.append(button);
  }
  minimizedStrip.hidden = minimized.size === 0;
}

function cancelWindowAnimation(app) {
  const active = windowAnimations.get(app);
  if (active) {
    clearTimeout(active.timeout);
    active.animation.cancel();
    windowAnimations.delete(app);
  }
}

function motionEnabled() {
  return motionMode === 'always' || (motionMode === 'system' && !reducedMotion.matches);
}

function finishWindowAnimations() {
  windows.forEach(app => {
    cancelWindowAnimation(app);
    if (app.inert) app.hidden = true;
  });
}

function animateWindow(app, opening) {
  cancelWindowAnimation(app);
  if (!motionEnabled()) {
    if (!opening) app.hidden = true;
    return;
  }
  const small = { opacity: 0, transform: 'translateY(14px) scale(0.78, 0.72)' };
  const full = { opacity: 1, transform: 'scale(1)' };
  const animation = app.animate(opening ? [small, full] : [full, small], {
    duration: 200,
    easing: opening ? 'ease-out' : 'ease-in'
  });
  const finish = () => {
    const active = windowAnimations.get(app);
    if (!active || active.animation !== animation) return;
    clearTimeout(active.timeout);
    if (!opening) app.hidden = true;
    windowAnimations.delete(app);
    animation.cancel();
  };
  windowAnimations.set(app, { animation, timeout: setTimeout(finish, 400) });
  animation.onfinish = finish;
}

function openWindow(name) {
  const app = windows.find(windowElement => windowElement.dataset.window === name);
  if (!app) return;
  const restoring = minimized.delete(app);
  if (restoring) refreshMinimized();
  const opening = app.hidden || app.inert;
  app.inert = false;
  app.hidden = false;
  app.style.zIndex = ++highestLayer;
  if (opening) animateWindow(app, true);
  refreshDock();
  const previous = windowFocus.get(app);
  if (restoring && previous && app.contains(previous)) previous.focus();
  else if (name === 'terminal') {
    const vim = document.getElementById('vim-editor');
    if (!document.getElementById('btop').hidden) document.getElementById('btop-screen').focus();
    else (vim.hidden ? document.getElementById('terminal-input') :
      document.getElementById('vim-command-form').hidden ? document.getElementById('vim-buffer') : document.getElementById('vim-command')).focus();
  }
}

function closeWindow(app, minimize = false) {
  if (app.hidden || app.inert) return;
  if (minimize) {
    minimized.add(app);
    refreshMinimized();
  } else {
    minimized.delete(app);
    windowFocus.delete(app);
    refreshMinimized();
  }
  if (app.contains(document.activeElement)) {
    const dockButton = dockButtons.find(button => button.dataset.open === app.dataset.window);
    const restoreButton = [...minimizedStrip.children].find(button => button.getAttribute('aria-label') === `Restore ${app.querySelector('.titlebar > span').textContent}`);
    (restoreButton || dockButton || menuLauncher).focus();
  }
  app.inert = true;
  animateWindow(app, false);
  refreshDock();
}

window.workspaceWindows = {
  open: openWindow,
  isMinimized: app => minimized.has(app),
  close(app) {
    if (minimized.delete(app)) {
      windowFocus.delete(app);
      refreshMinimized();
      refreshDock();
    } else closeWindow(app);
  }
};

reducedMotion.addEventListener('change', () => {
  if (!motionEnabled()) finishWindowAnimations();
});
motionSelect.addEventListener('change', () => {
  motionMode = motionSelect.value;
  if (!motionEnabled()) finishWindowAnimations();
  try {
    workspaceStorage.setItem('nextstep-window-motion', motionMode);
  } catch (error) {
    console.error('Unable to save window animation preference:', error);
    document.querySelector('.prefs-footnote').textContent = 'Unable to save window animation preference in this browser.';
  }
});

document.querySelectorAll('[data-open]').forEach(button => {
  button.addEventListener('click', () => openWindow(button.dataset.open));
});

windows.forEach(app => {
  app.addEventListener('pointerdown', () => { app.style.zIndex = ++highestLayer; });
  app.addEventListener('focusin', event => {
    if (!event.target.matches('.window-close, .window-minimize')) windowFocus.set(app, event.target);
  });
  app.querySelector('.window-close').addEventListener('click', () => closeWindow(app));
  app.querySelector('.window-minimize').addEventListener('click', () => closeWindow(app, true));

  const titlebar = app.querySelector('.titlebar');
  titlebar.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('button')) return;
    const bounds = app.getBoundingClientRect();
    const offsetX = event.clientX - bounds.left;
    const offsetY = event.clientY - bounds.top;
    titlebar.setPointerCapture(event.pointerId);
    function move(moveEvent) {
      const maxX = Math.max(0, desktop.clientWidth - app.offsetWidth);
      const maxY = Math.max(0, desktop.clientHeight - titlebar.offsetHeight);
      app.style.left = `${Math.max(0, Math.min(maxX, moveEvent.clientX - offsetX))}px`;
      app.style.top = `${Math.max(0, Math.min(maxY, moveEvent.clientY - offsetY))}px`;
    }
    function stop() {
      titlebar.removeEventListener('pointermove', move);
      titlebar.removeEventListener('pointerup', stop);
      titlebar.removeEventListener('pointercancel', stop);
    }
    titlebar.addEventListener('pointermove', move);
    titlebar.addEventListener('pointerup', stop);
    titlebar.addEventListener('pointercancel', stop);
  });
});

document.getElementById('tidy').addEventListener('click', () => {
  windows.forEach(app => { app.style.left = ''; app.style.top = ''; });
});

function updateClock() {
  const now = new Date();
  document.getElementById('clock').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  document.getElementById('date').textContent = now.toLocaleDateString([], { month: 'short', day: 'numeric' }).toUpperCase();
}
updateClock();
setInterval(updateClock, 1000);
if (window.location.hostname === 'krumpy.xyz') {
  document.getElementById('window-workspace').hidden = true;
  openWindow('browser');
}
if (window.nextstepSession.role === 'guest') {
  document.body.classList.add('guest-onboarding');
  openWindow('get-started');
}
refreshDock();
windows.filter(app => !app.hidden).forEach(app => animateWindow(app, true));

const note = document.getElementById('note-text');
const saveState = document.getElementById('save-state');
try {
  const savedNote = workspaceStorage.getItem('nextstep-note');
  if (savedNote !== null) note.value = savedNote;
} catch {
  saveState.textContent = 'Local storage unavailable';
}
note.addEventListener('input', () => {
  try {
    workspaceStorage.setItem('nextstep-note', note.value);
    saveState.textContent = 'Saved locally';
  } catch {
    saveState.textContent = 'Unable to save';
  }
});

const backgroundSwatches = () => [...document.querySelectorAll('.swatch[data-background]')];
const wallpaperSwatches = document.getElementById('wallpaper-swatches');
const wallpaperStatus = document.getElementById('wallpaper-status');
const refreshWallpapers = document.getElementById('refresh-wallpapers');
let currentBackground = 'wallpaper';
function setBackground(name) {
  currentBackground = name;
  desktop.dataset.background = name;
  const swatches = backgroundSwatches();
  const selected = swatches.find(button => button.dataset.background === name);
  if (selected?.dataset.wallpaperUrl) {
    desktop.style.setProperty('--desktop-image', `url("${selected.dataset.wallpaperUrl}")`);
  } else desktop.style.removeProperty('--desktop-image');
  swatches.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.background === name)));
}
try {
  const savedBackground = workspaceStorage.getItem('nextstep-background');
  if (backgroundSwatches().some(button => button.dataset.background === savedBackground)) setBackground(savedBackground);
  else if (savedBackground?.startsWith('image:')) currentBackground = savedBackground;
} catch {
  document.querySelector('.prefs-footnote').textContent = 'Local storage unavailable; changes will not persist.';
}
document.querySelector('.prefs-content').addEventListener('click', event => {
  const button = event.target.closest('.swatch[data-background]');
  if (!button) return;
  setBackground(button.dataset.background);
  desktop.dispatchEvent(new CustomEvent('workspace-background-change'));
  try {
    workspaceStorage.setItem('nextstep-background', button.dataset.background);
  } catch {
    document.querySelector('.prefs-footnote').textContent = 'Unable to save background in this browser.';
  }
});

async function loadWallpapers() {
  refreshWallpapers.disabled = true;
  wallpaperStatus.textContent = 'Loading wallpapers...';
  try {
    const response = await fetch('/api/wallpapers', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Server returned ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data.wallpapers) || !data.wallpapers.every(image =>
      typeof image.name === 'string' && typeof image.url === 'string' &&
      /^\/wallpapers\/[A-Za-z0-9_.!~*'()%\-]+$/.test(image.url))) {
      throw new Error('Invalid wallpaper list.');
    }
    const buttons = data.wallpapers.map(image => {
      const button = document.createElement('button');
      button.className = 'swatch';
      button.dataset.background = image.url === '/wallpapers/wallpaper.png' ? 'wallpaper' : `image:${image.url}`;
      button.dataset.wallpaperUrl = image.url;
      button.style.backgroundImage = `url("${image.url}")`;
      button.setAttribute('aria-label', image.name);
      button.title = image.name;
      return button;
    });
    wallpaperSwatches.replaceChildren(...buttons);
    const available = backgroundSwatches().some(button => button.dataset.background === currentBackground);
    if (available) setBackground(currentBackground);
    else setBackground('slate');
    wallpaperStatus.textContent = !available ? 'Selected wallpaper is no longer available. Choose another background.' :
      buttons.length ? `${buttons.length} image${buttons.length === 1 ? '' : 's'} available.` :
        'No images found. Add pictures to the wallpapers folder, then refresh.';
  } catch (error) {
    console.error('Unable to load wallpapers:', error);
    wallpaperStatus.textContent = `Unable to load wallpapers: ${error.message} Try Refresh images.`;
  } finally {
    refreshWallpapers.disabled = false;
  }
}
refreshWallpapers.addEventListener('click', loadWallpapers);
loadWallpapers();

const themeButtons = [...document.querySelectorAll('.theme-swatch')];
function setWindowTheme(theme) {
  desktop.dataset.windowTheme = theme;
  themeButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.windowTheme === theme)));
  desktop.dispatchEvent(new CustomEvent('workspace-theme-change', { detail: theme }));
}
try {
  const savedTheme = workspaceStorage.getItem('nextstep-window-theme');
  if (themeButtons.some(button => button.dataset.windowTheme === savedTheme)) setWindowTheme(savedTheme);
} catch {
  document.querySelector('.prefs-footnote').textContent = 'Local storage unavailable; changes will not persist.';
}
themeButtons.forEach(button => button.addEventListener('click', () => {
  setWindowTheme(button.dataset.windowTheme);
  try {
    workspaceStorage.setItem('nextstep-window-theme', button.dataset.windowTheme);
  } catch {
    document.querySelector('.prefs-footnote').textContent = 'Unable to save window theme in this browser.';
  }
}));

