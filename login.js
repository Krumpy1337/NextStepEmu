'use strict';

(() => {
  const form = document.getElementById('login-form');
  const guest = document.getElementById('guest-login');
  const status = document.getElementById('login-status');
  document.getElementById('discord-login').addEventListener('click', () => {
    window.location.assign('/auth/discord/start');
  });
  if (new URLSearchParams(location.search).has('discord')) {
    status.textContent = 'Discord sign-in failed or was cancelled. Please try again.';
  }
  async function signIn(body) {
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = 'Signing in…';
    try {
      const response = await fetch('/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      const result = await response.json();
      if (!response.ok) {
        status.textContent = result.error || 'Sign-in failed.';
        return;
      }
      window.location.assign('/');
    } catch (error) {
      console.error('Sign-in request failed:', error);
      status.textContent = 'Unable to reach the login service.';
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    signIn({ username: form.elements.username.value, password: form.elements.password.value });
  });
  guest.addEventListener('click', () => signIn({ guest: true }));
  if (window.location.hostname === 'krumpy.xyz' && new URLSearchParams(window.location.search).get('manual') !== '1') {
    signIn({ guest: true });
  }
})();
