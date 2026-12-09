'use strict';

const params = new URLSearchParams(location.search);
const result = {
  type: 'nextstep-spotify-callback',
  code: params.get('code'),
  state: params.get('state'),
  error: params.get('error')
};
history.replaceState(null, '', location.pathname);
if (window.opener && result.state && (result.code || result.error)) {
  window.opener.postMessage(result, location.origin);
  window.close();
} else {
  document.getElementById('status').textContent = 'Return to the Music Player and try connecting again.';
}
