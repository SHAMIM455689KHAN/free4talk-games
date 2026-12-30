/**
 * Official Free4Talk External App postMessage & Profile Iframe bridge.
 * Supports both https://www.free4talk.com and https://free4talk.com,
 * retries READY once if unanswered, tracks safe in-memory diagnostics,
 * and falls back to standalone preview outside an iframe.
 */
window.Free4TalkBridge = function Free4TalkBridge() {
  const isIframe = window.parent && window.parent !== window;
  const isDEV = window.location.href.indexOf('http://localhost:3456/') === 0;

  const ALLOWED_ORIGINS = isDEV
    ? ['http://localhost:6969']
    : ['https://www.free4talk.com', 'https://free4talk.com'];

  let parentOrigin = ALLOWED_ORIGINS[0];
  try {
    if (document.referrer) {
      const refOrigin = new URL(document.referrer).origin;
      if (ALLOWED_ORIGINS.includes(refOrigin)) {
        parentOrigin = refOrigin;
      }
    }
  } catch {}

  const COMMAND = {
    ME: 'ME',
    PARTICIPANT_LIST: 'PARTICIPANT_LIST',
    DISPLAY_MODE: 'DISPLAY_MODE',
    READY: 'READY',
    MESSAGE: 'MESSAGE',
  };

  const normId = id => {
    if (id && typeof id === 'object') {
      return String(id.id === undefined || id.id === null ? '' : id.id).trim();
    }
    return String(id === undefined || id === null ? '' : id).trim();
  };

  let myId = '';
  let receivedAny = false;
  let sentMsgs = 0;
  let recvMsgs = 0;
  let lastCmd = '';
  let lastEventOrigin = '';

  const postMessage = (data = {}, targetOrigin = parentOrigin) => {
    if (!isIframe) return;
    try {
      window.parent.postMessage(data, targetOrigin);
    } catch {}
  };

  const sendReady = () => {
    if (!isIframe) {
      setTimeout(() => {
        const demoMe = { id: 'local-host', role: 'OWNER' };
        myId = demoMe.id;
        receivedAny = true;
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
        window.dispatchEvent(
          new CustomEvent('free4talk:display-mode', { detail: { data: 'NORMAL' } })
        );
        window.dispatchEvent(new CustomEvent('free4talk:ready', { detail: { data: null } }));
      }, 60);
      return;
    }

    postMessage({ cmd: COMMAND.READY }, parentOrigin);
    if (!document.referrer) {
      ALLOWED_ORIGINS.forEach(orig => {
        if (orig !== parentOrigin) postMessage({ cmd: COMMAND.READY }, orig);
      });
    }

    setTimeout(() => {
      if (!receivedAny) {
        ALLOWED_ORIGINS.forEach(orig => postMessage({ cmd: COMMAND.READY }, orig));
      }
    }, 1500);
  };

  const sendMessage = (to, data, protocol = 'TCP') => {
    const meNorm = normId(myId);
    const list = [...new Set((Array.isArray(to) ? to : String(to).split('|')).map(normId))]
      .filter(id => id && id !== meNorm);

    if (list.length === 0) return;

    sentMsgs += 1;
    postMessage(
      {
        cmd: COMMAND.MESSAGE,
        protocol,
        to: list.join('|'),
        data,
      },
      parentOrigin
    );
  };

  const sendTcp = (to, data) => sendMessage(to, data, 'TCP');
  const sendUdp = (to, data) => sendMessage(to, data, 'UDP');

  const handleMessage = event => {
    if (!isIframe) return;
    if (event.source !== window.parent) return;
    if (!ALLOWED_ORIGINS.includes(event.origin)) return;

    parentOrigin = event.origin;
    lastEventOrigin = event.origin;
    receivedAny = true;

    const message = event.data;
    if (!message || typeof message !== 'object') return;

    const { from, data } = message;
    lastCmd = String(message.cmd || '');

    switch (message.cmd) {
      case COMMAND.ME:
        if (data && data.id !== undefined && data.id !== null) myId = normId(data.id);
        window.dispatchEvent(new CustomEvent('free4talk:me', { detail: { from: normId(from), data } }));
        break;
      case COMMAND.PARTICIPANT_LIST:
        window.dispatchEvent(
          new CustomEvent('free4talk:participant-list', { detail: { from: normId(from), data } })
        );
        break;
      case COMMAND.DISPLAY_MODE:
        window.dispatchEvent(
          new CustomEvent('free4talk:display-mode', { detail: { from: normId(from), data } })
        );
        break;
      case COMMAND.READY:
        window.dispatchEvent(new CustomEvent('free4talk:ready', { detail: { from: normId(from), data } }));
        break;
      case COMMAND.MESSAGE:
        recvMsgs += 1;
        window.dispatchEvent(
          new CustomEvent('free4talk:message', { detail: { from: normId(from), data } })
        );
        break;
      default:
        break;
    }
  };

  const createClientIframe = (type, id, styleOpts = {}) => {
    const safeId = normId(id);
    if (!isIframe) {
      const span = document.createElement('span');
      if (type === 'avatar') {
        span.className = 'preview-avatar';
        span.textContent = safeId === 'local-host' ? '😎' : safeId.endsWith('1') ? '🦊' : '🐼';
      } else {
        span.className = 'preview-name';
        span.textContent = safeId === 'local-host' ? 'You (Host)' : safeId.replace('demo-', 'Player ');
      }
      return span;
    }

    const params = new URLSearchParams({ type, id: safeId, ...styleOpts });
    const iframe = document.createElement('iframe');
    iframe.src = `${parentOrigin}/external-app-client.html?${params.toString()}`;
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.style.border = 'none';
    iframe.style.background = 'transparent';
    if (styleOpts.width) iframe.style.width = styleOpts.width;
    if (styleOpts.height) iframe.style.height = styleOpts.height;
    return iframe;
  };

  const getDebugInfo = () => ({
    isIframe,
    parentOrigin,
    lastEventOrigin,
    myId,
    lastCmd,
    sentMsgs,
    recvMsgs,
  });

  window.addEventListener('message', handleMessage);

  return {
    isIframe,
    sendReady,
    sendTcp,
    sendUdp,
    createClientIframe,
    getDebugInfo,
  };
};
