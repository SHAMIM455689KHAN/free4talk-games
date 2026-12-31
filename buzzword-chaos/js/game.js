/**
 * BuzzWord Cipher v3.6 — Ultra-Fast 60fps Engine (Zero Iframe Lag!)
 *
 * Root-cause fix from v3.5:
 * - v3.5 spawned 2 cross-origin Free4Talk iframes per guess row + 1 per solved tile + 1 per turn chip
 *   + 16 on summary (~70–100 live iframes!), stalling phones & PCs and bunching guesses together.
 * - v3.6 keeps live iframes strictly minimal (~2×N in the active screen ONLY, clearing hidden screens!):
 *   * ZERO iframes created on typing, wrong guesses, pending bubbles, board tiles, turn strip, or summary grid!
 *   * Every player gets a consistent colored badge (#1, #2, #3…) matching their real Free4Talk photo & name
 *     in the Sidebar right beside the board — instant 0.05ms rendering!
 *   * ONE single reusable real-name iframe in the "Last Hit" strip updates only when a NEW player solves a word.
 *   * Removed heavy backdrop-filter blur during play for smooth 60fps on Android/Free4Talk APK.
 * - Keeps ALL v3.5 features: tiny 76B UDP ticks, delta GUESS/BUZZ events, fair random starting order,
 *   unbreakable remainingThisRound queue, Team mode + Auto-split, 4,618 unique words, zero-scroll fit!
 */
(function () {
  const APP_VERSION = 'v3.6';
  const BOARD_SIZE = 16;
  const COUNTDOWN_SECONDS = 3;
  const FINAL_VICTORY_WAIT = 5;
  const RING_CIRC = 2 * Math.PI * 17; // 106.8
  const REACTIONS = ['😂', '🔥', '💀', '👏', '😱', '🏆'];
  const PLAYER_COLORS = [
    '#1cb8ff', // #1 Cyan
    '#fbbf24', // #2 Amber
    '#10b981', // #3 Emerald
    '#f472b6', // #4 Pink
    '#a78bfa', // #5 Violet
    '#fb7185', // #6 Rose
    '#2dd4bf', // #7 Teal
    '#fb923c', // #8 Orange
  ];

  const bridge = window.Free4TalkBridge();
  const sound = new window.SoundFX();
  const deck = new window.WordDeck();

  const normId = id => {
    if (id && typeof id === 'object') {
      return String(id.id === undefined || id.id === null ? '' : id.id).trim();
    }
    return String(id === undefined || id === null ? '' : id).trim();
  };
  const normRole = role => (String(role || '').trim().toUpperCase() === 'OWNER' ? 'OWNER' : 'GUEST');

  function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  function checkGuessMatch(rawGuess, targetWord, allowTypos) {
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const g = norm(rawGuess);
    const t = norm(targetWord);
    if (!g || !t) return { matched: false, corrected: false };
    if (g === t) return { matched: true, corrected: false };
    if (!allowTypos) return { matched: false, corrected: false };
    const maxDist = t.length <= 3 ? 0 : t.length <= 6 ? 1 : t.length <= 10 ? 2 : 3;
    if (maxDist > 0 && levenshtein(g, t) <= maxDist) {
      return { matched: true, corrected: true };
    }
    return { matched: false, corrected: false };
  }

  function shuffleArr(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  }

  const $ = sel => document.querySelector(sel);
  let lastScreenName = '';
  const clearContainer = sel => {
    const el = $(sel);
    if (!el) return;
    el.innerHTML = '';
    if (el.dataset) {
      el.dataset.hash = '';
      el.dataset.profileSig = '';
    }
  };

  /**
   * Unmounts iframes on INACTIVE screens so the browser only ever holds ~2×N live
   * profile iframes at a time (huge FPS & typing responsiveness win on phones & PCs!).
   */
  const showScreen = name => {
    if (lastScreenName !== name) {
      if (lastScreenName === 'lobby') {
        clearContainer('#lobby-players');
        clearContainer('#team-1-list');
        clearContainer('#team-2-list');
      } else if (lastScreenName === 'countdown') {
        clearContainer('#countdown-speaker-chip');
      } else if (lastScreenName === 'game') {
        clearContainer('#side-scores');
        clearContainer('#last-hit-name');
        lastHitNameId = '';
      } else if (lastScreenName === 'turn-end') {
        clearContainer('#sum-leaderboard');
        clearContainer('#next-turn-avatar');
      } else if (lastScreenName === 'victory') {
        clearContainer('#victory-podium');
      }
      lastScreenName = name;
    }

    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    const target = $(`#screen-${name}`);
    if (target) target.classList.add('active');
    const shell = $('#app');
    if (shell) {
      shell.classList.toggle('compact-play', name === 'game' || name === 'turn-end' || name === 'countdown');
    }
  };

  let me = { id: '', role: 'GUEST' };
  let rawParticipants = [];
  let knownOwnerId = '';
  let loopHandle = null;
  let lastVictorySeq = -1;
  let focusedIdx = -1;
  let showAllGuesses = false;
  let guessSeq = 0;
  let localPendingSeq = 0;
  let pendingLocalGuesses = []; // pure-text 0ms optimistic rows
  let menuOpen = false;
  let lastHitNameId = '';

  let renderedBoardKey = '';
  let renderedBoardElems = [];
  let renderedFeedElMap = new Map();

  let state = {
    phase: 'lobby',
    turnSeq: 0,
    victorySeq: 0,
    matchSeq: 0,
    settings: {
      totalRounds: 3,
      turnTime: 90,
      mode: 'party',
      diff: 'normal',
      typos: 'allowed',
      descPts: 'half',
    },
    teams: {},
    scores: {},
    roundDeltas: {},
    playerOrder: [],
    remainingThisRound: [],
    onlineSnapshot: [],
    round: 1,
    turnInRound: 0,
    speakerId: '',
    nextSpeakerId: '',
    nextRound: 1,
    nextRemaining: [],
    isFinalTurnDone: false,
    countdown: COUNTDOWN_SECONDS,
    finalTimer: FINAL_VICTORY_WAIT,
    timeLeft: 90,
    board: [],
    guessFeed: [],
    lastHit: null, // { whoId, word, pts, descBonus }
    buzzedCount: 0,
    customCount: 0,
    streak: 0,
  };

  const isOwner = () => normRole(me.role) === 'OWNER';
  const myId = () => normId(me.id);

  function getPlayerSlot(id) {
    const safe = normId(id);
    const list = state.playerOrder && state.playerOrder.length > 0 ? state.playerOrder : allKnownIds();
    const idx = list.indexOf(safe);
    const num = idx >= 0 ? idx + 1 : 0;
    const color =
      state.settings.mode === 'team'
        ? state.teams[safe] === 't2'
          ? '#fb7185'
          : '#1cb8ff'
        : PLAYER_COLORS[(idx >= 0 ? idx : 0) % PLAYER_COLORS.length];
    return { num, color, label: num > 0 ? `#${num}` : '?' };
  }

  function makeBadgeEl(id, textOverride = '') {
    const safe = normId(id);
    const slot = getPlayerSlot(safe);
    const b = document.createElement('span');
    b.className = 'p-badge';
    b.style.background = `${slot.color}26`;
    b.style.borderColor = `${slot.color}88`;
    b.style.color = slot.color;
    b.textContent = textOverride || (safe && safe === myId() ? 'YOU' : slot.label);
    return b;
  }

  function getEffectiveParticipants() {
    const seen = new Set();
    const out = [];
    rawParticipants.forEach(p => {
      const id = normId(p && p.id);
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({ id, role: normRole(p && p.role) });
    });
    const mId = myId();
    if (mId && !seen.has(mId)) {
      out.unshift({ id: mId, role: normRole(me.role) });
    }
    return out;
  }

  const localOnlineList = () => getEffectiveParticipants().map(p => p.id).filter(Boolean);
  const onlineList = () => {
    if (isOwner() || !Array.isArray(state.onlineSnapshot) || state.onlineSnapshot.length === 0) {
      return localOnlineList();
    }
    return state.onlineSnapshot.map(normId).filter(Boolean);
  };
  const onlineSet = () => new Set(onlineList());
  const otherIds = () => localOnlineList().filter(id => id !== myId());
  const ownerIds = () => {
    const owners = getEffectiveParticipants().filter(p => p.role === 'OWNER').map(p => p.id);
    if (owners.length > 0) return owners;
    if (knownOwnerId && knownOwnerId !== myId()) return [knownOwnerId];
    return otherIds();
  };

  function broadcastState() {
    if (!isOwner()) return;
    state.onlineSnapshot = localOnlineList();
    bridge.sendTcp(otherIds(), { type: 'STATE_SYNC', state });
  }

  function broadcastTick() {
    if (!isOwner()) return;
    bridge.sendUdp(otherIds(), {
      type: 'TICK',
      phase: state.phase,
      timeLeft: state.timeLeft,
      countdown: state.countdown,
      finalTimer: state.finalTimer,
    });
  }

  function broadcastEvent(payload, useUdp = false) {
    if (useUdp) bridge.sendUdp(otherIds(), payload);
    else bridge.sendTcp(otherIds(), payload);
  }

  function dedupeParticipants(list) {
    const seen = new Set();
    const out = [];
    (Array.isArray(list) ? list : []).forEach(p => {
      const id = normId(p && p.id);
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({ id, role: normRole(p && p.role) });
    });
    return out;
  }

  function autoBalanceTeams() {
    const shuffled = shuffleArr(localOnlineList());
    shuffled.forEach((id, idx) => {
      state.teams[id] = idx % 2 === 0 ? 't1' : 't2';
    });
  }

  function buildFairOrder(ids, mode) {
    const unique = [...new Set((ids || []).map(normId).filter(Boolean))];
    if (mode !== 'team') return shuffleArr(unique);
    const t1 = shuffleArr(unique.filter(id => (state.teams[id] || 't1') === 't1'));
    const t2 = shuffleArr(unique.filter(id => state.teams[id] === 't2'));
    const flip = Math.random() < 0.5;
    const first = flip ? t2 : t1;
    const second = flip ? t1 : t2;
    const out = [];
    const maxLen = Math.max(first.length, second.length);
    for (let i = 0; i < maxLen; i++) {
      if (first[i]) out.push(first[i]);
      if (second[i]) out.push(second[i]);
    }
    return out;
  }

  function computeNextSlot(currentRound, remainingQueue) {
    const online = new Set(localOnlineList());
    let round = currentRound;
    let queue = (Array.isArray(remainingQueue) ? remainingQueue : []).filter(
      id => online.size === 0 || online.has(normId(id))
    );

    while (queue.length === 0) {
      if (round >= state.settings.totalRounds) {
        return { isDone: true, nextRound: round, nextSpeakerId: '', nextRemaining: [] };
      }
      round += 1;
      const base = (state.playerOrder || []).filter(id => online.size === 0 || online.has(normId(id)));
      const extras = localOnlineList().filter(id => !base.includes(id));
      queue = [...base, ...extras];
      if (queue.length === 0) {
        return { isDone: true, nextRound: round, nextSpeakerId: '', nextRemaining: [] };
      }
    }

    const [nextSpeakerId, ...nextRemaining] = queue;
    return {
      isDone: false,
      nextRound: round,
      nextSpeakerId: normId(nextSpeakerId),
      nextRemaining,
    };
  }

  function syncRoster() {
    const list = getEffectiveParticipants();
    const online = new Set(list.map(p => p.id));

    list.forEach((p, idx) => {
      if (p.role === 'OWNER') knownOwnerId = p.id;
      if (!state.teams[p.id]) {
        const t1Count = Object.entries(state.teams).filter(([k, v]) => v === 't1' && online.has(k)).length;
        const t2Count = Object.entries(state.teams).filter(([k, v]) => v === 't2' && online.has(k)).length;
        state.teams[p.id] = t1Count <= t2Count ? 't1' : 't2';
        if (list.length === 2 && idx === 1 && state.teams[list[0].id] === 't1') {
          state.teams[p.id] = 't2';
        }
      }
      if (state.settings.mode === 'party' && state.scores[p.id] === undefined) {
        state.scores[p.id] = 0;
      }
      if (state.phase !== 'lobby' && !state.playerOrder.includes(p.id)) {
        state.playerOrder.push(p.id);
        if (state.phase === 'turn_end' || state.phase === 'pre_turn') {
          if (!state.nextRemaining.includes(p.id) && p.id !== state.nextSpeakerId) {
            state.nextRemaining.push(p.id);
          }
        } else if (!state.remainingThisRound.includes(p.id) && p.id !== state.speakerId) {
          state.remainingThisRound.push(p.id);
        }
      }
    });

    if (isOwner()) {
      state.onlineSnapshot = localOnlineList();
      if ((state.phase === 'turn_end' || state.phase === 'pre_turn') && !state.isFinalTurnDone) {
        const nxt = normId(state.nextSpeakerId);
        if (nxt && online.size > 0 && !online.has(nxt)) {
          const slot = computeNextSlot(state.nextRound, state.nextRemaining);
          if (slot.isDone) {
            state.isFinalTurnDone = true;
            state.nextSpeakerId = '';
            state.nextRemaining = [];
            state.finalTimer = FINAL_VICTORY_WAIT;
            beginLoop();
          } else {
            state.nextRound = slot.nextRound;
            state.nextSpeakerId = slot.nextSpeakerId;
            state.nextRemaining = slot.nextRemaining;
            spawnFloatChip('⏭ Auto-skipped offline player', false);
            broadcastEvent({ type: 'TOAST', msg: '⏭ Auto-skipped offline player' });
          }
        }
      }
    }
  }

  function makeNameIframe(id, opts = {}) {
    return bridge.createClientIframe('name', normId(id), {
      fontSize: opts.fontSize || '12px',
      fontWeight: opts.fontWeight || '700',
      color: opts.color || '#f8fafc',
      width: opts.width || '96px',
      height: opts.height || '16px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    });
  }

  function renderProfileChip(container, id, size = 26, nameWidth = '110px') {
    const safeId = normId(id);
    if (!container || !safeId) return;
    const sig = `${safeId}:${size}:${nameWidth}`;
    if (container.dataset.profileSig === sig && container.childNodes.length > 0) return;
    container.dataset.profileSig = sig;
    container.innerHTML = '';

    const av = document.createElement('div');
    av.className = 'avatar-wrap';
    av.style.width = `${size}px`;
    av.style.height = `${size}px`;
    av.appendChild(
      bridge.createClientIframe('avatar', safeId, { width: `${size}px`, height: `${size}px` })
    );

    const nm = document.createElement('div');
    nm.className = 'name-wrap';
    nm.appendChild(makeNameIframe(safeId, { width: nameWidth, height: '17px', fontSize: '12.5px' }));
    container.append(av, nm);
  }

  function getMyScore() {
    if (state.settings.mode === 'team') {
      return state.scores[state.teams[myId()] || 't1'] || 0;
    }
    return state.scores[myId()] || 0;
  }

  function getBoardTotals() {
    const board = Array.isArray(state.board) ? state.board : [];
    const found = board.filter(c => c.solved).length;
    const roundPts = board.reduce((s, c) => s + (c.solved ? c.pts : 0), 0);
    return { found, total: board.length, roundPts };
  }

  function allKnownIds() {
    const set = new Set([...(state.playerOrder || []), ...onlineList()]);
    return [...set].filter(Boolean);
  }

  function renderDebugInfo() {
    if (!menuOpen) return;
    const dbg = $('#debug-info');
    if (!dbg) return;
    const info = bridge.getDebugInfo();
    const { found, total } = getBoardTotals();
    dbg.textContent = [
      `Build: ${APP_VERSION} (${info.isIframe ? 'Free4Talk iframe' : 'Standalone preview'})`,
      `Role: ${me.role} | My ID: ${myId() || '(none)'} | Team: ${state.teams[myId()] || '-'}`,
      `Mode: ${state.settings.mode} | Online (${onlineList().length}): ${onlineList().join(', ') || '(empty)'}`,
      `Order: [${(state.playerOrder || []).join(' → ')}]`,
      `RemThisRound: [${(state.remainingThisRound || []).join(', ')}] | NextRem: [${(state.nextRemaining || []).join(', ')}]`,
      `Phase: ${state.phase} | R${state.round}/${state.settings.totalRounds} T${state.turnInRound + 1}/${Math.max(1, state.playerOrder.length)} | Board: ${found}/${total} | Seen: ${deck.getSeenCount()}/${deck.getTotalCount()}`,
      `Describer: ${state.speakerId || '-'} | Next: ${state.nextSpeakerId || '-'}`,
      `Origin: ${info.lastEventOrigin || info.parentOrigin} | LastCmd: ${info.lastCmd || '-'} | Msg S/R: ${info.sentMsgs}/${info.recvMsgs}`,
    ].join('\n');
  }

  function renderTopBar() {
    const isActive = state.phase === 'playing';
    $('#top-lobby-label').classList.toggle('hidden', isActive);
    $('#top-timer-strip').classList.toggle('hidden', !isActive);

    if (!isActive) {
      const list = getEffectiveParticipants();
      const labels = {
        lobby: `Lobby · ${list.length} ${list.length === 1 ? 'player' : 'players'}`,
        pre_turn: `Round ${state.nextRound}/${state.settings.totalRounds} · Ready?`,
        countdown: `Round ${state.round}/${state.settings.totalRounds} · Turn ${state.turnInRound + 1}`,
        turn_end: state.isFinalTurnDone
          ? `Final done · Results in ${state.finalTimer}s`
          : `Round ${state.round}/${state.settings.totalRounds} · Turn done`,
        victory: 'Match complete',
      };
      $('#top-lobby-label').textContent = labels[state.phase] || 'BuzzWord Cipher';
      return;
    }

    const { found, total } = getBoardTotals();
    $('#hud-clock').textContent = formatClock(state.timeLeft);
    $('#hud-round-text').textContent = `R${state.round}/${state.settings.totalRounds} · T${state.turnInRound + 1}/${Math.max(1, state.playerOrder.length)} · ${found}/${total}`;
    $('#hud-my-score').innerHTML = `You <strong>${getMyScore()}</strong>`;

    const pct = Math.max(0, Math.min(1, state.timeLeft / Math.max(1, state.settings.turnTime)));
    const fg = $('#ring-fg');
    if (fg) fg.style.strokeDashoffset = String(RING_CIRC * (1 - pct));
    $('#ring-timer').classList.toggle('urgent', state.timeLeft <= 10);
  }

  function renderLobbyListInto(container, list) {
    if (!container) return;
    const hash = JSON.stringify(list.map(p => [p.id, p.role, p.id === myId()]));
    if (container.dataset.hash === hash) return;
    container.dataset.hash = hash;
    container.innerHTML = '';

    list.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = 'player-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      const num = document.createElement('span');
      num.className = 'turn-order-num';
      num.textContent = String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, p.id, 26, '115px');
      ident.append(num, prof);
      row.appendChild(ident);

      const tags = document.createElement('div');
      tags.style.display = 'flex';
      tags.style.gap = '5px';
      if (p.role === 'OWNER') {
        const b = document.createElement('span');
        b.className = 'host-tag';
        b.textContent = 'HOST';
        tags.appendChild(b);
      }
      if (p.id === myId()) {
        const y = document.createElement('span');
        y.className = 'you-tag';
        y.textContent = 'YOU';
        tags.appendChild(y);
      }
      row.appendChild(tags);
      container.appendChild(row);
    });
  }

  function renderLobby() {
    const displayList = getEffectiveParticipants();
    const isTeam = state.settings.mode === 'team';
    $('#player-count-pill').textContent = `${displayList.length}/16`;
    $('#lobby-solo-box').classList.toggle('hidden', isTeam);
    $('#lobby-teams-box').classList.toggle('hidden', !isTeam);
    $('#host-badge-note').textContent = isOwner() ? `Host · ${APP_VERSION}` : `Guest · ${APP_VERSION}`;
    $('#deck-stats').textContent = `${deck.getTotalCount().toLocaleString()}+ unique words · zero repeats`;

    const autoBal = $('#btn-auto-balance');
    if (autoBal) autoBal.classList.toggle('hidden', !isTeam || !isOwner() || displayList.length < 2);

    let teamReady = true;
    if (!isTeam) {
      renderLobbyListInto($('#lobby-players'), displayList);
    } else {
      const t1 = displayList.filter(p => (state.teams[p.id] || 't1') === 't1');
      const t2 = displayList.filter(p => state.teams[p.id] === 't2');
      $('#t1-count').textContent = `${t1.length}/8`;
      $('#t2-count').textContent = `${t2.length}/8`;
      renderLobbyListInto($('#team-1-list'), t1);
      renderLobbyListInto($('#team-2-list'), t2);

      const myTeam = state.teams[myId()] || 't1';
      $('#btn-join-t1').textContent = myTeam === 't1' ? '✓ Your team (Team 1)' : 'Join Team 1';
      $('#btn-join-t2').textContent = myTeam === 't2' ? '✓ Your team (Team 2)' : 'Join Team 2';
      $('#btn-join-t1').classList.toggle('active-team-btn', myTeam === 't1');
      $('#btn-join-t2').classList.toggle('active-team-btn', myTeam === 't2');

      teamReady = t1.length >= 2 && t2.length >= 2;
    }

    $('#opt-rounds').value = String(state.settings.totalRounds);
    $('#opt-time').value = String(state.settings.turnTime);
    $('#opt-mode').value = state.settings.mode;
    $('#opt-diff').value = state.settings.diff;
    $('#opt-typos').value = state.settings.typos;
    $('#opt-desc-pts').value = state.settings.descPts;
    $('#custom-count').textContent = String(state.customCount || 0);

    ['#opt-rounds', '#opt-time', '#opt-mode', '#opt-diff', '#opt-typos', '#opt-desc-pts', '#btn-open-custom'].forEach(
      sel => {
        const el = $(sel);
        if (el) el.disabled = !isOwner();
      }
    );

    const n = displayList.length;
    const totalTurns = n * state.settings.totalRounds;
    $('#settings-summary').textContent =
      n <= 1
        ? 'Invite 1+ friends into this Free4Talk room to play together.'
        : `${state.settings.totalRounds} full ${state.settings.totalRounds === 1 ? 'round' : 'rounds'} × ${n} players (random fair order!) = ${totalTurns} turns`;

    const canStart = isOwner() && n >= 1 && (!isTeam || teamReady);
    $('#btn-start-game').disabled = !canStart;
    if (!isOwner()) {
      $('#start-helper').textContent = 'Waiting for the host to start…';
    } else if (isTeam && !teamReady) {
      $('#start-helper').textContent = 'Need 2+ per team (tap Auto-split or use Individual for 2–3 players).';
    } else {
      $('#start-helper').textContent = 'Random fair starting order — every player clicks "Start my turn"!';
    }
  }

  // ZERO-IFRAME Turn Strip (crisp colored #1 #2 #3 pills — saves N cross-origin iframes!)
  function renderTurnStrip() {
    const strip = $('#turn-order-strip');
    if (!strip) return;
    const online = onlineSet();
    const hash = JSON.stringify({
      order: state.playerOrder,
      online: [...online],
      rem: state.remainingThisRound,
      speakerId: state.speakerId,
      phase: state.phase,
    });
    if (strip.dataset.hash === hash) return;
    strip.dataset.hash = hash;
    strip.innerHTML = '';

    const remSet = new Set(state.remainingThisRound || []);
    state.playerOrder.forEach((id, idx) => {
      const slot = getPlayerSlot(id);
      const isOff = online.size > 0 && !online.has(id);
      const now = id === normId(state.speakerId) && state.phase === 'playing';
      const done = !now && !remSet.has(id) && state.phase !== 'pre_turn';
      const chip = document.createElement('span');
      chip.className = `q-chip ${now ? 'now' : ''} ${done ? 'done' : ''} ${isOff ? 'offline' : ''}`;
      if (now) {
        chip.style.borderColor = slot.color;
        chip.style.color = slot.color;
        chip.textContent = `🎤 #${idx + 1}`;
      } else if (done) {
        chip.textContent = `✓ #${idx + 1}`;
      } else {
        chip.textContent = isOff ? `• #${idx + 1}` : `#${idx + 1}`;
      }
      strip.appendChild(chip);
    });
  }

  function renderPreTurnOrCountdown() {
    const isPre = state.phase === 'pre_turn';
    const targetId = isPre ? state.nextSpeakerId : state.speakerId;
    const amTarget = Boolean(myId() && myId() === normId(targetId));
    const isTeam = state.settings.mode === 'team';
    const isOppTeam =
      isTeam && (state.teams[myId()] || 't1') !== (state.teams[normId(targetId)] || 't1');

    $('#countdown-ring-wrap').classList.toggle('hidden', isPre);
    $('#preturn-actions').classList.toggle('hidden', !isPre);

    const spk = $('#countdown-speaker-chip');
    spk.classList.toggle('hidden', !targetId);
    if (targetId) renderProfileChip(spk, targetId, 28, '120px');

    if (isPre) {
      if (amTarget) {
        $('#countdown-kicker').textContent = `🎤 ROUND ${state.nextRound} · YOUR TURN FIRST!`;
        $('#countdown-sub').textContent = 'Tap Start my turn when you are ready for the 3-2-1 countdown!';
      } else if (isOppTeam) {
        $('#countdown-kicker').textContent = `🚨 ROUND ${state.nextRound} · OTHER TEAM STARTS`;
        $('#countdown-sub').textContent = 'Waiting for them to tap Start my turn… get ready to watch & buzz!';
      } else {
        $('#countdown-kicker').textContent = `👂 ROUND ${state.nextRound} · FIRST DESCRIBER`;
        $('#countdown-sub').textContent = 'Waiting for them to tap Start my turn…';
      }
      $('#btn-preturn-start').classList.toggle('hidden', !amTarget);
      $('#btn-preturn-start').disabled = !amTarget;
      $('#btn-preturn-change').classList.toggle('hidden', !isOwner() || localOnlineList().length < 2);
      return;
    }

    if (amTarget) {
      $('#countdown-kicker').textContent = '🎤 YOUR TURN — GET READY TO DESCRIBE';
      $('#countdown-sub').textContent = 'Your 16-word board appears in a moment!';
    } else if (isOppTeam) {
      $('#countdown-kicker').textContent = '🚨 OTHER TEAM — WATCH & BUZZ';
      $('#countdown-sub').textContent = 'Watch their 16 words & hit Buzzer (−5s) on any forbidden word!';
    } else {
      $('#countdown-kicker').textContent = '👂 GET READY TO GUESS';
      $('#countdown-sub').textContent = 'Listen on voice chat & guess any of the 16 words!';
    }
    $('#countdown-num').textContent = String(Math.max(1, state.countdown));
  }

  // ONLY place with live avatar+name iframes during gameplay — mounted ONCE per player!
  function renderSideScores() {
    const el = $('#side-scores');
    const online = onlineSet();
    const isTeam = state.settings.mode === 'team';
    const order = allKnownIds();

    // Update numeric scores in-place so iframes NEVER reload when points change!
    const structureSig = JSON.stringify({ isTeam, order });
    if (el.dataset.structSig !== structureSig) {
      el.dataset.structSig = structureSig;
      el.innerHTML = '';

      if (isTeam) {
        [
          ['t1', 'Team 1', '#1cb8ff'],
          ['t2', 'Team 2', '#fb7185'],
        ].forEach(([key, label, color]) => {
          const row = document.createElement('div');
          row.className = 'score-row';
          row.dataset.teamKey = key;
          const nm = document.createElement('span');
          nm.className = 'team-score-lbl';
          nm.style.color = color;
          nm.style.fontWeight = '700';
          nm.textContent = label;
          const num = document.createElement('span');
          num.className = 'score-num';
          num.textContent = '0';
          row.append(nm, num);
          el.appendChild(row);
        });
      }

      // Always render each player's colored #N badge + real Free4Talk avatar & name right beside it!
      order.forEach((id, idx) => {
        const slot = getPlayerSlot(id);
        const row = document.createElement('div');
        row.className = 'score-row';
        row.dataset.pid = id;
        const ident = document.createElement('div');
        ident.className = 'player-ident';
        const badge = document.createElement('span');
        badge.className = 'turn-order-num sm';
        badge.style.background = `${slot.color}26`;
        badge.style.color = slot.color;
        badge.style.border = `1px solid ${slot.color}77`;
        badge.textContent = String(idx + 1);
        const prof = document.createElement('div');
        prof.className = 'player-ident';
        renderProfileChip(prof, id, 20, '88px');
        ident.append(badge, prof);

        const right = document.createElement('div');
        right.className = 'score-right';
        const dot = document.createElement('span');
        dot.className = 'status-dot offline hidden';
        dot.title = 'Offline';
        right.appendChild(dot);
        if (!isTeam) {
          const num = document.createElement('span');
          num.className = 'score-num';
          num.textContent = '0';
          right.appendChild(num);
        }
        row.append(ident, right);
        el.appendChild(row);
      });
    }

    // Fast in-place updates (0 iframe rebuilds!)
    const spkId = normId(state.speakerId);
    const spkTeam = state.teams[spkId] || 't1';
    el.children && Array.from(el.children).forEach(row => {
      if (row.dataset.teamKey) {
        const k = row.dataset.teamKey;
        row.classList.toggle('active-speaker-row', spkTeam === k);
        const lbl = row.children[0];
        const num = row.children[1];
        if (lbl) lbl.textContent = `${spkTeam === k ? '🎤 ' : ''}${k === 't1' ? 'Team 1' : 'Team 2'}`;
        if (num) num.textContent = String(state.scores[k] || 0);
      } else if (row.dataset.pid) {
        const id = row.dataset.pid;
        const isActive = id === spkId;
        const isOff = online.size > 0 && !online.has(id);
        row.classList.toggle('active-speaker-row', isActive);
        row.classList.toggle('is-offline', isOff);
        const ident = row.children[0];
        const badge = ident && ident.children[0];
        if (badge) {
          const slot = getPlayerSlot(id);
          badge.textContent = isActive ? '🎤' : String(slot.num || '?');
        }
        const right = row.children[1];
        if (right && right.children[0]) {
          right.children[0].classList.toggle('hidden', !isOff);
        }
        if (!isTeam && right && right.children[1]) {
          right.children[1].textContent = String(state.scores[id] || 0);
        }
      }
    });
  }

  // ONE reusable real-name iframe ONLY for the most recent CORRECT guess (0 reloads on wrong guesses!)
  function renderLastHitBanner() {
    const bar = $('#last-hit-banner');
    if (!bar) return;
    const hit = state.lastHit;
    if (!hit || !hit.whoId) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const nameHost = $('#last-hit-name');
    const hid = normId(hit.whoId);
    if (nameHost && lastHitNameId !== hid) {
      lastHitNameId = hid;
      nameHost.innerHTML = '';
      nameHost.appendChild(
        makeNameIframe(hid, {
          fontSize: '12px',
          fontWeight: '800',
          color: '#6ee7b7',
          width: '92px',
          height: '16px',
        })
      );
    }
    const textEl = $('#last-hit-text');
    if (textEl) {
      textEl.textContent = `got ${hit.word} (+${hit.pts}${hit.descBonus > 0 ? ` · D+${hit.descBonus}` : ''})`;
    }
  }

  function renderForbiddenStrip(canSeeBoard) {
    const strip = $('#forbidden-strip');
    if (!strip) return;
    if (!canSeeBoard || !Array.isArray(state.board) || state.board.length === 0) {
      strip.classList.add('hidden');
      strip.dataset.hash = '';
      return;
    }

    let card = null;
    if (focusedIdx >= 0 && state.board[focusedIdx] && !state.board[focusedIdx].solved) {
      card = state.board[focusedIdx];
    } else {
      const firstUnsolvedIdx = state.board.findIndex(c => !c.solved);
      if (firstUnsolvedIdx >= 0) {
        focusedIdx = firstUnsolvedIdx;
        card = state.board[firstUnsolvedIdx];
      }
    }

    if (!card || !Array.isArray(card.forbidden) || card.forbidden.length === 0) {
      strip.classList.add('hidden');
      strip.dataset.hash = '';
      return;
    }

    const hash = `${card.word}:${card.pts}:${card.forbidden.join(',')}`;
    strip.classList.remove('hidden');
    if (strip.dataset.hash === hash) return;
    strip.dataset.hash = hash;

    $('#forb-word').textContent = `${card.word} (+${card.pts})`;
    const list = $('#forb-pills');
    list.innerHTML = '';
    card.forbidden.forEach(w => {
      const pill = document.createElement('span');
      pill.className = 'forb-chip';
      pill.textContent = `🚫 ${w}`;
      list.appendChild(pill);
    });
  }

  // ZERO-IFRAME board tiles: colored ✓ #N pill matches real name in Sidebar right beside the board!
  function fillTileElement(tile, card, idx, canSeeBoard) {
    const isFocused = canSeeBoard && !card.solved && idx === focusedIdx;
    const tierClass = card.pts >= 50 ? 'tier-insane' : card.pts >= 30 ? 'tier-gold' : '';
    const sig = `${canSeeBoard ? 1 : 0}:${card.word}:${card.pts}:${card.solved ? 1 : 0}:${card.byId || ''}:${isFocused ? 1 : 0}`;
    if (tile.dataset.tileSig === sig) return;
    tile.dataset.tileSig = sig;
    tile.innerHTML = '';

    if (card.solved) {
      tile.className = 'cipher-tile solved';
      const pts = document.createElement('span');
      pts.className = 'tile-pts';
      pts.textContent = `+${card.pts}`;
      const word = document.createElement('span');
      word.className = 'tile-word';
      word.textContent = card.word;
      const sub = document.createElement('div');
      sub.className = 'tile-sub-who';
      if (card.byId) {
        sub.appendChild(makeBadgeEl(card.byId));
      } else {
        sub.textContent = '✓ found';
      }
      tile.append(pts, word, sub);
    } else if (canSeeBoard) {
      tile.className = `cipher-tile describer-tile ${tierClass} ${isFocused ? 'focus-highlight' : ''}`;
      const pts = document.createElement('span');
      pts.className = 'tile-pts';
      pts.textContent = String(card.pts);
      const word = document.createElement('span');
      word.className = 'tile-word';
      word.textContent = card.word;
      tile.append(pts, word);
    } else {
      tile.className = `cipher-tile mystery ${tierClass}`;
      const pts = document.createElement('span');
      pts.className = 'tile-pts';
      pts.textContent = String(card.pts);
      const q = document.createElement('span');
      q.textContent = '?';
      tile.append(pts, q);
    }
  }

  function renderBoard(canSeeBoard) {
    const grid = $('#word-board');
    if (!grid) return;
    const board = state.board || [];
    const boardKey = `${state.turnSeq}:${canSeeBoard ? 1 : 0}:${board.length}`;

    if (renderedBoardKey !== boardKey || renderedBoardElems.length !== board.length) {
      renderedBoardKey = boardKey;
      renderedBoardElems = [];
      grid.innerHTML = '';
      board.forEach((card, idx) => {
        const tile = document.createElement('div');
        tile.addEventListener('click', () => {
          if (!canSeeBoard || !state.board[idx] || state.board[idx].solved) return;
          focusedIdx = idx;
          renderBoard(true);
          renderForbiddenStrip(true);
        });
        fillTileElement(tile, card, idx, canSeeBoard);
        renderedBoardElems.push(tile);
        grid.appendChild(tile);
      });
      return;
    }

    board.forEach((card, idx) => {
      fillTileElement(renderedBoardElems[idx], card, idx, canSeeBoard);
    });
  }

  // ZERO-IFRAME pure-text live guess row (~0.05ms per guess — buttery 60fps on every phone!)
  function createFeedRow(item, isPending = false) {
    const row = document.createElement('div');
    row.className = `feed-row ${item.hit ? 'hit' : isPending ? 'pending' : 'miss'}`;

    const left = document.createElement('div');
    left.className = 'feed-left';
    if (item.whoId) left.appendChild(makeBadgeEl(item.whoId));

    const txt = document.createElement('span');
    txt.className = 'feed-msg';
    txt.textContent = String(item.text || '');
    left.appendChild(txt);
    row.appendChild(left);

    if (item.hit) {
      const right = document.createElement('span');
      right.className = 'feed-pts';
      right.textContent = item.descBonus > 0 ? `+${item.pts} · D+${item.descBonus}` : `+${item.pts}`;
      row.appendChild(right);
    } else if (isPending) {
      const right = document.createElement('span');
      right.className = 'feed-pending-dot';
      right.textContent = '…';
      row.appendChild(right);
    }
    return row;
  }

  function renderGuessFeed(targetEl = $('#guess-feed'), includePending = true) {
    if (!targetEl) return;
    const feed = Array.isArray(state.guessFeed) ? state.guessFeed.slice(-18) : [];
    const pending = includePending ? pendingLocalGuesses : [];

    if (targetEl.id === 'guess-feed') {
      const activeKeys = new Set();
      targetEl.querySelectorAll('.feed-row.pending').forEach(el => el.remove());

      feed.forEach((item, idx) => {
        const key = item.id || `${idx}:${item.whoId}:${item.text}`;
        activeKeys.add(key);
        if (!renderedFeedElMap.has(key)) {
          const row = createFeedRow(item, false);
          row.dataset.key = key;
          renderedFeedElMap.set(key, row);
          targetEl.appendChild(row);
        }
      });

      for (const [key, row] of renderedFeedElMap.entries()) {
        if (!activeKeys.has(key)) {
          row.remove();
          renderedFeedElMap.delete(key);
        }
      }

      pending.forEach(p => {
        targetEl.appendChild(createFeedRow({ whoId: myId(), text: p.text, hit: false }, true));
      });

      targetEl.scrollTop = targetEl.scrollHeight;
      return;
    }

    const hash = JSON.stringify(feed.map(f => f.id || f.text));
    if (targetEl.dataset.hash === hash) return;
    targetEl.dataset.hash = hash;
    targetEl.innerHTML = '';
    feed.forEach(item => targetEl.appendChild(createFeedRow(item, false)));
  }

  function renderGame() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const isTeam = state.settings.mode === 'team';
    const myTeam = state.teams[myId()] || 't1';
    const spkTeam = state.teams[normId(state.speakerId)] || 't1';
    const isOppTeam = isTeam && myTeam !== spkTeam;
    const canSeeBoard = amSpeaker || isOppTeam;
    const canGuess = !amSpeaker && !isOppTeam;
    const { found, total } = getBoardTotals();

    $('#role-banner').className = `role-banner ${amSpeaker ? 'speaker' : 'guesser'}`;
    $('#role-banner').textContent = amSpeaker
      ? '🎤 DESCRIBING — Explain any word (tap tile for forbidden list)'
      : isOppTeam
      ? '🚨 WATCH & BUZZ — Hit Buzzer (−5s) on any forbidden word!'
      : '👂 GUESSING — Match #1/#2 colors to the sidebar names!';

    $('#board-right-stat').textContent =
      state.buzzedCount > 0
        ? `${found}/${total} · 🚨${state.buzzedCount}×`
        : `${found}/${total} found`;

    renderTurnStrip();
    renderForbiddenStrip(canSeeBoard);
    renderBoard(canSeeBoard);
    renderSideScores();
    renderLastHitBanner();
    renderGuessFeed($('#guess-feed'), true);

    $('#guess-form').classList.toggle('hidden', !canGuess);
    $('#btn-buzzer').classList.toggle('hidden', amSpeaker);
    $('#btn-change-live').classList.toggle('hidden', !isOwner() || localOnlineList().length < 2);
    $('#btn-end-game').classList.toggle('hidden', !isOwner());
  }

  function renderLeaderboard(targetEl, showDeltas = false) {
    if (!targetEl) return;
    const online = onlineSet();
    const hash = JSON.stringify({
      mode: state.settings.mode,
      scores: state.scores,
      deltas: showDeltas ? state.roundDeltas : null,
      order: allKnownIds(),
      online: [...online],
    });
    if (targetEl.dataset.hash === hash) return;
    targetEl.dataset.hash = hash;
    targetEl.innerHTML = '';

    if (state.settings.mode === 'team') {
      [
        { label: 'Team 1', key: 't1', color: '#1cb8ff' },
        { label: 'Team 2', key: 't2', color: '#fb7185' },
      ]
        .sort((a, b) => (state.scores[b.key] || 0) - (state.scores[a.key] || 0))
        .forEach((r, idx) => {
          const delta = state.roundDeltas[r.key] || 0;
          const el = document.createElement('div');
          el.className = `lb-row ${idx === 0 ? 'first' : ''}`;
          const left = document.createElement('div');
          left.className = 'player-ident';
          const rk = document.createElement('span');
          rk.className = 'lb-rank';
          rk.textContent = idx === 0 ? '🥇' : '🥈';
          const nm = document.createElement('strong');
          nm.style.color = r.color;
          nm.textContent = r.label;
          left.append(rk, nm);

          const right = document.createElement('div');
          right.className = 'lb-right';
          if (showDeltas && delta > 0) {
            const d = document.createElement('span');
            d.className = 'lb-delta';
            d.textContent = `+${delta}`;
            right.appendChild(d);
          }
          const tot = document.createElement('span');
          tot.className = 'lb-total';
          tot.textContent = String(state.scores[r.key] || 0);
          right.appendChild(tot);
          el.append(left, right);
          targetEl.appendChild(el);
        });
      return;
    }

    const sorted = [...allKnownIds()].sort((a, b) => (state.scores[b] || 0) - (state.scores[a] || 0));
    sorted.forEach((id, idx) => {
      const isOff = online.size > 0 && !online.has(id);
      const delta = state.roundDeltas[id] || 0;
      const el = document.createElement('div');
      el.className = `lb-row ${idx === 0 ? 'first' : ''} ${isOff ? 'is-offline' : ''}`;
      const left = document.createElement('div');
      left.className = 'player-ident';
      const rank = document.createElement('span');
      rank.className = 'lb-rank';
      rank.textContent = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, id, 22, '104px');
      left.append(rank, prof);
      if (isOff) {
        const tag = document.createElement('span');
        tag.className = 'offline-pill';
        tag.textContent = 'offline';
        left.appendChild(tag);
      }

      const right = document.createElement('div');
      right.className = 'lb-right';
      if (showDeltas && delta > 0) {
        const d = document.createElement('span');
        d.className = 'lb-delta';
        d.textContent = `+${delta}`;
        right.appendChild(d);
      }
      const tot = document.createElement('span');
      tot.className = 'lb-total';
      tot.textContent = String(state.scores[id] || 0);
      right.appendChild(tot);

      el.append(left, right);
      targetEl.appendChild(el);
    });
  }

  function renderTurnEnd() {
    const { found, total, roundPts } = getBoardTotals();
    const missed = Math.max(0, total - found);
    const pctFound = total > 0 ? Math.round((found / total) * 100) : 0;

    $('#turn-end-kicker').textContent = `ROUND ${state.round}/${state.settings.totalRounds} · TURN ${state.turnInRound + 1}/${Math.max(1, state.playerOrder.length)} DONE`;
    $('#sum-round-pts').textContent = `+${roundPts}`;
    $('#sum-found-meta').textContent = `${found} of ${total} words found`;
    $('#sum-found-bar').style.width = `${pctFound}%`;

    const pills = $('#turn-end-pills');
    const pillsHash = JSON.stringify({
      roundDeltas: state.roundDeltas,
      speakerId: state.speakerId,
      myId: myId(),
      found,
      total,
      buzzedCount: state.buzzedCount,
    });
    if (pills.dataset.hash !== pillsHash) {
      pills.dataset.hash = pillsHash;
      pills.innerHTML = '';
      const descDelta = state.roundDeltas[state.speakerId] || 0;
      if (state.settings.mode === 'party' && descDelta > 0) {
        const p = document.createElement('span');
        p.className = 'sum-pill blue';
        p.textContent = `Describer +${descDelta}`;
        pills.appendChild(p);
      }
      const myDelta =
        state.settings.mode === 'team'
          ? state.roundDeltas[state.teams[myId()] || 't1'] || 0
          : state.roundDeltas[myId()] || 0;
      const pYou = document.createElement('span');
      pYou.className = 'sum-pill gold';
      pYou.textContent = myDelta > 0 ? `You +${myDelta}` : `Found ${found}/${total}`;
      pills.appendChild(pYou);
      if (state.buzzedCount > 0) {
        const pb = document.createElement('span');
        pb.className = 'sum-pill';
        pb.textContent = `🚨 ${state.buzzedCount}×`;
        pills.appendChild(pb);
      }
    }

    // ZERO-IFRAME summary word tiles (saves 16 iframes!)
    $('#sum-words-meta').textContent = `${found} found · ${missed} missed`;
    const grid = $('#sum-words-grid');
    const gridHash = JSON.stringify((state.board || []).map(c => [c.word, c.pts, c.solved, c.byId || '']));
    if (grid.dataset.hash !== gridHash) {
      grid.dataset.hash = gridHash;
      grid.innerHTML = '';
      (state.board || []).forEach(c => {
        const tile = document.createElement('div');
        tile.className = `sum-word-tile ${c.solved ? 'found' : ''}`;
        const w = document.createElement('div');
        w.className = 'w';
        w.textContent = c.word;
        const m = document.createElement('div');
        m.className = 'm';
        if (c.solved && c.byId) {
          m.style.display = 'flex';
          m.style.alignItems = 'center';
          m.style.justifyContent = 'center';
          m.style.gap = '4px';
          m.appendChild(makeBadgeEl(c.byId));
          const p = document.createElement('span');
          p.textContent = `+${c.pts}`;
          m.appendChild(p);
        } else {
          m.textContent = c.solved ? `✓ +${c.pts}` : `miss · ${c.pts}`;
        }
        tile.append(w, m);
        grid.appendChild(tile);
      });
    }

    const guessCount = (state.guessFeed || []).length;
    $('#btn-toggle-guesses').textContent = showAllGuesses
      ? `Hide guesses (${guessCount})`
      : `Show guesses (${guessCount})`;
    $('#sum-all-guesses').classList.toggle('hidden', !showAllGuesses);
    if (showAllGuesses) renderGuessFeed($('#sum-all-guesses'), false);

    const isDone = Boolean(state.isFinalTurnDone);
    const nextAv = $('#next-turn-avatar');
    if (!isDone && state.nextSpeakerId) {
      nextAv.classList.remove('hidden');
      renderProfileChip(nextAv, state.nextSpeakerId, 28, '110px');
    } else {
      nextAv.classList.add('hidden');
      nextAv.innerHTML = '';
      nextAv.dataset.profileSig = '';
    }

    const nextIsMe = !isDone && normId(state.nextSpeakerId) === myId();
    const progWrap = $('#final-progress-wrap');
    if (progWrap) progWrap.classList.toggle('hidden', !isDone);

    if (isDone) {
      $('#next-turn-meta').textContent = 'All rounds complete!';
      $('#next-turn-who').textContent = 'Match finished 🏆';
      $('#next-status-line').className = 'next-status-line';
      $('#next-status-line').innerHTML = `<span class="status-dot online"></span>Showing winner in <strong>${state.finalTimer}s</strong>…`;
      const fill = $('#auto-progress-fill');
      if (fill) {
        fill.style.width = `${Math.max(0, Math.min(100, (state.finalTimer / FINAL_VICTORY_WAIT) * 100))}%`;
      }
      $('#btn-next-now').classList.toggle('hidden', !isOwner());
      $('#btn-next-now').disabled = !isOwner();
      $('#btn-next-now').textContent = 'Show winner now →';
    } else if (nextIsMe) {
      $('#next-turn-meta').textContent = `Your turn · Round ${state.nextRound}/${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'You describe next';
      $('#next-status-line').className = 'next-status-line ready-me';
      $('#next-status-line').innerHTML = '<span class="status-dot online"></span>Tap to start your 3-2-1 countdown!';
      $('#btn-next-now').classList.remove('hidden');
      $('#btn-next-now').disabled = false;
      $('#btn-next-now').textContent = 'Start my turn →';
    } else {
      $('#next-turn-meta').textContent = `Up next · Round ${state.nextRound}/${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'Describes next';
      $('#next-status-line').className = 'next-status-line';
      $('#next-status-line').innerHTML = '<span class="status-dot wait"></span>Waiting for them to click Start my turn…';
      $('#btn-next-now').classList.remove('hidden');
      $('#btn-next-now').disabled = true;
      $('#btn-next-now').textContent = 'Waiting…';
    }

    $('#btn-change-describer').classList.toggle('hidden', isDone || !isOwner() || localOnlineList().length < 2);
    renderLeaderboard($('#sum-leaderboard'), true);
  }

  function renderVictory() {
    if (lastVictorySeq !== state.victorySeq) {
      lastVictorySeq = state.victorySeq;
      const award = window.AwardsEngine.getRandomVictoryAward();
      $('#victory-art').innerHTML = award.svg;
      $('#victory-tag').textContent = award.tag;
      $('#victory-title').textContent = award.title;
      $('#victory-caption').textContent = award.caption;
      sound.playVictory();
      window.AwardsEngine.launchConfetti(3200);
    }
    renderLeaderboard($('#victory-podium'), false);
    $('#btn-play-again').disabled = !isOwner();
  }

  function renderAll() {
    renderTopBar();
    renderDebugInfo();
    $('#btn-back-lobby').classList.toggle('hidden', !isOwner() || state.phase === 'lobby');

    if (state.phase === 'lobby') {
      showScreen('lobby');
      renderLobby();
    } else if (state.phase === 'pre_turn' || state.phase === 'countdown') {
      showScreen('countdown');
      renderPreTurnOrCountdown();
    } else if (state.phase === 'playing') {
      showScreen('game');
      renderGame();
    } else if (state.phase === 'turn_end') {
      showScreen('turn-end');
      renderTurnEnd();
    } else if (state.phase === 'victory') {
      showScreen('victory');
      renderVictory();
    }
  }

  function spawnFloatChip(msg, isEmoji = false) {
    const layer = $('#float-toast-layer');
    if (!layer) return;
    const chip = document.createElement('div');
    chip.className = isEmoji ? 'float-emoji' : 'float-chip';
    chip.textContent = msg;
    if (isEmoji) chip.style.marginLeft = `${Math.round((Math.random() - 0.5) * 140)}px`;
    layer.appendChild(chip);
    setTimeout(() => chip.remove(), 1400);
  }

  function stopLoop() {
    if (loopHandle) {
      clearInterval(loopHandle);
      loopHandle = null;
    }
  }

  function goToVictory() {
    stopLoop();
    state.victorySeq += 1;
    state.phase = 'victory';
    broadcastState();
    renderAll();
  }

  function beginLoop() {
    stopLoop();
    if (!isOwner()) return;
    loopHandle = setInterval(() => {
      if (!isOwner()) return;

      if (state.phase === 'countdown') {
        state.countdown -= 1;
        if (state.countdown > 0) {
          sound.playCountdown(state.countdown);
          broadcastEvent({ type: 'FX', fx: 'COUNTDOWN', step: state.countdown });
          broadcastTick();
          renderTopBar();
          renderPreTurnOrCountdown();
        } else {
          sound.playCountdown(0);
          broadcastEvent({ type: 'FX', fx: 'COUNTDOWN', step: 0 });
          state.phase = 'playing';
          state.timeLeft = state.settings.turnTime;
          focusedIdx = 0;
          broadcastState();
          renderAll();
        }
      } else if (state.phase === 'playing') {
        state.timeLeft = Math.max(0, state.timeLeft - 1);
        if (state.timeLeft > 0 && state.timeLeft <= 10) sound.playTick();
        if (state.timeLeft <= 0) {
          state.streak = 0;
          enterTurnEnd();
          broadcastEvent({ type: 'FX', fx: 'ROUND_END' });
          broadcastState();
          renderAll();
        } else {
          broadcastTick();
          renderTopBar();
        }
      } else if (state.phase === 'turn_end' && state.isFinalTurnDone) {
        state.finalTimer -= 1;
        if (state.finalTimer <= 0) {
          goToVictory();
        } else {
          broadcastTick();
          renderTopBar();
          $('#next-status-line').innerHTML = `<span class="status-dot online"></span>Showing winner in <strong>${state.finalTimer}s</strong>…`;
          const fill = $('#auto-progress-fill');
          if (fill) {
            fill.style.width = `${Math.max(0, Math.min(100, (state.finalTimer / FINAL_VICTORY_WAIT) * 100))}%`;
          }
        }
      }
    }, 1000);
  }

  function startTurnCountdown(roundNum, speakerId, remainingAfter) {
    state.turnSeq += 1;
    state.round = roundNum;
    state.remainingThisRound = Array.isArray(remainingAfter) ? [...remainingAfter] : [];
    const totalInRound = Math.max(1, state.playerOrder.length);
    state.turnInRound = Math.max(0, Math.min(totalInRound - 1, totalInRound - state.remainingThisRound.length - 1));
    state.speakerId = normId(speakerId);
    state.board = deck.dealBoard(state.settings.diff, BOARD_SIZE).map(c => ({
      word: c.word,
      forbidden: c.forbidden,
      diff: c.diff,
      pts: c.pts,
      solved: false,
      byId: '',
      typedRaw: null,
      wasCorrected: false,
    }));
    state.roundDeltas = {};
    state.guessFeed = [];
    state.lastHit = null;
    lastHitNameId = '';
    clearContainer('#last-hit-name');
    pendingLocalGuesses = [];
    renderedFeedElMap.clear();
    const gf = $('#guess-feed');
    if (gf) gf.innerHTML = '';
    renderedBoardKey = '';
    state.buzzedCount = 0;
    state.countdown = COUNTDOWN_SECONDS;
    state.phase = 'countdown';
    focusedIdx = 0;
    showAllGuesses = false;

    sound.playCountdown(COUNTDOWN_SECONDS);
    broadcastEvent({ type: 'FX', fx: 'COUNTDOWN', step: COUNTDOWN_SECONDS });
    broadcastState();
    renderAll();
    beginLoop();
  }

  function launchQueuedTurn() {
    if (state.isFinalTurnDone) {
      goToVictory();
      return;
    }
    const online = new Set(localOnlineList());
    if (online.size > 0 && !online.has(normId(state.nextSpeakerId))) {
      const slot = computeNextSlot(state.nextRound, state.nextRemaining);
      if (slot.isDone) {
        goToVictory();
        return;
      }
      state.nextRound = slot.nextRound;
      state.nextSpeakerId = slot.nextSpeakerId;
      state.nextRemaining = slot.nextRemaining;
      spawnFloatChip('⏭ Auto-skipped offline player', false);
      broadcastEvent({ type: 'TOAST', msg: '⏭ Auto-skipped offline player' });
    }
    startTurnCountdown(state.nextRound, state.nextSpeakerId, state.nextRemaining);
  }

  function enterTurnEnd() {
    const slot = computeNextSlot(state.round, state.remainingThisRound);
    state.isFinalTurnDone = slot.isDone;
    state.nextRound = slot.nextRound;
    state.nextSpeakerId = slot.nextSpeakerId;
    state.nextRemaining = slot.nextRemaining;
    state.finalTimer = FINAL_VICTORY_WAIT;
    state.phase = 'turn_end';
    showAllGuesses = false;
    pendingLocalGuesses = [];
    sound.playRoundEnd();
    if (state.isFinalTurnDone) beginLoop();
    else stopLoop();
  }

  function removeMatchingPending(whoId, rawText) {
    if (normId(whoId) !== myId() || pendingLocalGuesses.length === 0) return;
    const normRaw = String(rawText || '').trim().toLowerCase();
    const pi = pendingLocalGuesses.findIndex(p => p.text.trim().toLowerCase() === normRaw);
    if (pi >= 0) pendingLocalGuesses.splice(pi, 1);
    else pendingLocalGuesses.shift();
  }

  function applyGuessDelta(data) {
    if (!data || !data.entry) return;
    if (!Array.isArray(state.guessFeed)) state.guessFeed = [];
    removeMatchingPending(data.entry.whoId, data.raw);
    state.guessFeed.push(data.entry);
    if (state.guessFeed.length > 40) state.guessFeed = state.guessFeed.slice(-40);
    if (data.scores) state.scores = data.scores;
    if (data.roundDeltas) state.roundDeltas = data.roundDeltas;
    if (typeof data.streak === 'number') state.streak = data.streak;

    if (typeof data.solvedIdx === 'number' && state.board && state.board[data.solvedIdx] && data.solvedPatch) {
      Object.assign(state.board[data.solvedIdx], data.solvedPatch);
      state.lastHit = data.lastHit || null;
      sound.playHit(state.streak || 1);
      if (data.toast) spawnFloatChip(data.toast, false);
      renderTopBar();
      renderGame();
    } else {
      sound.playMiss();
      renderGuessFeed($('#guess-feed'), true);
    }
  }

  function handleTypedGuess(fromId, rawText) {
    if (state.phase !== 'playing' || !Array.isArray(state.board)) return;
    const fId = normId(fromId);
    if (!fId || fId === normId(state.speakerId)) return;
    if (
      state.settings.mode === 'team' &&
      (state.teams[fId] || 't1') !== (state.teams[normId(state.speakerId)] || 't1')
    ) {
      return;
    }

    const cleanRaw = String(rawText || '').trim();
    if (!cleanRaw) return;
    const allowTypos = state.settings.typos === 'allowed';
    let bestIdx = -1;
    let bestCorrected = false;

    for (let i = 0; i < state.board.length; i++) {
      const c = state.board[i];
      if (c.solved) continue;
      const { matched, corrected } = checkGuessMatch(cleanRaw, c.word, allowTypos);
      if (matched) {
        bestIdx = i;
        bestCorrected = corrected;
        if (!corrected) break;
      }
    }

    guessSeq += 1;
    const entryId = `${state.turnSeq}-${guessSeq}-${fId}`;

    if (bestIdx >= 0) {
      const card = state.board[bestIdx];
      const solvedPatch = {
        solved: true,
        byId: fId,
        typedRaw: cleanRaw,
        wasCorrected: bestCorrected,
      };
      Object.assign(card, solvedPatch);

      const pts = card.pts;
      const descBonus = state.settings.descPts === 'half' ? Math.round(pts * 0.5) : 0;

      if (state.settings.mode === 'team') {
        const t = state.teams[state.speakerId] || 't1';
        state.scores[t] = (state.scores[t] || 0) + pts;
        state.roundDeltas[t] = (state.roundDeltas[t] || 0) + pts;
      } else {
        state.scores[fId] = (state.scores[fId] || 0) + pts;
        state.roundDeltas[fId] = (state.roundDeltas[fId] || 0) + pts;
        if (descBonus > 0) {
          state.scores[state.speakerId] = (state.scores[state.speakerId] || 0) + descBonus;
          state.roundDeltas[state.speakerId] = (state.roundDeltas[state.speakerId] || 0) + descBonus;
        }
      }

      state.streak += 1;
      const entry = {
        id: entryId,
        whoId: fId,
        text: bestCorrected ? `✓ ${card.word} ("${cleanRaw}")` : `✓ ${card.word}!`,
        hit: true,
        word: card.word,
        pts,
        descBonus,
      };
      const lastHit = { whoId: fId, word: card.word, pts, descBonus };
      const toast = bestCorrected
        ? `🎉 "${cleanRaw}" → ${card.word} (+${pts})`
        : `✓ ${card.word} (+${pts})`;

      state.lastHit = lastHit;
      removeMatchingPending(fId, cleanRaw);
      state.guessFeed.push(entry);
      if (state.guessFeed.length > 40) state.guessFeed = state.guessFeed.slice(-40);
      sound.playHit(state.streak);
      spawnFloatChip(toast, false);

      broadcastEvent({
        type: 'GUESS_EVENT',
        entry,
        raw: cleanRaw,
        solvedIdx: bestIdx,
        solvedPatch,
        lastHit,
        scores: state.scores,
        roundDeltas: state.roundDeltas,
        streak: state.streak,
        toast,
      });

      if (state.board.every(c => c.solved)) {
        window.AwardsEngine.launchConfetti(1800);
        enterTurnEnd();
        broadcastState();
        renderAll();
      } else {
        renderTopBar();
        renderGame();
      }
      return;
    }

    state.streak = 0;
    const entry = {
      id: entryId,
      whoId: fId,
      text: cleanRaw,
      hit: false,
      word: '',
      pts: 0,
      descBonus: 0,
    };
    removeMatchingPending(fId, cleanRaw);
    state.guessFeed.push(entry);
    if (state.guessFeed.length > 40) state.guessFeed = state.guessFeed.slice(-40);
    sound.playMiss();
    broadcastEvent({
      type: 'GUESS_EVENT',
      entry,
      raw: cleanRaw,
      streak: 0,
    });
    renderGuessFeed($('#guess-feed'), true);
  }

  function handleBuzzer() {
    if (state.phase !== 'playing') return;
    state.buzzedCount += 1;
    state.timeLeft = Math.max(0, state.timeLeft - 5);
    sound.playBuzzer();
    const boardEl = $('#word-board');
    if (boardEl) {
      boardEl.classList.remove('shake');
      void boardEl.offsetWidth;
      boardEl.classList.add('shake');
    }
    spawnFloatChip('🚨 −5s BUZZER!', false);

    if (state.timeLeft <= 0) {
      state.streak = 0;
      enterTurnEnd();
      broadcastEvent({ type: 'FX', fx: 'BUZZER' });
      broadcastState();
      renderAll();
    } else {
      broadcastEvent({
        type: 'BUZZ_EVENT',
        buzzedCount: state.buzzedCount,
        timeLeft: state.timeLeft,
      });
      renderTopBar();
      $('#board-right-stat').textContent = `${getBoardTotals().found}/${getBoardTotals().total} · 🚨${state.buzzedCount}×`;
    }
  }

  function submitGuess(keepFocus = true) {
    const input = $('#guess-input');
    if (!input) return;
    const text = String(input.value || '').trim();
    if (!text) return;
    input.value = '';

    if (isOwner()) {
      handleTypedGuess(myId(), text);
    } else {
      localPendingSeq += 1;
      pendingLocalGuesses.push({ seq: localPendingSeq, text });
      if (pendingLocalGuesses.length > 4) pendingLocalGuesses.shift();
      sound.playClick();
      renderGuessFeed($('#guess-feed'), true);
      bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'GUESS', text });
    }
    if (keepFocus && input.focus) {
      try { input.focus(); } catch {}
    }
  }

  // ================= EVENT BINDINGS =================
  const bindSelect = (sel, key, num = false) => {
    $(sel).addEventListener('change', e => {
      if (!isOwner()) return;
      sound.playClick();
      state.settings[key] = num ? Number(e.target.value) : e.target.value;
      if (key === 'mode') {
        state.scores = state.settings.mode === 'team' ? { t1: 0, t2: 0 } : {};
        if (state.settings.mode === 'team') autoBalanceTeams();
        syncRoster();
      }
      broadcastState();
      renderLobby();
    });
  };
  bindSelect('#opt-rounds', 'totalRounds', true);
  bindSelect('#opt-time', 'turnTime', true);
  bindSelect('#opt-mode', 'mode', false);
  bindSelect('#opt-diff', 'diff', false);
  bindSelect('#opt-typos', 'typos', false);
  bindSelect('#opt-desc-pts', 'descPts', false);

  const joinTeam = team => {
    sound.playClick();
    if (isOwner()) {
      state.teams[myId()] = team;
      broadcastState();
      renderLobby();
    } else {
      state.teams[myId()] = team;
      renderLobby();
      bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'JOIN_TEAM', team });
    }
  };
  $('#btn-join-t1').addEventListener('click', () => joinTeam('t1'));
  $('#btn-join-t2').addEventListener('click', () => joinTeam('t2'));
  $('#btn-auto-balance').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    autoBalanceTeams();
    broadcastState();
    renderLobby();
  });

  $('#btn-start-game').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.ensureCtx();
    sound.playClick();
    deck.resetSession();
    state.matchSeq += 1;
    state.playerOrder = buildFairOrder(localOnlineList(), state.settings.mode);
    state.scores = state.settings.mode === 'team' ? { t1: 0, t2: 0 } : {};
    if (state.settings.mode === 'party') {
      state.playerOrder.forEach(id => (state.scores[id] = 0));
    }
    state.streak = 0;
    state.isFinalTurnDone = false;
    const [firstId, ...rest] = state.playerOrder;

    if (normId(firstId) === myId()) {
      startTurnCountdown(1, firstId, rest);
    } else {
      state.round = 1;
      state.turnInRound = 0;
      state.speakerId = '';
      state.remainingThisRound = [...rest];
      state.nextRound = 1;
      state.nextSpeakerId = normId(firstId);
      state.nextRemaining = [...rest];
      state.phase = 'pre_turn';
      stopLoop();
      broadcastState();
      renderAll();
    }
  });

  $('#guess-form').addEventListener('submit', e => {
    e.preventDefault();
    submitGuess(true);
  });
  $('#btn-guess').addEventListener('pointerdown', e => {
    e.preventDefault();
    submitGuess(true);
  });
  $('#btn-guess').addEventListener('click', e => {
    e.preventDefault();
    submitGuess(true);
  });
  $('#guess-input').addEventListener('keydown', e => {
    const k = e.key || '';
    if (k === 'Enter' || k === 'Send' || k === 'Go' || e.keyCode === 13) {
      e.preventDefault();
      submitGuess(true);
    }
  });

  const reactBar = $('#react-bar');
  if (reactBar) {
    REACTIONS.forEach(em => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'react-btn';
      btn.textContent = em;
      btn.addEventListener('click', () => {
        sound.playClick();
        spawnFloatChip(em, true);
        broadcastEvent({ type: 'REACT', emoji: em }, true);
      });
      reactBar.appendChild(btn);
    });
  }

  $('#btn-buzzer').addEventListener('click', () => {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    if (amSpeaker) return;
    if (isOwner()) handleBuzzer();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'BUZZER' });
  });

  $('#btn-toggle-guesses').addEventListener('click', () => {
    showAllGuesses = !showAllGuesses;
    renderTurnEnd();
  });

  $('#btn-end-game').addEventListener('click', () => {
    if (!isOwner()) return;
    goToVictory();
  });

  const triggerMyTurn = () => {
    sound.ensureCtx();
    sound.playClick();
    if (state.isFinalTurnDone) {
      if (isOwner()) goToVictory();
      return;
    }
    const nextIsMe = normId(state.nextSpeakerId) === myId();
    if (!nextIsMe) return;
    if (isOwner()) launchQueuedTurn();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'START_MY_TURN' });
  };
  $('#btn-next-now').addEventListener('click', triggerMyTurn);
  $('#btn-preturn-start').addEventListener('click', triggerMyTurn);

  function pickDescriberCleanly(pickedId) {
    const target = normId(pickedId);
    if (!target) return;
    if (state.phase === 'turn_end' || state.phase === 'pre_turn') {
      const cleaned = (state.nextRemaining || []).filter(id => normId(id) !== target);
      state.nextSpeakerId = target;
      state.nextRemaining = cleaned;
      broadcastState();
      renderAll();
    } else {
      const cleaned = (state.remainingThisRound || []).filter(id => normId(id) !== target);
      startTurnCountdown(state.round, target, cleaned);
    }
  }

  function skipCurrentOrNext() {
    if (state.phase === 'turn_end' || state.phase === 'pre_turn') {
      const slot = computeNextSlot(state.nextRound, state.nextRemaining);
      if (slot.isDone) {
        state.isFinalTurnDone = true;
        state.nextSpeakerId = '';
        state.nextRemaining = [];
        state.finalTimer = FINAL_VICTORY_WAIT;
        broadcastState();
        renderAll();
        beginLoop();
      } else {
        state.nextRound = slot.nextRound;
        state.nextSpeakerId = slot.nextSpeakerId;
        state.nextRemaining = slot.nextRemaining;
        spawnFloatChip('⏭ Skipped to next player', false);
        broadcastEvent({ type: 'TOAST', msg: '⏭ Skipped to next player' });
        broadcastState();
        renderAll();
      }
    } else {
      const slot = computeNextSlot(state.round, state.remainingThisRound);
      if (slot.isDone) goToVictory();
      else startTurnCountdown(slot.nextRound, slot.nextSpeakerId, slot.nextRemaining);
    }
  }

  function openDescriberPicker() {
    const list = $('#picker-list');
    list.innerHTML = '';

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'picker-row picker-skip';
    skipBtn.textContent = '⏭ Skip to next player in auto order';
    skipBtn.addEventListener('click', () => {
      $('#modal-picker').classList.add('hidden');
      list.innerHTML = '';
      skipCurrentOrNext();
    });
    list.appendChild(skipBtn);

    localOnlineList().forEach(id => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      renderProfileChip(ident, id, 24, '120px');
      const tag = document.createElement('span');
      tag.className = 'muted-small';
      tag.textContent =
        state.settings.mode === 'team'
          ? state.teams[id] === 't2'
            ? 'T2 · Pick →'
            : 'T1 · Pick →'
          : 'Pick →';
      btn.append(ident, tag);
      btn.addEventListener('click', () => {
        $('#modal-picker').classList.add('hidden');
        list.innerHTML = '';
        pickDescriberCleanly(id);
      });
      list.appendChild(btn);
    });
    $('#modal-picker').classList.remove('hidden');
  }

  $('#btn-change-describer').addEventListener('click', () => { if (isOwner()) openDescriberPicker(); });
  $('#btn-change-live').addEventListener('click', () => { if (isOwner()) openDescriberPicker(); });
  $('#btn-preturn-change').addEventListener('click', () => { if (isOwner()) openDescriberPicker(); });
  $('#btn-close-picker').addEventListener('click', () => {
    $('#modal-picker').classList.add('hidden');
    clearContainer('#picker-list');
  });

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    stopLoop();
    state.phase = 'lobby';
    pendingLocalGuesses = [];
    renderedFeedElMap.clear();
    const gf = $('#guess-feed');
    if (gf) gf.innerHTML = '';
    renderedBoardKey = '';
    broadcastState();
    renderAll();
  });

  $('#btn-sound').addEventListener('click', () => {
    const muted = sound.toggleUserMute();
    $('#btn-sound').textContent = muted ? '🔇' : '🔊';
    if (!muted) sound.playClick();
  });
  $('#btn-menu').addEventListener('click', () => {
    menuOpen = true;
    renderDebugInfo();
    $('#modal-menu').classList.remove('hidden');
  });
  $('#btn-close-menu').addEventListener('click', () => {
    menuOpen = false;
    $('#modal-menu').classList.add('hidden');
  });
  $('#btn-back-lobby').addEventListener('click', () => {
    if (!isOwner()) return;
    stopLoop();
    state.phase = 'lobby';
    menuOpen = false;
    $('#modal-menu').classList.add('hidden');
    broadcastState();
    renderAll();
  });
  $('#btn-reset-history').addEventListener('click', () => {
    deck.resetAllHistory();
    sound.playClick();
    spawnFloatChip('♻ Word history reset!', false);
    renderDebugInfo();
  });

  $('#btn-open-custom').addEventListener('click', () => $('#modal-custom').classList.remove('hidden'));
  $('#btn-close-custom').addEventListener('click', () => $('#modal-custom').classList.add('hidden'));
  $('#btn-clear-custom').addEventListener('click', () => {
    $('#custom-words-input').value = '';
    deck.setCustomCards([]);
    state.customCount = 0;
    $('#custom-count').textContent = '0';
  });
  $('#btn-save-custom').addEventListener('click', () => {
    const lines = $('#custom-words-input')
      .value.split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    const parsed = lines
      .map(line => {
        const [word, fStr] = line.split('|');
        return {
          word: String(word || '').trim().toUpperCase(),
          category: 'CUSTOM',
          forbidden: String(fStr || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean),
          diff: 'custom',
        };
      })
      .filter(c => c.word);
    deck.setCustomCards(parsed);
    state.customCount = parsed.length;
    $('#custom-count').textContent = String(parsed.length);
    $('#modal-custom').classList.add('hidden');
    broadcastState();
  });

  // ================= FREE4TALK BRIDGE =================
  window.addEventListener('free4talk:me', e => {
    const d = e.detail.data || {};
    me = { id: normId(d.id), role: normRole(d.role) };
    if (isOwner()) knownOwnerId = myId();
    syncRoster();
    if (isOwner()) broadcastState();
    renderAll();
  });

  window.addEventListener('free4talk:participant-list', e => {
    rawParticipants = dedupeParticipants(e.detail.data);
    syncRoster();
    if (isOwner()) broadcastState();
    renderAll();
  });

  window.addEventListener('free4talk:display-mode', e => {
    sound.setMinimized(e.detail.data === 'MINIMIZED');
  });

  window.addEventListener('free4talk:message', e => {
    const { from, data } = e.detail;
    const fId = normId(from);
    if (!data || typeof data !== 'object') return;

    if (data.type === 'STATE_SYNC' && !isOwner()) {
      if (fId) knownOwnerId = fId;
      const prevTurn = state.turnSeq;
      state = data.state;
      if (state.turnSeq !== prevTurn) {
        pendingLocalGuesses = [];
        renderedFeedElMap.clear();
        const gf = $('#guess-feed');
        if (gf) gf.innerHTML = '';
        renderedBoardKey = '';
        lastHitNameId = '';
        clearContainer('#last-hit-name');
      }
      renderAll();
    } else if (data.type === 'TICK' && !isOwner()) {
      if (data.phase === state.phase) {
        state.timeLeft = data.timeLeft;
        state.countdown = data.countdown;
        state.finalTimer = data.finalTimer;
        renderTopBar();
        if (state.phase === 'countdown') renderPreTurnOrCountdown();
        if (state.phase === 'turn_end' && state.isFinalTurnDone) {
          $('#next-status-line').innerHTML = `<span class="status-dot online"></span>Showing winner in <strong>${state.finalTimer}s</strong>…`;
          const fill = $('#auto-progress-fill');
          if (fill) {
            fill.style.width = `${Math.max(0, Math.min(100, (state.finalTimer / FINAL_VICTORY_WAIT) * 100))}%`;
          }
        }
      }
    } else if (data.type === 'GUESS_EVENT' && !isOwner()) {
      applyGuessDelta(data);
    } else if (data.type === 'BUZZ_EVENT' && !isOwner()) {
      state.buzzedCount = data.buzzedCount;
      state.timeLeft = data.timeLeft;
      sound.playBuzzer();
      const boardEl = $('#word-board');
      if (boardEl) {
        boardEl.classList.remove('shake');
        void boardEl.offsetWidth;
        boardEl.classList.add('shake');
      }
      spawnFloatChip('🚨 −5s BUZZER!', false);
      renderTopBar();
      $('#board-right-stat').textContent = `${getBoardTotals().found}/${getBoardTotals().total} · 🚨${state.buzzedCount}×`;
    } else if (data.type === 'SYNC_REQ' && isOwner()) {
      broadcastState();
    } else if (data.type === 'FX') {
      if (data.fx === 'COUNTDOWN') sound.playCountdown(data.step);
      if (data.fx === 'HIT') sound.playHit(data.streak || 1);
      if (data.fx === 'MISS') sound.playMiss();
      if (data.fx === 'ROUND_END') sound.playRoundEnd();
      if (data.fx === 'BUZZER') {
        sound.playBuzzer();
        spawnFloatChip('🚨 −5s BUZZER!', false);
      }
    } else if (data.type === 'TOAST' && data.msg) {
      spawnFloatChip(data.msg, false);
    } else if (data.type === 'REACT' && data.emoji) {
      spawnFloatChip(data.emoji, true);
    } else if (data.type === 'ACTION' && isOwner()) {
      if (
        (data.action === 'START_MY_TURN' || data.action === 'START_NOW') &&
        (state.phase === 'turn_end' || state.phase === 'pre_turn') &&
        fId === normId(state.nextSpeakerId)
      ) {
        launchQueuedTurn();
      }
      if (data.action === 'GUESS' && data.text) handleTypedGuess(fId, data.text);
      if (data.action === 'BUZZER' && fId !== normId(state.speakerId)) handleBuzzer();
      if (data.action === 'JOIN_TEAM') {
        state.teams[fId] = data.team === 't2' ? 't2' : 't1';
        broadcastState();
        renderLobby();
      }
    }
  });

  window.addEventListener('free4talk:ready', () => {
    if (!isOwner()) bridge.sendTcp(ownerIds(), { type: 'SYNC_REQ' });
    renderAll();
  });

  bridge.sendReady();
})();
