'use strict';

(() => {
  const form = document.getElementById('browser-form');
  const address = document.getElementById('browser-address');
  const frame = document.getElementById('browser-frame');
  const status = document.getElementById('browser-status');
  const back = document.getElementById('browser-back');
  const forward = document.getElementById('browser-forward');
  const external = document.getElementById('browser-external');
  const bookmarks = [...document.querySelectorAll('[data-site]')];
  const history = [];
  let index = -1;

  function sendPortfolioTheme() {
    const url = history[index];
    if (!url || new URL(url, window.location.href).origin !== 'https://portfolio.krumpy.xyz') return;
    frame.contentWindow.postMessage({
      type: 'krumpy-workspace-theme',
      theme: desktop.dataset.windowTheme || 'lavender'
    }, '*');
  }

  window.addEventListener('message', event => {
    if (event.source === frame.contentWindow && event.data?.type === 'krumpy-portfolio-theme-ready') {
      sendPortfolioTheme();
    }
  });
  desktop.addEventListener('workspace-theme-change', sendPortfolioTheme);
  frame.addEventListener('load', sendPortfolioTheme);

  function show(url, addHistory) {
    if (addHistory) {
      history.splice(index + 1);
      history.push(url);
      index = history.length - 1;
    }
    frame.src = url;
    address.value = url;
    back.disabled = index <= 0;
    forward.disabled = index >= history.length - 1;
    status.textContent = 'Some sites block embedding; use Open in new tab if a page does not load.';
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const raw = address.value.trim();
    if (!raw) {
      status.textContent = 'Enter a website address.';
      return;
    }
    try {
      const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        status.textContent = 'Only HTTP and HTTPS addresses without credentials are supported.';
        return;
      }
      show(url.href, true);
    } catch {
      status.textContent = 'Invalid website address.';
    }
  });
  back.addEventListener('click', () => { if (index > 0) show(history[--index], false); });
  forward.addEventListener('click', () => { if (index < history.length - 1) show(history[++index], false); });
  bookmarks.forEach(button => button.addEventListener('click', () => show(button.dataset.site, true)));
  external.addEventListener('click', () => {
    const url = history[index];
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');
    status.textContent = 'Opening a new tab; check pop-up settings if it does not appear.';
  });
  show(window.location.hostname === 'krumpy.xyz' ? 'https://portfolio.krumpy.xyz/' : 'retro/index.html', true);
})();
