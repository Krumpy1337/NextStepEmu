'use strict';

(() => {
  const apps = [
    ['paint', 'Pixel Paint'],
    ['arcade', 'Arcade'],
    ['media', 'Media Viewer'],
    ['monitor', 'System Monitor'],
    ['calendar', 'Calendar & Tasks'],
    ['stickies', 'Sticky Notes'],
    ['chat', 'Retro Chat'],
    ['studio', 'Theme Studio'],
    ['projects', 'Project Tracker']
  ];
  const contents = {
    paint: `<div class="app-toolbar"><label>Color <input id="paint-color" type="color" value="#302638"></label><label>Tool <select id="paint-tool"><option value="brush">Brush</option><option value="eraser">Eraser</option></select></label><button class="classic-button" id="paint-clear">Clear</button><button class="classic-button" id="paint-save">Save to Desktop</button><button class="classic-button" id="paint-wallpaper">Set wallpaper</button></div><canvas id="paint-canvas" width="320" height="200" aria-label="Pixel drawing canvas"></canvas><div class="statusbar" id="paint-status" role="status">Draw on the canvas.</div>`,
    arcade: `<div class="app-toolbar"><button class="classic-button" id="arcade-snake">Snake</button><button class="classic-button" id="arcade-mines">Minesweeper</button><button class="classic-button" id="arcade-new">New game</button></div><div id="arcade-game"></div><div class="statusbar" id="arcade-status" role="status"></div>`,
    media: `<div class="app-toolbar"><button class="classic-button" id="media-virtual">Virtual Desktop</button><button class="classic-button" id="media-local">Local Drive</button><button class="classic-button" id="media-up">Up</button><span id="media-path"></span></div><div id="media-files" class="app-list"></div><div id="media-preview"></div><div class="statusbar" id="media-status" role="status"></div>`,
    monitor: `<div class="app-toolbar"><button class="classic-button" id="monitor-refresh">Refresh</button></div><div id="monitor-data" class="app-list"></div><div class="statusbar">Browser workspace information, not host CPU or RAM usage.</div>`,
    calendar: `<form id="calendar-form" class="app-toolbar"><label>Date and time <input id="calendar-date" type="datetime-local" required></label><label>Task or event <input id="calendar-title" maxlength="160" required></label><button class="classic-button">Add</button></form><p>Reminders appear while this desktop is open.</p><div id="calendar-list" class="app-list"></div><div class="statusbar" id="calendar-status" role="status"></div>`,
    stickies: `<div class="app-toolbar"><button class="classic-button" id="sticky-add">New sticky note</button><button class="classic-button" id="sticky-show">Show notes</button><button class="classic-button" id="sticky-hide">Hide notes</button></div><p>Drag notes by their title bar. Notes are saved as you type.</p><div class="statusbar" id="sticky-status" role="status"></div>`,
    chat: `<p>Public room. Signed-in accounts can post; guests can read. Messages are kept for 30 days.</p><div id="chat-messages" class="chat-messages" aria-live="polite"></div><form id="chat-form" class="app-toolbar"><label class="sr-only" for="chat-input">Message</label><input id="chat-input" maxlength="500" placeholder="Write a message" required><button class="classic-button">Send</button></form><div class="statusbar" id="chat-status" role="status"></div>`,
    studio: `<div class="app-toolbar"><label>Title color <input type="color" id="studio-title" value="#665965"></label><label>Accent color <input type="color" id="studio-accent" value="#d3bec7"></label><label>Desktop color <input type="color" id="studio-desktop" value="#696872"></label><label>Icons <select id="studio-icons"><option value="color">Color</option><option value="mono">Monochrome</option></select></label><label><input type="checkbox" id="studio-sounds"> Interface sounds</label><button class="classic-button" id="studio-apply">Apply</button><button class="classic-button" id="studio-reset">Reset</button></div><p>Use your own colors or the existing Preferences themes. Paint can set a custom wallpaper.</p><div class="statusbar" id="studio-status" role="status"></div>`,
    projects: `<div class="app-toolbar"><label>Project <select id="projects-select"></select></label><button type="button" class="classic-button" id="projects-new">New project</button><button type="button" class="classic-button" id="projects-delete">Delete project</button><button type="button" class="classic-button" id="projects-reload">Reload</button></div><form id="projects-issue-form" class="app-toolbar"><label>Issue <input id="projects-title" maxlength="160" required></label><label>Description <input id="projects-description" maxlength="1000"></label><button class="classic-button">Add issue</button></form><div class="projects-board" id="projects-board"></div><div class="statusbar" id="projects-status" role="status">Loading projects...</div>`
  };
  const menu = document.getElementById('workspace-menu');
  const separator = menu.querySelector('.menu-separator');
  const container = document.getElementById('windows');
  for (const [id, label] of apps) {
    const item = document.createElement('button');
    item.dataset.open = id;
    item.textContent = label;
    menu.insertBefore(item, separator);
    const app = document.createElement('article');
    app.className = 'window extra-window';
    app.id = `window-${id}`;
    app.dataset.window = id;
    app.setAttribute('aria-label', `${label} window`);
    app.hidden = true;
    const titlebar = document.createElement('div');
    titlebar.className = 'titlebar';
    const close = document.createElement('button');
    close.className = 'window-close';
    close.setAttribute('aria-label', `Close ${label}`);
    const title = document.createElement('span');
    title.textContent = label;
    const minimize = document.createElement('button');
    minimize.className = 'window-minimize';
    minimize.setAttribute('aria-label', `Minimize ${label}`);
    titlebar.append(close, title, minimize);
    const content = document.createElement('div');
    content.className = 'window-content extra-content';
    content.innerHTML = contents[id];
    app.append(titlebar, content);
    container.append(app);
  }
})();
