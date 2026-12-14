'use strict';

const syncedSettings = new Set([
  'nextstep-window-motion', 'nextstep-note', 'nextstep-background', 'nextstep-window-theme',
  'nextstep-office-document', 'nextstep-office-sheet', 'nextstep-office-slides',
  'nextstep-calendar', 'nextstep-stickies', 'nextstep-arcade-scores', 'nextstep-studio'
]);
const accountSettings = (() => {
  const session = window.nextstepSession;
  if (session.provider !== 'discord') return null;
  const tab = crypto.randomUUID();
  const prefix = `nextstep-account-${session.id}:settings-pending:`;
  const snapshot = session.settings;
  const timers = new Map();
  const running = new Set();
  const pendingKey = key => `${prefix}${tab}:${key}`;
  const read = key => {
    const raw = localStorage.getItem(pendingKey(key));
    return raw === null ? null : JSON.parse(raw);
  };
  function report(message, warning = false) {
    document.getElementById('settings-sync-status').textContent = message;
    const banner = document.getElementById('settings-sync-warning');
    banner.hidden = !warning;
    banner.textContent = warning ? `${message} Open Preferences for recovery.` : '';
  }
  function queue(key, delay = 700) {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); sync(key); }, delay));
  }
  async function request(method, body) {
    const response = await fetch('/api/settings', method === 'POST' ? {
      method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
      body: JSON.stringify(body)
    } : {});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Server error ${response.status}`);
    return data;
  }
  async function sync(key) {
    if (running.has(key) || !read(key)) return;
    running.add(key);
    try {
      let item = read(key);
      const remote = (await request('GET')).settings[key] || { revision: 0, value: null };
      item = read(key);
      if (!item) return;
      if (remote.revision !== item.base.revision) {
        if (remote.value === item.value ||
            (item.inflight && remote.revision === item.inflight.revision + 1 && remote.value === item.inflight.value)) {
          item.base = remote;
          item.inflight = null;
          localStorage.setItem(pendingKey(key), JSON.stringify(item));
        } else {
          throw new Error(`${key} changed on another device. Both versions are preserved; download the local draft below.`);
        }
      }
      if (item.value === remote.value) {
        localStorage.removeItem(pendingKey(key));
        snapshot[key] = remote;
      } else {
        const sent = { revision: item.base.revision, value: item.value };
        item.inflight = sent;
        localStorage.setItem(pendingKey(key), JSON.stringify(item));
        const result = await request('POST', { name: key, revision: sent.revision, value: sent.value });
        if (result.revision !== sent.revision + 1) throw new Error('Invalid settings revision.');
        item = read(key);
        if (item) {
          item.base = { revision: result.revision, value: sent.value };
          item.inflight = null;
          snapshot[key] = item.base;
          if (item.value === sent.value) localStorage.removeItem(pendingKey(key));
          else localStorage.setItem(pendingKey(key), JSON.stringify(item));
        }
      }
      const pending = hasPending();
      report(pending ? 'Some settings are waiting to sync. Download unsynced drafts before leaving.' : 'Account settings and drafts synced.', pending);
    } catch (error) {
      console.error('Settings sync failed:', error);
      report(`Settings sync failed: ${error.message} Changes remain in this browser.`, true);
    } finally {
      running.delete(key);
      if (read(key) && !timers.has(key)) queue(key, 15000);
    }
  }
  function hasPending() {
    return Object.keys(localStorage).some(key => key.startsWith(prefix));
  }
  function downloadPending() {
    const drafts = {};
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) drafts[key.slice(prefix.length)] = JSON.parse(localStorage.getItem(key));
    }
    if (!Object.keys(drafts).length) { report('No unsynced drafts found.'); return; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(drafts, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'nextstep-unsynced-drafts.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  document.getElementById('download-unsynced-settings').addEventListener('click', downloadPending);
  document.getElementById('discard-unsynced-settings').addEventListener('click', () => {
    if (!hasPending()) { report('No unsynced drafts found.'); return; }
    if (running.size) { report('Wait for the current sync to finish before discarding drafts.', true); return; }
    if (!confirm('Discard all unsynced drafts on this browser? Download them first and close other tabs. This cannot be undone.')) return;
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key);
    }
    report('Unsynced drafts discarded. Reload to see the server versions.');
  });
  document.querySelector('.settings-sync-controls').hidden = false;
  if (hasPending()) report('Unsynced drafts from another tab or earlier session remain in this browser. Download them below.', true);
  return {
    get(key) {
      const item = read(key);
      return item ? item.value : (snapshot[key]?.value ?? null);
    },
    set(key, value) {
      const item = read(key) || { base: snapshot[key] || { revision: 0, value: null }, value, inflight: null };
      item.value = String(value);
      localStorage.setItem(pendingKey(key), JSON.stringify(item));
      report('Settings saved in this browser; syncing...');
      queue(key);
    },
    hasPending,
    async flush() {
      for (const key of syncedSettings) {
        clearTimeout(timers.get(key));
        timers.delete(key);
        await sync(key);
      }
      return !hasPending() && running.size === 0;
    }
  };
})();

const workspaceStorage = {
  prefix: window.nextstepSession.role === 'guest' ? '' : `nextstep-account-${window.nextstepSession.id}:`,
  getItem(key) { return accountSettings && syncedSettings.has(key) ? accountSettings.get(key) : localStorage.getItem(this.prefix + key); },
  setItem(key, value) {
    if (accountSettings && syncedSettings.has(key)) accountSettings.set(key, value);
    else localStorage.setItem(this.prefix + key, value);
  }
};

(() => {
  const current = window.nextstepSession;
  document.querySelectorAll('.current-account').forEach(element => {
    element.textContent = `${current.display_name} (${current.role})`;
  });
  if (current.role === 'admin') {
    document.querySelectorAll('.admin-only').forEach(element => { element.hidden = false; });
  }
  if (current.role === 'guest') {
    document.querySelectorAll('.guest-only').forEach(element => { element.hidden = false; });
    document.getElementById('guest-discord-login').addEventListener('click', () => location.assign('/auth/discord/start'));
    if (new URLSearchParams(location.search).has('discord')) {
      document.getElementById('discord-status').textContent = 'Discord sign-in failed or was cancelled. Please try again.';
    }
  }
  if (current.provider === 'discord') {
    document.querySelector('.prefs-footnote').textContent = 'Discord account files, notes, office drafts and settings sync with the server.';
  }

  async function request(url, options = {}) {
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Request failed.');
    return result;
  }
  const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': current.csrf };
  document.querySelectorAll('.sign-out').forEach(button => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (window.templeShutdown) await window.templeShutdown();
      if (window.windowsXpShutdown) await window.windowsXpShutdown();
      if (current.role !== 'guest') {
        do {
          if (!await window.syncWorkspaceFiles()) throw new Error('Files could not be synced. Reconnect and try again.');
        } while (window.filesSyncPending());
        if (accountSettings && !await accountSettings.flush()) {
          throw new Error('Settings or drafts are not synced. Download the unsynced drafts in Preferences before leaving.');
        }
      }
      await request('/api/logout', { method: 'POST', headers, body: '{}' });
      window.location.assign(window.location.hostname === 'krumpy.xyz' ? '/login?manual=1' : '/login');
    } catch (error) {
      console.error('Sign-out failed:', error);
      document.getElementById('account-status').textContent = 'Could not sign out. Open Preferences for details.';
      document.getElementById('prefs-account-status').textContent = error.message;
      button.disabled = false;
    }
  }));
  if (current.role !== 'admin') return;

  const list = document.getElementById('user-list');
  const status = document.getElementById('users-status');
  async function refreshUsers() {
    try {
      const result = await request('/api/users');
      list.replaceChildren();
      result.users.forEach(user => {
        const row = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = `${user.display_name} — ${user.role === 'admin' ? 'Administrators' : 'Users'} `;
        const view = document.createElement('button');
        view.type = 'button';
        view.textContent = 'View data';
        view.addEventListener('click', async () => {
          try {
            const data = await request(`/api/user-data?id=${encodeURIComponent(user.id)}`);
            const output = document.getElementById('user-data');
            output.textContent = JSON.stringify(data, null, 2);
            output.hidden = false;
            status.textContent = `Showing data for ${user.display_name}.`;
          } catch (error) { status.textContent = error.message; }
        });
        row.append(label, view);
        if (user.role !== 'admin') {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = 'Delete account';
          remove.addEventListener('click', async () => {
            if (!confirm(`Delete ${user.display_name} and all their server data? This cannot be undone.`)) return;
            try {
              await request('/api/user-delete', { method: 'POST', headers, body: JSON.stringify({ id: user.id }) });
              document.getElementById('user-data').hidden = true;
              status.textContent = 'Account deleted.';
              await refreshUsers();
            } catch (error) { status.textContent = error.message; }
          });
          row.append(remove);
        }
        list.append(row);
      });
    } catch (error) {
      console.error('Unable to load users:', error);
      status.textContent = error.message;
    }
  }
  document.getElementById('user-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    status.textContent = 'Creating account…';
    try {
      await request('/api/users', {
        method: 'POST', headers,
        body: JSON.stringify({ username: form.elements.newUsername.value, password: form.elements.newPassword.value, role: form.elements.role.value })
      });
      form.reset();
      status.textContent = 'Account created.';
      await refreshUsers();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  refreshUsers();
})();
