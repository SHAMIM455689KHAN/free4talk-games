/**
 * BuzzWord Cipher v3.3 — 16-Word Board + "Start my turn" Button + Host Plays + Mobile Submit Fix
 *
 * Key updates in v3.3:
 * - Next describer clicks "Start my turn →" -> 3-2-1 countdown -> describe 16 words!
 *   (Everyone else sees "Waiting for them to click Start my turn…"; offline players auto-skip.)
 * - Host (OWNER) is ALWAYS included as a regular player in turn order & starts Turn 1,
 *   even if Free4Talk omits OWNER from PARTICIPANT_LIST!
 * - Mobile Guess submit fixed: pointerdown + click + submit + Enter/Send/keyCode 13,
 *   16px input (no iOS zoom), touch-action: manipulation, and cached DOM grids so 1s timer ticks
 *   never swallow taps under your finger!
 * - 100% Free4Talk compliant (no auth, no ads, no tracking, profile iframes, mute when MINIMIZED).
 */
(function () {
  const APP_VERSION = 'v3.4';
  const BOARD_SIZE = 16;
  const COUNTDOWN_SECONDS = 3;
  const FINAL_VICTORY_WAIT = 5; // gentle auto-advance ONLY after the very last round
  const RING_CIRC = 2 * Math.PI * 17; // 106.8
  const REACTIONS = ['😂', '🔥', '💀', '👏', '😱', '🏆'];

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

  function formatClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  }

  const $ = sel => document.querySelector(sel);
  const showScreen = name => {
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    const target = $(`#screen-${name}`);
    if (target) target.classList.add('active');
  };

  let me = { id: '', role: 'GUEST' };
  let rawParticipants = [];
  let knownOwnerId = '';
  let loopHandle = null;
  let lastVictorySeq = -1;
  let focusedIdx = -1;
  let showAllGuesses = false;

  let state = {
    phase: 'lobby', // 'lobby' | 'countdown' | 'playing' | 'turn_end' | 'victory'
    turnSeq: 0,
    victorySeq: 0,
    settings: {
      totalRounds: 3, // full rounds: EVERY player (including Host!) describes once per round
      turnTime: 90,
      mode: 'party', // 'party' (Individual) | 'team' (Two teams)
      diff: 'normal', // easy | normal | hard | extreme | mixed
      typos: 'allowed', // allowed | exact
      descPts: 'half', // half | off
    },
    teams: {}, // { [id]: 't1' | 't2' }
    scores: {}, // { [id]: number } or { t1: number, t2: number }
    roundDeltas: {},
    playerOrder: [], // ALWAYS includes Host + every player!
    onlineSnapshot: [], // AUTHORITATIVE online list from OWNER
    round: 1,
    turnInRound: 0,
    speakerId: '',
    nextSpeakerId: '',
    nextRound: 1,
    nextTurnInRound: 0,
    isFinalTurnDone: false,
    countdown: COUNTDOWN_SECONDS,
    finalTimer: FINAL_VICTORY_WAIT,
    timeLeft: 90,
    board: [],
    guessFeed: [],
    buzzedCount: 0,
    customCount: 0,
    streak: 0,
  };

  const isOwner = () => normRole(me.role) === 'OWNER';
  const myId = () => normId(me.id);

  /**
   * Always includes `me` when `myId()` is known, so Host (and any client) can NEVER
   * accidentally vanish from the roster or lose their turn even if Free4Talk omits them!
   */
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

  function broadcastEvent(payload) {
    bridge.sendTcp(otherIds(), payload);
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
      }
    });

    if (isOwner()) {
      state.onlineSnapshot = localOnlineList();
      // If we are waiting on turn_end and the queued next describer just disconnected,
      // auto-advance the queue pointer to the next online player so nobody gets stuck!
      if (state.phase === 'turn_end' && !state.isFinalTurnDone) {
        const nxt = normId(state.nextSpeakerId);
        if (nxt && online.size > 0 && !online.has(nxt)) {
          const fallback = findNextOnlineSlot(state.nextRound, state.nextTurnInRound);
          if (fallback.isDone) {
            state.isFinalTurnDone = true;
            state.nextSpeakerId = '';
            state.finalTimer = FINAL_VICTORY_WAIT;
          } else {
            state.nextRound = fallback.nextRound;
            state.nextTurnInRound = fallback.nextIdx;
            state.nextSpeakerId = fallback.nextSpeakerId;
            spawnFloatChip('⏭ Auto-skipped offline player', false);
            broadcastEvent({ type: 'TOAST', msg: '⏭ Auto-skipped offline player' });
          }
        }
      }
    }
  }

  /**
   * Builds the strict serial turn order — Host (OWNER) is ALWAYS included as a regular player
   * and placed at #1 so Turn 1 starts smoothly when Host clicks "Start game →"!
   */
  function buildPlayerOrder() {
    const ids = localOnlineList();
    const hId = myId();
    // Place Host at index 0 for Turn 1; everyone else follows in strict serial order!
    const ordered = hId && ids.includes(hId) ? [hId, ...ids.filter(id => id !== hId)] : [...ids];

    if (state.settings.mode !== 'team') return ordered;

    const hostTeam = state.teams[hId] || 't1';
    const otherTeam = hostTeam === 't1' ? 't2' : 't1';
    const first = ordered.filter(id => (state.teams[id] || 't1') === hostTeam);
    const second = ordered.filter(id => (state.teams[id] || 't1') === otherTeam);
    const out = [];
    const maxLen = Math.max(first.length, second.length);
    for (let i = 0; i < maxLen; i++) {
      if (first[i]) out.push(first[i]);
      if (second[i]) out.push(second[i]);
    }
    return out;
  }

  function renderProfileChip(container, id, size = 28) {
    const safeId = normId(id);
    if (!container || !safeId) return;
    const sig = `${safeId}:${size}`;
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
    nm.appendChild(
      bridge.createClientIframe('name', safeId, {
        fontSize: '13px',
        fontWeight: '700',
        color: '#f8fafc',
        width: '120px',
        height: '18px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      })
    );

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
    const dbg = $('#debug-info');
    if (!dbg) return;
    const info = bridge.getDebugInfo();
    const { found, total } = getBoardTotals();
    dbg.textContent = [
      `Build: ${APP_VERSION} (${info.isIframe ? 'Free4Talk iframe' : 'Standalone preview'})`,
      `Role: ${me.role} | My ID: ${myId() || '(none)'}`,
      `Mode: ${state.settings.mode} | Online (${onlineList().length}): ${onlineList().join(', ') || '(empty)'}`,
      `Raw PARTICIPANT_LIST (${rawParticipants.length}): ${rawParticipants.map(p => `${p.id}[${p.role[0]}]`).join(', ') || '(empty)'}`,
      `Order: [${(state.playerOrder || []).join(' → ')}]`,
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
        countdown: `Round ${state.round}/${state.settings.totalRounds} · Turn ${state.turnInRound + 1}`,
        turn_end: state.isFinalTurnDone
          ? `Final round done · Results in ${state.finalTimer}s`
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

  function renderLobby() {
    const list = getEffectiveParticipants();
    // Show Host first in the lobby order so Turn Order matches exactly what plays!
    const hId = ownerIds()[0] || (isOwner() ? myId() : '');
    const displayList = hId
      ? [...list.filter(p => p.id === hId), ...list.filter(p => p.id !== hId)]
      : list;

    const isTeam = state.settings.mode === 'team';
    $('#player-count-pill').textContent = `${displayList.length}/16`;
    $('#lobby-solo-box').classList.toggle('hidden', isTeam);
    $('#lobby-teams-box').classList.toggle('hidden', !isTeam);
    $('#host-badge-note').textContent = isOwner() ? `Host · ${APP_VERSION}` : `Guest · ${APP_VERSION}`;
    $('#deck-stats').textContent = `${deck.getTotalCount().toLocaleString()}+ unique words · 16-word board · zero repeats`;

    const buildRow = (p, idx) => {
      const row = document.createElement('div');
      row.className = 'player-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      const num = document.createElement('span');
      num.className = 'turn-order-num';
      num.textContent = String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, p.id, 30);
      ident.append(num, prof);
      row.appendChild(ident);

      const tags = document.createElement('div');
      tags.style.display = 'flex';
      tags.style.gap = '6px';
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
      return row;
    };

    let teamReady = true;
    if (!isTeam) {
      const listEl = $('#lobby-players');
      listEl.innerHTML = '';
      displayList.forEach((p, idx) => listEl.appendChild(buildRow(p, idx)));
    } else {
      const t1 = displayList.filter(p => (state.teams[p.id] || 't1') === 't1');
      const t2 = displayList.filter(p => state.teams[p.id] === 't2');
      $('#t1-count').textContent = `${t1.length}/8`;
      $('#t2-count').textContent = `${t2.length}/8`;
      const l1 = $('#team-1-list');
      const l2 = $('#team-2-list');
      l1.innerHTML = '';
      l2.innerHTML = '';
      t1.forEach((p, idx) => l1.appendChild(buildRow(p, idx)));
      t2.forEach((p, idx) => l2.appendChild(buildRow(p, idx)));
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
        : `${state.settings.totalRounds} full ${state.settings.totalRounds === 1 ? 'round' : 'rounds'} × ${n} players (incl. Host!) = ${totalTurns} turns!`;

    const canStart = isOwner() && n >= 1 && (!isTeam || teamReady);
    $('#btn-start-game').disabled = !canStart;
    if (!isOwner()) {
      $('#start-helper').textContent = 'Waiting for the host to start…';
    } else if (isTeam && !teamReady) {
      $('#start-helper').textContent = 'Each team needs at least 2 players (use Individual for 2–3 players).';
    } else {
      $('#start-helper').textContent = 'Host plays Turn #1 — then every player clicks "Start my turn" in order!';
    }
  }

  function renderTurnStrip() {
    const strip = $('#turn-order-strip');
    if (!strip) return;
    const online = onlineSet();
    const hash = JSON.stringify({
      order: state.playerOrder,
      online: [...online],
      turnInRound: state.turnInRound,
      speakerId: state.speakerId,
      round: state.round,
      phase: state.phase,
    });
    if (strip.dataset.hash === hash) return;
    strip.dataset.hash = hash;
    strip.innerHTML = '';

    state.playerOrder.forEach((id, idx) => {
      const isOff = online.size > 0 && !online.has(id);
      const done = idx < state.turnInRound || (state.phase === 'turn_end' && idx <= state.turnInRound);
      const now = id === normId(state.speakerId) && state.phase !== 'turn_end';
      const chip = document.createElement('div');
      chip.className = `q-chip ${now ? 'now' : ''} ${done ? 'done' : ''} ${isOff ? 'offline' : ''}`;
      const lbl = document.createElement('span');
      lbl.textContent = now ? `🎤 #${idx + 1}` : isOff ? `• #${idx + 1}` : `#${idx + 1}`;
      const av = document.createElement('div');
      av.className = 'q-av';
      av.appendChild(bridge.createClientIframe('avatar', id, { width: '18px', height: '18px' }));
      chip.append(lbl, av);
      strip.appendChild(chip);
    });
  }

  function renderCountdown() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const isTeam = state.settings.mode === 'team';
    const isOppTeam =
      isTeam && (state.teams[myId()] || 't1') !== (state.teams[normId(state.speakerId)] || 't1');

    if (amSpeaker) {
      $('#countdown-kicker').textContent = '🎤 YOUR TURN — GET READY TO DESCRIBE';
      $('#countdown-sub').textContent = 'Your 16-word board appears in a moment! Describe in any order.';
    } else if (isOppTeam) {
      $('#countdown-kicker').textContent = '🚨 OTHER TEAM — WATCH & BUZZ';
      $('#countdown-sub').textContent = 'Watch their 16 words & hit Buzzer (−5s) on any forbidden word!';
    } else {
      $('#countdown-kicker').textContent = '👂 GET READY TO GUESS';
      $('#countdown-sub').textContent = 'Listen on voice chat & guess words from the 16-word board in any order!';
    }
    $('#countdown-num').textContent = String(Math.max(1, state.countdown));
    const spk = $('#countdown-speaker-chip');
    spk.classList.toggle('hidden', !state.speakerId);
    if (state.speakerId) renderProfileChip(spk, state.speakerId, 28);
  }

  function renderSideScores() {
    const el = $('#side-scores');
    const online = onlineSet();
    const hash = JSON.stringify({
      mode: state.settings.mode,
      scores: state.scores,
      speakerId: normId(state.speakerId),
      order: allKnownIds(),
      online: [...online],
    });
    if (el.dataset.hash === hash) return;
    el.dataset.hash = hash;
    el.innerHTML = '';

    if (state.settings.mode === 'team') {
      const spkTeam = state.teams[normId(state.speakerId)] || 't1';
      [
        ['t1', 'Team 1', '#1cb8ff'],
        ['t2', 'Team 2', '#fb7185'],
      ].forEach(([key, label, color]) => {
        const row = document.createElement('div');
        row.className = `score-row ${spkTeam === key ? 'active-speaker-row' : ''}`;
        const nm = document.createElement('span');
        nm.style.color = color;
        nm.style.fontWeight = '700';
        nm.textContent = spkTeam === key ? `🎤 ${label}` : label;
        const num = document.createElement('span');
        num.className = 'score-num';
        num.textContent = String(state.scores[key] || 0);
        row.append(nm, num);
        el.appendChild(row);
      });
      return;
    }

    allKnownIds().forEach((id, idx) => {
      const isActive = id === normId(state.speakerId);
      const isOff = online.size > 0 && !online.has(id);
      const row = document.createElement('div');
      row.className = `score-row ${isActive ? 'active-speaker-row' : ''} ${isOff ? 'is-offline' : ''}`;
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      const badge = document.createElement('span');
      badge.className = 'turn-order-num sm';
      badge.textContent = isActive ? '🎤' : String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, id, 22);
      ident.append(badge, prof);

      const right = document.createElement('div');
      right.className = 'score-right';
      if (isOff) {
        const dot = document.createElement('span');
        dot.className = 'status-dot offline';
        dot.title = 'Offline';
        right.appendChild(dot);
      }
      const num = document.createElement('span');
      num.className = 'score-num';
      num.textContent = String(state.scores[id] || 0);
      right.appendChild(num);

      row.append(ident, right);
      el.appendChild(row);
    });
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

  // Cached by hash so 1s timer ticks NEVER destroy DOM nodes or swallow mobile taps!
  function renderBoard(canSeeBoard) {
    const grid = $('#word-board');
    if (!grid) return;

    const hash = JSON.stringify({
      canSeeBoard,
      focusedIdx: canSeeBoard ? focusedIdx : -1,
      board: (state.board || []).map(c => [c.word, c.pts, c.solved, c.wasCorrected, c.typedRaw]),
    });
    if (grid.dataset.hash === hash) return;
    grid.dataset.hash = hash;
    grid.innerHTML = '';

    (state.board || []).forEach((card, idx) => {
      const tile = document.createElement('div');
      const isFocused = canSeeBoard && !card.solved && idx === focusedIdx;
      const tierClass = card.pts >= 50 ? 'tier-insane' : card.pts >= 30 ? 'tier-gold' : '';

      if (card.solved) {
        tile.className = 'cipher-tile solved';
        const pts = document.createElement('span');
        pts.className = 'tile-pts';
        pts.textContent = `+${card.pts}`;
        const word = document.createElement('span');
        word.className = 'tile-word';
        word.textContent = card.word;
        const sub = document.createElement('span');
        sub.className = 'tile-sub';
        sub.textContent = card.wasCorrected ? `✓ fixed "${card.typedRaw}"` : '✓ found';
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
        tile.addEventListener('click', () => {
          focusedIdx = idx;
          renderBoard(true);
          renderForbiddenStrip(true);
        });
      } else {
        tile.className = `cipher-tile mystery ${tierClass}`;
        const pts = document.createElement('span');
        pts.className = 'tile-pts';
        pts.textContent = String(card.pts);
        const q = document.createElement('span');
        q.textContent = '?';
        tile.append(pts, q);
      }

      grid.appendChild(tile);
    });
  }

  function renderGuessFeed(targetEl = $('#guess-feed')) {
    if (!targetEl) return;
    const feed = Array.isArray(state.guessFeed) ? state.guessFeed : [];
    const hash = JSON.stringify(feed);
    if (targetEl.dataset.hash === hash) return;
    targetEl.dataset.hash = hash;
    targetEl.innerHTML = '';

    feed.slice(-18).forEach(item => {
      const row = document.createElement('div');
      row.className = `feed-row ${item.hit ? 'hit' : 'miss'}`;
      const left = document.createElement('span');
      if (item.hit) {
        left.textContent = String(item.text || '');
      } else {
        const who = document.createElement('span');
        who.className = 'feed-who';
        who.textContent = normId(item.whoId) === myId() ? 'You' : 'Guess';
        left.append(who, document.createTextNode(String(item.text || '')));
      }
      row.appendChild(left);

      if (item.hit) {
        const right = document.createElement('span');
        right.className = 'feed-pts';
        right.textContent =
          item.descBonus > 0 ? `+${item.pts} · Desc +${item.descBonus}` : `+${item.pts}`;
        row.appendChild(right);
      }
      targetEl.appendChild(row);
    });
    targetEl.scrollTop = targetEl.scrollHeight;
  }

  function renderGame() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const isTeam = state.settings.mode === 'team';
    const isOppTeam =
      isTeam && (state.teams[myId()] || 't1') !== (state.teams[normId(state.speakerId)] || 't1');
    const canSeeBoard = amSpeaker || isOppTeam;
    const canGuess = !amSpeaker && !isOppTeam;
    const { found, total } = getBoardTotals();

    $('#role-banner').className = `role-banner ${amSpeaker ? 'speaker' : 'guesser'}`;
    $('#role-banner').textContent = amSpeaker
      ? '🎤 YOU ARE DESCRIBING — Explain any of the 16 words in any order! Tap a word to view its forbidden list.'
      : isOppTeam
      ? '🚨 WATCH & BUZZ — Hit Buzzer (−5s) if the other team says any forbidden word!'
      : '👂 YOU ARE GUESSING — Listen on voice chat & type any word on the board (typos OK)!';

    $('#board-right-stat').textContent =
      state.buzzedCount > 0
        ? `${found}/${total} found · 🚨 ${state.buzzedCount}×`
        : `${found}/${total} found`;

    renderTurnStrip();
    renderForbiddenStrip(canSeeBoard);
    renderBoard(canSeeBoard);
    renderSideScores();
    renderGuessFeed($('#guess-feed'));

    $('#guess-form').classList.toggle('hidden', !canGuess);
    $('#btn-buzzer').classList.toggle('hidden', amSpeaker);
    $('#btn-change-live').classList.toggle('hidden', !isOwner() || onlineList().length < 2);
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
      renderProfileChip(prof, id, 24);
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

    $('#turn-end-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} · TURN ${state.turnInRound + 1} OF ${Math.max(1, state.playerOrder.length)} COMPLETE`;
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
        pb.textContent = `🚨 ${state.buzzedCount}× buzzer`;
        pills.appendChild(pb);
      }
    }

    // Cached 4x4 WORDS THIS ROUND grid
    $('#sum-words-meta').textContent = `${found} found · ${missed} missed`;
    const grid = $('#sum-words-grid');
    const gridHash = JSON.stringify((state.board || []).map(c => [c.word, c.pts, c.solved]));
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
        m.textContent = c.solved ? `✓ +${c.pts}` : `missed · ${c.pts}`;
        tile.append(w, m);
        grid.appendChild(tile);
      });
    }

    const guessCount = (state.guessFeed || []).length;
    $('#btn-toggle-guesses').textContent = showAllGuesses
      ? `Hide guesses (${guessCount})`
      : `Show everyone's guesses (${guessCount})`;
    $('#sum-all-guesses').classList.toggle('hidden', !showAllGuesses);
    if (showAllGuesses) renderGuessFeed($('#sum-all-guesses'));

    // Next-up Ready Card: WAITS for next describer to click "Start my turn →" -> 3-2-1 countdown!
    const isDone = Boolean(state.isFinalTurnDone);
    const nextAv = $('#next-turn-avatar');
    if (!isDone && state.nextSpeakerId) {
      nextAv.classList.remove('hidden');
      renderProfileChip(nextAv, state.nextSpeakerId, 30);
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
        const pct = Math.max(0, Math.min(100, (state.finalTimer / FINAL_VICTORY_WAIT) * 100));
        fill.style.width = `${pct}%`;
      }
      $('#btn-next-now').classList.toggle('hidden', !isOwner());
      $('#btn-next-now').disabled = !isOwner();
      $('#btn-next-now').textContent = 'Show winner now →';
    } else if (nextIsMe) {
      $('#next-turn-meta').textContent = `Your turn · Round ${state.nextRound} of ${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'You describe next';
      $('#next-status-line').className = 'next-status-line ready-me';
      $('#next-status-line').innerHTML = '<span class="status-dot online"></span>Everyone is waiting for you — tap to start 3-2-1!';
      $('#btn-next-now').classList.remove('hidden');
      $('#btn-next-now').disabled = false;
      $('#btn-next-now').textContent = 'Start my turn →';
    } else {
      $('#next-turn-meta').textContent = `Up next · Round ${state.nextRound} of ${state.settings.totalRounds}`;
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
    } else if (state.phase === 'countdown') {
      showScreen('countdown');
      renderCountdown();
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
    setTimeout(() => chip.remove(), 1450);
  }

  function stopLoop() {
    if (loopHandle) {
      clearInterval(loopHandle);
      loopHandle = null;
    }
  }

  function findNextOnlineSlot(startRound, startTurnIdx) {
    const order = state.playerOrder.length > 0 ? state.playerOrder : localOnlineList();
    const online = new Set(localOnlineList());
    if (order.length === 0) return { isDone: true };

    let r = startRound;
    let ti = startTurnIdx;
    const maxSteps = Math.max(2, order.length * state.settings.totalRounds + 2);

    for (let s = 0; s < maxSteps; s++) {
      ti += 1;
      if (ti >= order.length) {
        ti = 0;
        r += 1;
      }
      if (r > state.settings.totalRounds) {
        return { isDone: true, nextRound: r, nextIdx: ti, nextSpeakerId: '' };
      }
      const cand = normId(order[ti]);
      if (online.size === 0 || online.has(cand)) {
        return { isDone: false, nextRound: r, nextIdx: ti, nextSpeakerId: cand };
      }
    }
    return { isDone: true, nextRound: r, nextIdx: ti, nextSpeakerId: '' };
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
          broadcastState();
          renderAll();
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
        }
        broadcastState();
        renderAll();
      } else if (state.phase === 'turn_end' && state.isFinalTurnDone) {
        // Only auto-advance to Victory screen after the final round!
        // Normal turns WAIT for the next describer to click "Start my turn →"!
        state.finalTimer -= 1;
        if (state.finalTimer <= 0) {
          goToVictory();
        } else {
          broadcastState();
          renderAll();
        }
      }
    }, 1000);
  }

  function startTurnCountdown(roundNum, turnIdxNum, speakerId) {
    state.turnSeq += 1;
    state.round = roundNum;
    state.turnInRound = turnIdxNum;
    state.speakerId = normId(speakerId);
    state.board = deck.dealBoard(state.settings.diff, BOARD_SIZE).map(c => ({
      word: c.word,
      category: c.category,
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
      const fallback = findNextOnlineSlot(state.nextRound, state.nextTurnInRound);
      if (fallback.isDone) {
        goToVictory();
        return;
      }
      state.nextRound = fallback.nextRound;
      state.nextTurnInRound = fallback.nextIdx;
      state.nextSpeakerId = fallback.nextSpeakerId;
      spawnFloatChip('⏭ Auto-skipped offline player', false);
      broadcastEvent({ type: 'TOAST', msg: '⏭ Auto-skipped offline player' });
    }
    startTurnCountdown(state.nextRound, state.nextTurnInRound, state.nextSpeakerId);
  }

  function enterTurnEnd() {
    const next = findNextOnlineSlot(state.round, state.turnInRound);
    state.isFinalTurnDone = next.isDone;
    state.nextRound = next.nextRound || state.round;
    state.nextTurnInRound = next.nextIdx || 0;
    state.nextSpeakerId = next.nextSpeakerId || '';
    state.finalTimer = FINAL_VICTORY_WAIT;
    state.phase = 'turn_end';
    showAllGuesses = false;
    sound.playRoundEnd();
    if (state.isFinalTurnDone) beginLoop();
    else stopLoop(); // WAIT calmly for the next describer to click "Start my turn →"!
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

    const allowTypos = state.settings.typos === 'allowed';
    let bestIdx = -1;
    let bestCorrected = false;

    for (let i = 0; i < state.board.length; i++) {
      const c = state.board[i];
      if (c.solved) continue;
      const { matched, corrected } = checkGuessMatch(rawText, c.word, allowTypos);
      if (matched) {
        bestIdx = i;
        bestCorrected = corrected;
        if (!corrected) break;
      }
    }

    if (bestIdx >= 0) {
      const card = state.board[bestIdx];
      card.solved = true;
      card.byId = fId;
      card.typedRaw = rawText.trim();
      card.wasCorrected = bestCorrected;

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
      sound.playHit(state.streak);
      state.guessFeed.push({
        whoId: fId,
        text: bestCorrected
          ? `✓ ${card.word} (fixed "${rawText.trim()}")`
          : `✓ ${card.word}!`,
        hit: true,
        word: card.word,
        pts,
        descBonus,
      });

      const chipMsg = bestCorrected
        ? `🎉 "${rawText.trim()}" → ${card.word} (+${pts})`
        : `✓ ${card.word} (+${pts})`;
      spawnFloatChip(chipMsg, false);
      broadcastEvent({ type: 'TOAST', msg: chipMsg });
      broadcastEvent({ type: 'FX', fx: 'HIT', streak: state.streak });

      if (state.board.every(c => c.solved)) {
        window.AwardsEngine.launchConfetti(1800);
        enterTurnEnd();
      }
      broadcastState();
      renderAll();
      return;
    }

    sound.playMiss();
    state.streak = 0;
    state.guessFeed.push({
      whoId: fId,
      text: rawText.trim(),
      hit: false,
      word: '',
      pts: 0,
      descBonus: 0,
    });
    if (state.guessFeed.length > 40) state.guessFeed = state.guessFeed.slice(-40);
    broadcastEvent({ type: 'FX', fx: 'MISS' });
    broadcastState();
    renderAll();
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
    broadcastEvent({ type: 'FX', fx: 'BUZZER' });

    if (state.timeLeft <= 0) {
      state.streak = 0;
      enterTurnEnd();
    }
    broadcastState();
    renderAll();
  }

  // Mobile-safe single submit: clearing input.value immediately prevents double-send across
  // pointerdown + click + submit on Android/iOS/Free4Talk APK!
  function submitGuess(keepFocus = true) {
    const input = $('#guess-input');
    if (!input) return;
    const text = String(input.value || '').trim();
    if (!text) return;
    input.value = '';
    if (isOwner()) handleTypedGuess(myId(), text);
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'GUESS', text });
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
      bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'JOIN_TEAM', team });
    }
  };
  $('#btn-join-t1').addEventListener('click', () => joinTeam('t1'));
  $('#btn-join-t2').addEventListener('click', () => joinTeam('t2'));

  $('#btn-start-game').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.ensureCtx();
    sound.playClick();
    deck.resetSession();
    state.playerOrder = buildPlayerOrder();
    state.scores = state.settings.mode === 'team' ? { t1: 0, t2: 0 } : {};
    if (state.settings.mode === 'party') {
      state.playerOrder.forEach(id => (state.scores[id] = 0));
    }
    state.streak = 0;
    state.isFinalTurnDone = false;
    startTurnCountdown(1, 0, state.playerOrder[0] || myId());
  });

  // Rock-solid mobile + desktop guess submit bindings
  $('#guess-form').addEventListener('submit', e => {
    e.preventDefault();
    submitGuess(true);
  });
  $('#btn-guess').addEventListener('pointerdown', e => {
    // Prevent input blur / virtual keyboard collapse from swallowing the tap on phones!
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
        broadcastEvent({ type: 'REACT', emoji: em });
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

  // "Start my turn →" button clicked by the next describer (triggers 3-2-1 countdown!)
  $('#btn-next-now').addEventListener('click', () => {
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
  });

  function openDescriberPicker() {
    const list = $('#picker-list');
    list.innerHTML = '';
    localOnlineList().forEach(id => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      renderProfileChip(ident, id, 26);
      const tag = document.createElement('span');
      tag.className = 'muted-small';
      tag.textContent = 'Pick →';
      btn.append(ident, tag);
      btn.addEventListener('click', () => {
        $('#modal-picker').classList.add('hidden');
        if (state.phase === 'turn_end') {
          state.nextSpeakerId = id;
          broadcastState();
          renderTurnEnd();
        } else {
          startTurnCountdown(state.round, state.turnInRound, id);
        }
      });
      list.appendChild(btn);
    });
    $('#modal-picker').classList.remove('hidden');
  }

  $('#btn-change-describer').addEventListener('click', () => {
    if (!isOwner()) return;
    openDescriberPicker();
  });
  $('#btn-change-live').addEventListener('click', () => {
    if (!isOwner()) return;
    openDescriberPicker();
  });
  $('#btn-close-picker').addEventListener('click', () => {
    $('#modal-picker').classList.add('hidden');
  });

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    stopLoop();
    state.phase = 'lobby';
    broadcastState();
    renderAll();
  });

  $('#btn-sound').addEventListener('click', () => {
    const muted = sound.toggleUserMute();
    $('#btn-sound').textContent = muted ? '🔇' : '🔊';
    if (!muted) sound.playClick();
  });
  $('#btn-menu').addEventListener('click', () => {
    renderDebugInfo();
    $('#modal-menu').classList.remove('hidden');
  });
  $('#btn-close-menu').addEventListener('click', () => $('#modal-menu').classList.add('hidden'));
  $('#btn-back-lobby').addEventListener('click', () => {
    if (!isOwner()) return;
    stopLoop();
    state.phase = 'lobby';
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
      state = data.state;
      renderAll();
    } else if (data.type === 'SYNC_REQ' && isOwner()) {
      broadcastState();
    } else if (data.type === 'FX') {
      if (data.fx === 'COUNTDOWN') sound.playCountdown(data.step);
      if (data.fx === 'HIT') sound.playHit(data.streak || 1);
      if (data.fx === 'MISS') sound.playMiss();
      if (data.fx === 'ROUND_END') sound.playRoundEnd();
      if (data.fx === 'BUZZER') {
        sound.playBuzzer();
        const boardEl = $('#word-board');
        if (boardEl) {
          boardEl.classList.remove('shake');
          void boardEl.offsetWidth;
          boardEl.classList.add('shake');
        }
        spawnFloatChip('🚨 −5s BUZZER!', false);
      }
    } else if (data.type === 'TOAST' && data.msg) {
      spawnFloatChip(data.msg, false);
    } else if (data.type === 'REACT' && data.emoji) {
      spawnFloatChip(data.emoji, true);
    } else if (data.type === 'ACTION' && isOwner()) {
      if (
        (data.action === 'START_MY_TURN' || data.action === 'START_NOW') &&
        state.phase === 'turn_end' &&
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
