'use strict';

(() => {
  const clientId = window.spotifyClientId;
  const persistent = window.nextstepSession.provider === 'discord';
  const redirectUri = `${location.origin}/spotify-callback.html`;
  const connect = document.getElementById('music-connect');
  const disconnect = document.getElementById('music-disconnect');
  const status = document.getElementById('music-status');
  const search = document.getElementById('music-search');
  const query = document.getElementById('music-query');
  const results = document.getElementById('music-results');
  const title = document.getElementById('music-title');
  const artist = document.getElementById('music-artist');
  const art = document.getElementById('music-art');
  const link = document.getElementById('music-track-link');
  const previous = document.getElementById('music-previous');
  const toggle = document.getElementById('music-toggle');
  const next = document.getElementById('music-next');
  const volume = document.getElementById('music-volume');
  const transfer = document.getElementById('music-transfer');
  const seek = document.getElementById('music-seek');
  const time = document.getElementById('music-time');
  const device = document.getElementById('music-device');
  const searchTab = document.getElementById('music-search-tab');
  const playlistsTab = document.getElementById('music-playlists-tab');
  const searchPanel = document.getElementById('music-search-panel');
  const playlistsPanel = document.getElementById('music-playlists-panel');
  const playlists = document.getElementById('music-playlists');
  const playlistsPrev = document.getElementById('music-playlists-prev');
  const playlistsNext = document.getElementById('music-playlists-next');
  const playlistsRefresh = document.getElementById('music-playlists-refresh');
  const playlistsPage = document.getElementById('music-playlists-page');
  let tokens = null;
  let player = null;
  let deviceId = null;
  let authorization = null;
  let refresh = null;
  let generation = 0;
  let sdkPromise = null;
  let searchGeneration = 0;
  let playback = null;
  let playbackReceived = 0;
  let syncTimer = null;
  let syncInFlight = false;
  let syncAgain = false;
  let syncRetryAfter = 0;
  let scrubbing = false;
  let playlistOffset = 0;
  let playlistHasNext = false;
  let playlistLoaded = false;
  let playlistGeneration = 0;

  function report(message) { status.textContent = message; }
  function errorMessage(error) {
    console.error('Music Player:', error);
    report(error.message || 'Spotify request failed.');
  }
  function updateControls() {
    const active = Boolean(tokens && playback?.device?.id && !playback.device.is_restricted);
    const disallows = playback?.actions?.disallows || {};
    previous.disabled = !active || Boolean(disallows.skipping_prev);
    next.disabled = !active || Boolean(disallows.skipping_next);
    toggle.disabled = !active || Boolean(playback?.is_playing ? disallows.pausing : disallows.resuming);
    volume.disabled = !active || playback?.device?.supports_volume === false || typeof playback?.device?.volume_percent !== 'number';
    seek.disabled = !active || !playback?.item?.duration_ms || Boolean(disallows.seeking);
    query.disabled = search.querySelector('button').disabled = !tokens;
    transfer.disabled = !tokens || !player || !deviceId || playback?.device?.id === deviceId || Boolean(disallows.transferring_playback);
    playlistsRefresh.disabled = !tokens;
    playlistsPrev.disabled = !tokens || !playlistLoaded || playlistOffset === 0;
    playlistsNext.disabled = !tokens || !playlistLoaded || !playlistHasNext;
    connect.hidden = Boolean(tokens);
    disconnect.hidden = !tokens;
  }
  function resetTrack() {
    title.textContent = 'Nothing playing';
    artist.textContent = tokens ? 'Start playback in Spotify or choose a song.' : 'Connect Spotify to begin.';
    art.hidden = true;
    art.removeAttribute('src');
    link.hidden = true;
    link.removeAttribute('href');
    device.textContent = 'No active Spotify device';
    time.textContent = '0:00 / 0:00';
    seek.max = '0';
    seek.value = '0';
    toggle.textContent = '▶ Play';
  }
  function disconnectPlayer() {
    generation++;
    searchGeneration++;
    playlistGeneration++;
    clearTimeout(syncTimer);
    syncTimer = null;
    syncInFlight = false;
    syncAgain = false;
    syncRetryAfter = 0;
    scrubbing = false;
    if (authorization) {
      clearInterval(authorization.timer);
      authorization.popup.close();
      authorization = null;
    }
    if (player) player.disconnect();
    player = null;
    deviceId = null;
    tokens = null;
    refresh = null;
    playback = null;
    playlistOffset = 0;
    playlistHasNext = false;
    playlistLoaded = false;
    results.replaceChildren();
    playlists.replaceChildren();
    playlistsPage.textContent = '';
    resetTrack();
    connect.disabled = false;
    updateControls();
  }
  function randomString() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function challenge(verifier) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function tokenRequest(params) {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...params })
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error === 'invalid_grant'
        ? 'Spotify authorization expired. Disconnect and connect again.'
        : `Spotify authorization failed (${response.status}).`);
    }
    const data = await response.json();
    if (!data.access_token || !Number.isFinite(data.expires_in)) throw new Error('Spotify returned an invalid token response.');
    return data;
  }
  async function accountTokenRequest(action, body = {}) {
    const response = await fetch(`/api/spotify/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.nextstepSession.csrf },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || `Spotify storage failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  }
  function storeTokens(data, previousRefresh) {
    const refreshToken = data.refresh_token || previousRefresh;
    if (!persistent && !refreshToken) throw new Error('Spotify did not return a refresh token.');
    tokens = { access: data.access_token, refresh: refreshToken, expires: Date.now() + data.expires_in * 1000 };
  }
  async function accessToken() {
    if (!tokens) throw new Error('Connect Spotify first.');
    if (Date.now() < tokens.expires - 60000) return tokens.access;
    if (!refresh) {
      const current = generation;
      const previousRefresh = tokens.refresh;
      refresh = (persistent ? accountTokenRequest('refresh') :
        tokenRequest({ grant_type: 'refresh_token', refresh_token: previousRefresh }))
        .then(data => {
          if (current !== generation || !tokens) throw new Error('Spotify was disconnected.');
          storeTokens(data, previousRefresh);
          return tokens.access;
        })
        .catch(error => {
          if (persistent && error.status === 401 && current === generation) disconnectPlayer();
          throw error;
        })
        .finally(() => { if (current === generation) refresh = null; });
    }
    return refresh;
  }
  async function api(path, options = {}) {
    const token = await accessToken();
    const response = await fetch(`https://api.spotify.com/v1${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
    });
    if (!response.ok) {
      const error = new Error(response.status === 429
        ? 'Spotify is rate limiting requests. Retrying shortly.'
        : `Spotify request failed (${response.status}). Check your account and try again.`);
      error.status = response.status;
      error.retryAfter = Number(response.headers.get('Retry-After')) || 30;
      throw error;
    }
    return response.status === 204 || (options.method && options.method !== 'GET') ? null : response.json();
  }
  function formatTime(milliseconds) {
    const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  function updateProgress() {
    const duration = playback?.item?.duration_ms || 0;
    const elapsed = playback ? Math.min(duration, (playback.progress_ms || 0) +
      (playback.is_playing ? Date.now() - playbackReceived : 0)) : 0;
    seek.max = String(duration);
    if (!scrubbing) seek.value = String(elapsed);
    time.textContent = `${formatTime(scrubbing ? Number(seek.value) : elapsed)} / ${formatTime(duration)}`;
  }
  function renderPlayback() {
    if (!playback) {
      resetTrack();
      updateControls();
      return;
    }
    const item = playback.item;
    device.textContent = playback.device?.name ? `Playing on: ${playback.device.name}` : 'No active Spotify device';
    if (item) {
      title.textContent = item.name || 'Unknown title';
      artist.textContent = item.type === 'episode'
        ? (item.show?.name || 'Podcast')
        : (item.artists?.map(entry => entry.name).join(', ') || 'Unknown artist');
      const image = (item.type === 'episode' ? item.images : item.album?.images)?.[0]?.url;
      if (image?.startsWith('https://')) {
        art.src = image;
        art.alt = `Artwork for ${item.name}`;
        art.hidden = false;
      } else {
        art.hidden = true;
        art.removeAttribute('src');
      }
      if (['track', 'episode'].includes(item.type) && /^[A-Za-z0-9]+$/.test(item.id || '')) {
        link.href = `https://open.spotify.com/${item.type}/${item.id}`;
        link.hidden = false;
      } else {
        link.hidden = true;
        link.removeAttribute('href');
      }
    } else {
      title.textContent = 'Nothing playing';
      artist.textContent = 'Start playback in Spotify or choose a song.';
      art.hidden = true;
      art.removeAttribute('src');
      link.hidden = true;
      link.removeAttribute('href');
    }
    toggle.textContent = playback.is_playing ? '❚❚ Pause' : '▶ Play';
    if (typeof playback.device?.volume_percent === 'number' && document.activeElement !== volume) {
      volume.value = String(playback.device.volume_percent);
    }
    updateProgress();
    updateControls();
  }
  function scheduleSync(delay = 5000) {
    if (!tokens) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncPlayback, Math.max(delay, syncRetryAfter - Date.now()));
  }
  function requestSync() {
    if (syncInFlight) syncAgain = true;
    else scheduleSync(400);
  }
  async function syncPlayback() {
    if (!tokens || syncInFlight) return;
    const current = generation;
    syncInFlight = true;
    let delay = document.hidden ? 20000 : 5000;
    try {
      const state = await api('/me/player?additional_types=episode');
      if (current !== generation) return;
      syncRetryAfter = 0;
      if (!syncAgain) {
        playback = state;
        playbackReceived = Date.now();
        renderPlayback();
      }
    } catch (error) {
      if (current !== generation) return;
      errorMessage(error);
      delay = error.status === 429 ? Math.max(5, error.retryAfter) * 1000 : 30000;
      if (error.status === 429) syncRetryAfter = Date.now() + delay;
    } finally {
      if (current === generation) {
        syncInFlight = false;
        if (syncAgain) { syncAgain = false; delay = 400; }
        scheduleSync(delay);
      }
    }
  }
  async function playbackCommand(path, method, body, extra = {}) {
    if (!playback?.device?.id || playback.device.is_restricted) {
      throw new Error('No controllable Spotify device. Start Spotify or play on this desktop.');
    }
    const params = new URLSearchParams({ device_id: playback.device.id, ...extra });
    await api(`${path}?${params}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    requestSync();
  }
  async function playSelection(body) {
    const current = generation;
    const target = playback?.device;
    if (target && (!target.id || target.is_restricted)) {
      throw new Error('The active Spotify device cannot be controlled. Transfer playback first.');
    }
    const targetId = target?.id || deviceId;
    if (!targetId) throw new Error('No Spotify device available. Open Spotify or reconnect the desktop player.');
    if (targetId === deviceId && player) await player.activateElement();
    await api(`/me/player/play?${new URLSearchParams({ device_id: targetId })}`, {
      method: 'PUT', body: JSON.stringify(body)
    });
    if (current !== generation) return;
    requestSync();
    report(target?.name ? `Playing on ${target.name}.` : 'Playing through NeXT Jukebox.');
  }
  function addResult(container, name, subtitle, uri, type) {
    if (!new RegExp(`^spotify:${type}:[A-Za-z0-9]+$`).test(uri || '')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = subtitle ? `${name} — ${subtitle}` : name;
    button.addEventListener('click', () => playSelection(type === 'track' ? { uris: [uri] } : { context_uri: uri }).catch(errorMessage));
    const row = document.createElement('div');
    row.className = 'music-result';
    const spotifyLink = document.createElement('a');
    spotifyLink.href = `https://open.spotify.com/${type}/${uri.split(':')[2]}`;
    spotifyLink.target = '_blank';
    spotifyLink.rel = 'noopener noreferrer';
    spotifyLink.textContent = 'Spotify ↗';
    spotifyLink.setAttribute('aria-label', `Open ${name} in Spotify`);
    row.append(button, spotifyLink);
    container.append(row);
  }
  async function loadPlaylists(offset) {
    if (!tokens) { report('Connect Spotify to view playlists.'); return; }
    const current = ++playlistGeneration;
    const session = generation;
    playlistsRefresh.disabled = playlistsPrev.disabled = playlistsNext.disabled = true;
    report('Loading playlists…');
    try {
      const data = await api(`/me/playlists?${new URLSearchParams({ limit: '20', offset: String(offset) })}`);
      if (current !== playlistGeneration || session !== generation) return;
      if (!Array.isArray(data?.items)) throw new Error('Spotify returned an invalid playlist list.');
      playlists.replaceChildren();
      for (const item of data.items) {
        if (item) addResult(playlists, item.name, item.owner?.display_name || '', item.uri, 'playlist');
      }
      playlistOffset = offset;
      playlistHasNext = Boolean(data.next);
      playlistLoaded = true;
      playlistsPage.textContent = `Page ${Math.floor(offset / 20) + 1}`;
      report(playlists.childElementCount ? 'Select a playlist to play.' : 'No playlists found.');
    } catch (error) {
      if (current === playlistGeneration && session === generation) errorMessage(error);
    } finally {
      if (current === playlistGeneration && session === generation) updateControls();
    }
  }
  function loadSdk() {
    if (window.Spotify?.Player) return Promise.resolve();
    if (!sdkPromise) {
      sdkPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const timeout = setTimeout(() => reject(new Error('Spotify player took too long to load.')), 15000);
        window.onSpotifyWebPlaybackSDKReady = () => { clearTimeout(timeout); resolve(); };
        script.onerror = () => { clearTimeout(timeout); reject(new Error('Could not load the Spotify player.')); };
        script.src = 'https://sdk.scdn.co/spotify-player.js';
        document.head.append(script);
      }).catch(error => { sdkPromise = null; throw error; });
    }
    return sdkPromise;
  }
  async function startPlayer() {
    const current = generation;
    await loadSdk();
    if (current !== generation || !tokens) return;
    const instance = new Spotify.Player({
      name: 'NeXT Jukebox',
      volume: Number(volume.value) / 100,
      getOAuthToken: callback => accessToken().then(callback).catch(errorMessage)
    });
    player = instance;
    instance.addListener('ready', ({ device_id }) => {
      if (current !== generation) return;
      deviceId = device_id;
      updateControls();
      report('Connected. Search, open playlists, or play on this desktop.');
      requestSync();
    });
    instance.addListener('not_ready', () => {
      if (current !== generation) return;
      deviceId = null;
      updateControls();
      report('Desktop player is offline. Other Spotify devices can still be controlled.');
    });
    for (const event of ['initialization_error', 'authentication_error', 'account_error', 'playback_error']) {
      instance.addListener(event, ({ message }) => { if (current === generation) report(`Spotify: ${message}`); });
    }
    instance.addListener('player_state_changed', () => {
      if (current === generation && playback?.device?.id === deviceId) requestSync();
    });
    if (!await instance.connect() && current === generation) throw new Error('Spotify player could not connect.');
  }
  connect.addEventListener('click', async () => {
    if (!/^[a-f0-9]{32}$/i.test(clientId || '')) {
      report('Spotify client ID is not configured.');
      return;
    }
    if (!window.isSecureContext || !crypto.subtle) {
      report('Spotify sign-in requires a secure HTTPS connection.');
      return;
    }
    const popup = window.open('about:blank', 'nextstep-spotify-login', 'popup,width=520,height=720');
    if (!popup) { report('Allow pop-ups to connect Spotify.'); return; }
    connect.disabled = true;
    const verifier = randomString();
    const state = randomString();
    const current = generation;
    authorization = { popup, verifier, state, timer: null };
    try {
      const codeChallenge = await challenge(verifier);
      if (current !== generation || !authorization) return;
      const params = new URLSearchParams({
        client_id: clientId, response_type: 'code', redirect_uri: redirectUri, state,
        code_challenge_method: 'S256', code_challenge: codeChallenge,
        scope: 'streaming user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative'
      });
      popup.location.assign(`https://accounts.spotify.com/authorize?${params}`);
      report('Complete sign-in in the Spotify window.');
      authorization.timer = setInterval(() => {
        if (popup.closed && authorization?.popup === popup) {
          clearInterval(authorization.timer);
          authorization = null;
          connect.disabled = false;
          report('Spotify sign-in was closed. Try again.');
        }
      }, 1000);
    } catch (error) {
      popup.close();
      authorization = null;
      connect.disabled = false;
      errorMessage(error);
    }
  });
  window.addEventListener('message', async event => {
    if (!authorization || event.origin !== location.origin || event.source !== authorization.popup ||
        event.data?.type !== 'nextstep-spotify-callback' || event.data.state !== authorization.state) return;
    const attempt = authorization;
    clearInterval(attempt.timer);
    authorization = null;
    if (event.data.error || !event.data.code) {
      connect.disabled = false;
      report('Spotify sign-in was denied or failed.');
      return;
    }
    const current = generation;
    try {
      report('Connecting to Spotify…');
      const data = await tokenRequest({
        grant_type: 'authorization_code', code: event.data.code,
        redirect_uri: redirectUri, code_verifier: attempt.verifier
      });
      if (current !== generation) return;
      if (persistent) {
        if (!data.refresh_token) throw new Error('Spotify did not return a refresh token.');
        await accountTokenRequest('connect', { refresh_token: data.refresh_token });
        if (current !== generation) return;
        delete data.refresh_token;
      }
      storeTokens(data);
      connect.disabled = false;
      updateControls();
      scheduleSync(0);
      if (!playlistsPanel.hidden) loadPlaylists(0);
      try {
        await startPlayer();
      } catch (error) {
        if (current === generation) {
          errorMessage(error);
          report(`${error.message} Other Spotify devices can still be controlled.`);
        }
      }
    } catch (error) {
      if (current !== generation) return;
      disconnectPlayer();
      errorMessage(error);
    }
  });
  disconnect.addEventListener('click', async () => {
    disconnect.disabled = true;
    try {
      if (persistent) await accountTokenRequest('disconnect');
      disconnectPlayer();
      report('Disconnected. You can also revoke access in your Spotify account settings.');
    } catch (error) {
      errorMessage(error);
    } finally {
      disconnect.disabled = false;
    }
  });
  search.addEventListener('submit', async event => {
    event.preventDefault();
    const text = query.value.trim();
    if (!text) { report('Enter a song or artist to search.'); return; }
    const current = ++searchGeneration;
    try {
      report('Searching Spotify…');
      const data = await api(`/search?${new URLSearchParams({ q: text, type: 'track', limit: '10' })}`);
      if (current !== searchGeneration) return;
      results.replaceChildren();
      for (const track of data.tracks.items) {
        if (track) addResult(results, track.name, track.artists?.map(item => item.name).join(', ') || '', track.uri, 'track');
      }
      report(results.childElementCount ? 'Select a result to play.' : 'No tracks found.');
    } catch (error) { if (current === searchGeneration) errorMessage(error); }
  });
  previous.addEventListener('click', () => playbackCommand('/me/player/previous', 'POST').catch(errorMessage));
  toggle.addEventListener('click', () => playbackCommand(`/me/player/${playback?.is_playing ? 'pause' : 'play'}`, 'PUT').catch(errorMessage));
  next.addEventListener('click', () => playbackCommand('/me/player/next', 'POST').catch(errorMessage));
  volume.addEventListener('change', () => playbackCommand('/me/player/volume', 'PUT', null, { volume_percent: volume.value }).catch(errorMessage));
  seek.addEventListener('input', () => { scrubbing = true; updateProgress(); });
  seek.addEventListener('change', () => {
    const position = seek.value;
    scrubbing = false;
    playbackCommand('/me/player/seek', 'PUT', null, { position_ms: position }).catch(errorMessage);
  });
  transfer.addEventListener('click', async () => {
    if (!player || !deviceId) return;
    try {
      await player.activateElement();
      await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [deviceId], play: false }) });
      requestSync();
      report('Transferring playback to NeXT Jukebox.');
    } catch (error) { errorMessage(error); }
  });
  function selectTab(selected) {
    const showPlaylists = selected === playlistsTab;
    playlistsPanel.hidden = !showPlaylists;
    searchPanel.hidden = showPlaylists;
    playlistsTab.setAttribute('aria-selected', String(showPlaylists));
    searchTab.setAttribute('aria-selected', String(!showPlaylists));
    playlistsTab.tabIndex = showPlaylists ? 0 : -1;
    searchTab.tabIndex = showPlaylists ? -1 : 0;
    if (showPlaylists && !playlistLoaded) loadPlaylists(0);
  }
  searchTab.addEventListener('click', () => selectTab(searchTab));
  playlistsTab.addEventListener('click', () => selectTab(playlistsTab));
  [searchTab, playlistsTab].forEach(tab => tab.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const other = tab === searchTab ? playlistsTab : searchTab;
    selectTab(other);
    other.focus();
  }));
  playlistsPrev.addEventListener('click', () => loadPlaylists(Math.max(0, playlistOffset - 20)));
  playlistsNext.addEventListener('click', () => loadPlaylists(playlistOffset + 20));
  playlistsRefresh.addEventListener('click', () => loadPlaylists(0));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && tokens) requestSync(); });
  setInterval(updateProgress, 1000);
  updateControls();
  if (persistent) {
    connect.disabled = true;
    accountTokenRequest('refresh').then(async data => {
      storeTokens(data);
      connect.disabled = false;
      updateControls();
      scheduleSync(0);
      try { await startPlayer(); }
      catch (error) { errorMessage(error); }
    }).catch(error => {
      connect.disabled = false;
      if (error.status !== 404) errorMessage(error);
    });
  }
})();
