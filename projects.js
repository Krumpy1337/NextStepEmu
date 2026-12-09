'use strict';

(() => {
  const fs = window.virtualFS;
  const filename = '.project-tracker.json';
  const path = `${fs.home}/${filename}`;
  const select = document.getElementById('projects-select');
  const board = document.getElementById('projects-board');
  const status = document.getElementById('projects-status');
  const form = document.getElementById('projects-issue-form');
  const title = document.getElementById('projects-title');
  const description = document.getElementById('projects-description');
  const states = ['Backlog', 'In Progress', 'Done'];
  let data = null;
  let saved = null;
  let loading = false;
  let writing = false;

  function validate(value) {
    if (!value || value.version !== 1 || !Array.isArray(value.projects)) throw new Error('Invalid project tracker data.');
    const ids = new Set();
    for (const project of value.projects) {
      if (!project || typeof project.id !== 'string' || ids.has(project.id) ||
          typeof project.name !== 'string' || !project.name.trim() || !Array.isArray(project.issues)) {
        throw new Error('Invalid project tracker data.');
      }
      ids.add(project.id);
      for (const issue of project.issues) {
        if (!issue || typeof issue.id !== 'string' || ids.has(issue.id) ||
            typeof issue.title !== 'string' || !issue.title.trim() ||
            typeof issue.description !== 'string' || !states.includes(issue.status)) {
          throw new Error('Invalid project tracker data.');
        }
        ids.add(issue.id);
      }
    }
    return value;
  }
  function updateControls() {
    select.disabled = !data || !data.projects.length;
    document.getElementById('projects-new').disabled = !data;
    document.getElementById('projects-delete').disabled = !data || !data.projects.length;
    form.querySelectorAll('input, button').forEach(element => { element.disabled = !data || !data.projects.length; });
  }
  function render() {
    const selected = select.value;
    select.replaceChildren();
    if (data) for (const project of data.projects) {
      const option = document.createElement('option');
      option.value = project.id;
      option.textContent = project.name;
      select.append(option);
    }
    if (data?.projects.some(project => project.id === selected)) select.value = selected;
    board.replaceChildren();
    const project = data?.projects.find(item => item.id === select.value);
    if (project) for (const state of states) {
      const column = document.createElement('section');
      column.className = 'projects-column';
      const heading = document.createElement('h3');
      heading.textContent = state;
      column.append(heading);
      for (const issue of project.issues.filter(item => item.status === state)) {
        const card = document.createElement('article');
        card.className = 'projects-issue';
        const name = document.createElement('strong');
        name.textContent = issue.title;
        const detail = document.createElement('p');
        detail.textContent = issue.description;
        const move = document.createElement('select');
        move.setAttribute('aria-label', `Status for ${issue.title}`);
        for (const item of states) {
          const option = document.createElement('option');
          option.value = item;
          option.textContent = item;
          move.append(option);
        }
        move.value = issue.status;
        move.addEventListener('change', () => change(next => {
          next.projects.find(item => item.id === project.id).issues.find(item => item.id === issue.id).status = move.value;
        }));
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.textContent = 'Edit';
        edit.addEventListener('click', () => {
          const newTitle = prompt('Issue title:', issue.title);
          if (newTitle === null) return;
          if (!newTitle.trim()) { status.textContent = 'Issue title cannot be empty.'; return; }
          const newDescription = prompt('Issue description:', issue.description);
          if (newDescription === null) return;
          change(next => {
            const item = next.projects.find(item => item.id === project.id).issues.find(item => item.id === issue.id);
            item.title = newTitle.trim();
            item.description = newDescription;
          });
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Delete';
        remove.addEventListener('click', () => {
          if (confirm(`Delete issue "${issue.title}"?`)) change(next => {
            const item = next.projects.find(value => value.id === project.id);
            item.issues = item.issues.filter(value => value.id !== issue.id);
          });
        });
        card.append(name, detail, move, edit, remove);
        column.append(card);
      }
      board.append(column);
    }
    updateControls();
  }
  function change(mutate) {
    if (!data) return false;
    try {
      if (fs.read(path) !== saved) throw new Error('Projects changed elsewhere. Reload before editing.');
      const next = structuredClone(data);
      mutate(next);
      const raw = JSON.stringify(validate(next));
      writing = true;
      const warning = fs.write(path, raw);
      data = next;
      saved = raw;
      render();
      status.textContent = warning || 'Saved to your virtual workspace; account file sync runs automatically.';
      return true;
    } catch (error) {
      status.textContent = error.message;
      render();
      return false;
    } finally { writing = false; }
  }
  async function load() {
    if (loading) return;
    loading = true;
    status.textContent = 'Loading projects...';
    try {
      if (window.nextstepSession.role !== 'guest' && !await window.syncWorkspaceFiles()) {
        throw new Error('Could not sync workspace files. Reconnect and select Reload.');
      }
      if (!fs.list(fs.home).some(item => item.name === filename)) {
        const initial = { version: 1, projects: [{
          id: crypto.randomUUID(), name: 'KrumpyOS', issues: [{
            id: crypto.randomUUID(), title: 'Prepare a boot image for the KrumpyOS app',
            description: 'Create a bootable release and integrate it with the browser emulator.', status: 'Backlog'
          }]
        }] };
        writing = true;
        const warning = fs.create(fs.home, filename, 'file', JSON.stringify(initial));
        writing = false;
        if (warning) status.textContent = warning;
      }
      saved = fs.read(path);
      data = validate(JSON.parse(saved));
      render();
      if (!status.textContent.startsWith('Warning:')) status.textContent = 'Projects loaded from your virtual workspace.';
    } catch (error) {
      data = null;
      saved = null;
      render();
      status.textContent = `Unable to load projects: ${error.message}`;
    } finally { writing = false; loading = false; }
  }
  select.addEventListener('change', render);
  document.getElementById('projects-reload').addEventListener('click', load);
  document.getElementById('projects-new').addEventListener('click', () => {
    const name = prompt('Project name:');
    if (name === null) return;
    if (!name.trim()) { status.textContent = 'Project name cannot be empty.'; return; }
    const id = crypto.randomUUID();
    if (change(next => next.projects.push({ id, name: name.trim(), issues: [] }))) {
      select.value = id;
      render();
    }
  });
  document.getElementById('projects-delete').addEventListener('click', () => {
    const project = data?.projects.find(item => item.id === select.value);
    if (project && confirm(`Delete "${project.name}" and all its issues?`)) {
      change(next => { next.projects = next.projects.filter(item => item.id !== project.id); });
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const project = data?.projects.find(item => item.id === select.value);
    if (!project || !title.value.trim()) { status.textContent = 'Enter an issue title.'; return; }
    if (change(next => next.projects.find(item => item.id === project.id).issues.push({
      id: crypto.randomUUID(), title: title.value.trim(), description: description.value, status: 'Backlog'
    }))) {
      title.value = '';
      description.value = '';
    }
  });
  window.addEventListener('virtualfschange', () => {
    if (writing || loading || !data) return;
    try {
      if (fs.read(path) !== saved) {
        data = null;
        saved = null;
        render();
        status.textContent = 'Projects changed elsewhere. Select Reload before editing.';
      }
    } catch (error) {
      data = null;
      saved = null;
      render();
      status.textContent = `Projects unavailable: ${error.message}. Select Reload.`;
    }
  });
  updateControls();
  load();
})();
