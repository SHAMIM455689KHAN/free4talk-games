/**
 * Official Free4Talk External App postMessage & Profile Iframe bridge.
 * Falls back cleanly to a local preview mode if opened outside an iframe.
 */
window.Free4TalkBridge = function Free4TalkBridge() {
  const isIframe = window.parent && window.parent !== window;
  const isDEV = window.location.href.indexOf('http://localhost:3456/') === 0;
  const PARENT_ORIGIN = isDEV ? 'http://localhost:6969' : 'https://www.free4talk.com';

  const COMMAND = {
    ME: 'ME',
    PARTICIPANT_LIST: 'PARTICIPANT_LIST',
    DISPLAY_MODE: 'DISPLAY_MODE',
    READY: 'READY',
    MESSAGE: 'MESSAGE',
  };

  let myId = '';

  const postMessage = (data = {}) => {
    if (!isIframe) return;
    window.parent.postMessage(data, PARENT_ORIGIN);
  };

  const sendReady = () => {
    if (!isIframe) {
      // Standalone browser preview fallback
      setTimeout(() => {
        const demoMe = { id: 'local-host', role: 'OWNER' };
        myId = demoMe.id;
        window.dispatchEvent(new CustomEvent('free4talk:me', { detail: { data: demoMe } }));
        window.dispatchEvent(
          new CustomEvent('free4talk:participant-list', {
            detail: {
              data: [
                { id: 'local-host', role: 'OWNER' },
                { id: 'demo-guest-1', role: 'GUEST' },
                { id: 'demo-guest-2', role: 'GUEST' },
              ],
            },
          })
        );
        window.dispatchEvent(new CustomEvent('free4talk:display-mode', { detail: { data: 'NORMAL' } }));
        window.dispatchEvent(new CustomEvent('free4talk:ready', { detail: { data: null } }));
      }, 80);
      return;
    }
    postMessage({ cmd: COMMAND.READY });
  };

  const sendMessage = (to, data, protocol = 'TCP') => {
    const list = (Array.isArray(to) ? to : String(to).split('|'))
      .map(id => id.trim())
      .filter(id => id && id !== myId);

    if (list.length === 0) return;

    postMessage({
      cmd: COMMAND.MESSAGE,
      protocol,
      to: list.join('|'),
      data,
    });
  };

  const sendTcp = (to, data) => sendMessage(to, data, 'TCP');
  const sendUdp = (to, data) => sendMessage(to, data, 'UDP');

  const handleMessage = event => {
    if (!isIframe) return;
    if (event.source !== window.parent) return;
    if (event.origin !== PARENT_ORIGIN) return;

    const message = event.data;
    if (!message || typeof message !== 'object') return;

    const { from, data } = message;

    switch (message.cmd) {
      case COMMAND.ME:
        if (data && data.id) myId = data.id;
        window.dispatchEvent(new CustomEvent('free4talk:me', { detail: { from, data } }));
        break;
      case COMMAND.PARTICIPANT_LIST:
        window.dispatchEvent(new CustomEvent('free4talk:participant-list', { detail: { from, data } }));
        break;
      case COMMAND.DISPLAY_MODE:
        window.dispatchEvent(new CustomEvent('free4talk:display-mode', { detail: { from, data } }));
        break;
      case COMMAND.READY:
        window.dispatchEvent(new CustomEvent('free4talk:ready', { detail: { from, data } }));
        break;
      case COMMAND.MESSAGE:
        window.dispatchEvent(new CustomEvent('free4talk:message', { detail: { from, data } }));
        break;
      default:
        break;
    }
  };

  /**
   * Creates a Free4Talk profile iframe for 'name' or 'avatar'.
   */
  const createClientIframe = (type, id, styleOpts = {}) => {
    if (!isIframe) {
      const span = document.createElement('span');
      if (type === 'avatar') {
        span.className = 'preview-avatar';
        span.textContent = id === 'local-host' ? '😎' : id.endsWith('1') ? '🦊' : '🐼';
      } else {
        span.className = 'preview-name';
        span.textContent = id === 'local-host' ? 'You (Host)' : id.replace('demo-', 'Player ');
      }
      return span;
    }

    const params = new URLSearchParams({ type, id, ...styleOpts });
    const iframe = document.createElement('iframe');
    iframe.src = `${PARENT_ORIGIN}/external-app-client.html?${params.toString()}`;
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.style.border = 'none';
    iframe.style.background = 'transparent';
    if (styleOpts.width) iframe.style.width = styleOpts.width;
    if (styleOpts.height) iframe.style.height = styleOpts.height;
    return iframe;
  };

  window.addEventListener('message', handleMessage);

  return {
    isIframe,
    sendReady,
    sendTcp,
    sendUdp,
    createClientIframe,
  };
};
