/**
 * BuzzWord Cipher v2.4 - Explicit Round Queue (Zero Repeat Describers),
 * Guest-Owned Turn Controls, Strict Complexity-Scored Boards & Free4Talk Compliance.
 */
(function () {
  const APP_VERSION = 'v2.5';
  const bridge = window.Free4TalkBridge();
  const sound = new window.SoundFX();
  const deck = new window.WordDeck();

  const BOARD_SIZE = 16;
  const RING_CIRC = 2 * Math.PI * 17; // 106.8
  const REACTIONS = ['😂', '🔥', '💀', '👏', '😱', '🏆'];

  const normId = id => {
    if (id && typeof id === 'object') {
      return String(id.id === undefined || id.id === null ? '' : id.id).trim();
    }
    return String(id === undefined || id === null ? '' : id).trim();
  };
  const normRole = role => (String(role || '').trim().toUpperCase() === 'OWNER' ? 'OWNER' : 'GUEST');

  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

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
  let participants = [];
  let knownOwnerId = '';
  let timerHandle = null;
  let countdownHandle = null;
  let lastVictorySeq = -1;

  // Explicit pre-built roundQueue of length === settings.totalRounds!
  // Example (Individual, 4p, 4r): [p3, p1, p4, p2] -> every player describes EXACTLY ONCE.
  // Example (Individual, 4p, 2r): [p4, p2]         -> 2 random distinct players describe.
  // Example (Individual, 2p, 4r): [p2, p1, p2, p1] -> strict alternation, zero repeats back-to-back!
  // Example (Team 2v2, 4r):       [t1a, t2b, t1b, t2a] -> strict team alternation, every player once!
  let state = {
    phase: 'lobby', // 'lobby' | 'preturn' | 'countdown' | 'playing' | 'round_end' | 'victory'
    turnSeq: 0,
    victorySeq: 0,
    settings: {
      totalRounds: 4,
      roundTime: 90,
      diff: 'normal', // easy | normal | hard | extreme | mixed
      mode: 'party', // party (individual) | team (two teams)
      typos: 'allowed', // allowed | exact
      descPts: 'half', // half | off
    },
    teams: {}, // { [id]: 't1' | 't2' }
    scores: {}, // { [id]: number } or { t1: number, t2: number }
    roundScores: {},
    roundQueue: [], // length = totalRounds, index (round - 1) is the describer for that round
    round: 1, // 1..totalRounds
    speakerId: '',
    nextSpeakerId: '',
    countdown: 3,
    timeLeft: 90,
    streak: 0,
    board: [],
    guessFeed: [],
    roundTotalPts: 0,
    customCount: 0,
    buzzedCount: 0,
  };

  const isOwner = () => normRole(me.role) === 'OWNER';
  const myId = () => normId(me.id);
  const onlineList = () => participants.map(p => p.id).filter(Boolean);
  const onlineSet = () => new Set(onlineList());
  const otherIds = () => onlineList().filter(id => id !== myId());
  const ownerIds = () => {
    const owners = participants.filter(p => p.role === 'OWNER').map(p => p.id);
    if (owners.length > 0) return owners;
    if (knownOwnerId && knownOwnerId !== myId()) return [knownOwnerId];
    return otherIds();
  };

  function getDescribedCountMap() {
    const map = {};
    onlineList().forEach(id => (map[id] = 0));
    const endIdx =
      state.phase === 'round_end' || state.phase === 'victory'
        ? state.round
        : Math.max(0, state.round - 1);
    (state.roundQueue || []).slice(0, endIdx).forEach(id => {
      const k = normId(id);
      if (k) map[k] = (map[k] || 0) + 1;
    });
    return map;
  }

  function buildRoundQueue(totalRounds, onlineIds, mode, teamsMap) {
    const ids = [...onlineIds].filter(Boolean);
    if (ids.length === 0) return [];
    const queue = [];

    if (mode === 'team') {
      const t1Base = ids.filter(id => (teamsMap[id] || 't1') === 't1');
      const t2Base = ids.filter(id => teamsMap[id] === 't2');
      let t1Bag = shuffle(t1Base);
      let t2Bag = shuffle(t2Base);
      let turnTeam = Math.random() < 0.5 ? 't1' : 't2';
      let lastT1 = '';
      let lastT2 = '';

      for (let i = 0; i < totalRounds; i++) {
        if (turnTeam === 't1' && t1Base.length > 0) {
          if (t1Bag.length === 0) {
            t1Bag = shuffle(t1Base);
            if (t1Bag.length > 1 && t1Bag[0] === lastT1) {
              [t1Bag[0], t1Bag[t1Bag.length - 1]] = [t1Bag[t1Bag.length - 1], t1Bag[0]];
            }
          }
          const pick = t1Bag.shift();
          lastT1 = pick;
          queue.push(pick);
        } else if (t2Base.length > 0) {
          if (t2Bag.length === 0) {
            t2Bag = shuffle(t2Base);
            if (t2Bag.length > 1 && t2Bag[0] === lastT2) {
              [t2Bag[0], t2Bag[t2Bag.length - 1]] = [t2Bag[t2Bag.length - 1], t2Bag[0]];
            }
          }
          const pick = t2Bag.shift();
          lastT2 = pick;
          queue.push(pick);
        } else if (t1Base.length > 0) {
          queue.push(t1Base[i % t1Base.length]);
        }
        turnTeam = turnTeam === 't1' ? 't2' : 't1';
      }
      return queue;
    }

    // Individual mode: shuffle-bag guarantees:
    // - If totalRounds <= players: ALL distinct random players!
    // - If totalRounds == players: EVERY player exactly once!
    // - If totalRounds > players: cycles of fresh shuffles, NEVER same player back-to-back!
    let bag = [];
    for (let i = 0; i < totalRounds; i++) {
      if (bag.length === 0) {
        bag = shuffle(ids);
        if (bag.length > 1 && queue.length > 0 && bag[0] === queue[queue.length - 1]) {
          [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
        }
      }
      queue.push(bag.shift());
    }
    return queue;
  }

  function pickReplacementDescriber(currentId, slotIdx) {
    const online = onlineList();
    if (online.length === 0) return myId();
    const cur = normId(currentId);
    const prev = slotIdx > 0 ? normId(state.roundQueue[slotIdx - 1]) : '';
    const counts = getDescribedCountMap();

    // Always prefer someone different from currentId AND previous round's speaker
    let candidates = online.filter(id => id !== cur);
    if (candidates.length === 0) return cur;

    if (state.settings.mode === 'team') {
      const desiredTeam = prev ? ((state.teams[prev] || 't1') === 't1' ? 't2' : 't1') : '';
      if (desiredTeam) {
        const sameTeam = candidates.filter(id => (state.teams[id] || 't1') === desiredTeam);
        if (sameTeam.length > 0) candidates = sameTeam;
      }
    }

    const notPrev = candidates.filter(id => id !== prev);
    if (notPrev.length > 0) candidates = notPrev;

    const minTurns = Math.min(...candidates.map(id => counts[id] || 0));
    const fairest = candidates.filter(id => (counts[id] || 0) === minTurns);
    return shuffle(fairest)[0];
  }

  function broadcastState() {
    if (!isOwner()) return;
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
    const online = onlineSet();
    participants.forEach((p, idx) => {
      const id = p.id;
      if (p.role === 'OWNER') knownOwnerId = id;
      if (!state.teams[id]) {
        const t1Count = Object.entries(state.teams).filter(([k, v]) => v === 't1' && online.has(k)).length;
        const t2Count = Object.entries(state.teams).filter(([k, v]) => v === 't2' && online.has(k)).length;
        state.teams[id] = t1Count <= t2Count ? 't1' : 't2';
        if (participants.length === 2 && idx === 1 && state.teams[participants[0].id] === 't1') {
          state.teams[id] = 't2';
        }
      }
      if (state.settings.mode === 'party' && state.scores[id] === undefined) {
        state.scores[id] = 0;
      }
    });
  }

  function formatRoundsExplain(nPlayers, nRounds, isTeam) {
    if (nPlayers <= 1) return 'Solo preview · invite friends into this Free4Talk room!';
    if (isTeam) {
      return `${nPlayers} players · ${nRounds} ${nRounds === 1 ? 'round' : 'rounds'} → teams alternate turns fairly`;
    }
    if (nRounds === nPlayers) {
      return `${nPlayers} players · ${nRounds} rounds → every player describes exactly once (random order)`;
    }
    if (nRounds < nPlayers) {
      return `${nPlayers} players · ${nRounds} ${nRounds === 1 ? 'round' : 'rounds'} → ${nRounds} random distinct ${nRounds === 1 ? 'player describes' : 'players describe'}`;
    }
    const lo = Math.floor(nRounds / nPlayers);
    const hi = Math.ceil(nRounds / nPlayers);
    return `${nPlayers} players · ${nRounds} rounds → each player describes ${lo === hi ? lo : `${lo}–${hi}`} times (no back-to-back repeats)`;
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
        width: '115px',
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
      const t = state.teams[myId()] || 't1';
      return state.scores[t] || 0;
    }
    return state.scores[myId()] || 0;
  }

  function renderDebugInfo() {
    const dbg = $('#debug-info');
    if (!dbg) return;
    const info = bridge.getDebugInfo();
    dbg.textContent = [
      `Build: ${APP_VERSION} (${info.isIframe ? 'Free4Talk iframe' : 'Standalone preview'})`,
      `Role: ${me.role} | My ID: ${myId() || '(none)'}`,
      `Online (${participants.length}): ${participants.map(p => `${p.id}[${p.role[0]}]`).join(', ') || '(empty)'}`,
      `Phase: ${state.phase} | R${state.round}/${state.settings.totalRounds}`,
      `Speaker: ${state.speakerId || '-'} | Next: ${state.nextSpeakerId || '-'}`,
      `Queue: [${(state.roundQueue || []).join(' → ')}]`,
      `Origin: ${info.lastEventOrigin || info.parentOrigin} | LastCmd: ${info.lastCmd || '-'} | Msg S/R: ${info.sentMsgs}/${info.recvMsgs}`,
    ].join('\n');
  }

  function renderTopBar() {
    const isActive = state.phase === 'playing';
    $('#top-lobby-label').classList.toggle('hidden', isActive);
    $('#top-timer-strip').classList.toggle('hidden', !isActive);

    if (!isActive) {
      const labels = {
        lobby: `Lobby · ${participants.length} ${participants.length === 1 ? 'player' : 'players'}`,
        preturn: `Round ${state.round} of ${state.settings.totalRounds}`,
        countdown: `Round ${state.round} starting…`,
        round_end: `Round ${state.round}/${state.settings.totalRounds} done`,
        victory: 'Match complete',
      };
      $('#top-lobby-label').textContent = labels[state.phase] || 'BuzzWord Cipher';
      return;
    }

    $('#hud-clock').textContent = formatClock(state.timeLeft);
    $('#hud-round-text').textContent = `Round ${state.round}/${state.settings.totalRounds}`;
    $('#hud-my-score').innerHTML = `You <strong>${getMyScore()}</strong>`;

    const pct = Math.max(0, Math.min(1, state.timeLeft / Math.max(1, state.settings.roundTime)));
    const fg = $('#ring-fg');
    if (fg) fg.style.strokeDashoffset = String(RING_CIRC * (1 - pct));
    $('#ring-timer').classList.toggle('urgent', state.timeLeft <= 10);
  }

  function renderLobby() {
    const isTeam = state.settings.mode === 'team';
    $('#player-count-pill').textContent = `${participants.length}/16`;
    $('#lobby-solo-box').classList.toggle('hidden', isTeam);
    $('#lobby-teams-box').classList.toggle('hidden', !isTeam);
    $('#host-badge-note').textContent = isOwner() ? `Host · ${APP_VERSION}` : `Guest · ${APP_VERSION}`;

    const buildRow = (p, idx) => {
      const id = p.id;
      const row = document.createElement('div');
      row.className = 'player-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      const orderNum = document.createElement('span');
      orderNum.className = 'turn-order-num';
      orderNum.textContent = String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, id, 30);
      ident.append(orderNum, prof);
      row.appendChild(ident);

      const tags = document.createElement('div');
      tags.style.display = 'flex';
      tags.style.gap = '6px';
      if (p.role === 'OWNER') {
        const badge = document.createElement('span');
        badge.className = 'host-tag';
        badge.textContent = 'HOST';
        tags.appendChild(badge);
      }
      if (id === myId()) {
        const you = document.createElement('span');
        you.className = 'you-tag';
        you.textContent = 'YOU';
        tags.appendChild(you);
      }
      row.appendChild(tags);
      return row;
    };

    let teamReady = true;
    if (!isTeam) {
      const list = $('#lobby-players');
      list.innerHTML = '';
      participants.forEach((p, idx) => list.appendChild(buildRow(p, idx)));
    } else {
      const t1 = participants.filter(p => (state.teams[p.id] || 't1') === 't1');
      const t2 = participants.filter(p => state.teams[p.id] === 't2');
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
    $('#opt-time').value = String(state.settings.roundTime);
    $('#opt-diff').value = state.settings.diff;
    $('#opt-mode').value = state.settings.mode;
    $('#opt-typos').value = state.settings.typos;
    $('#opt-desc-pts').value = state.settings.descPts;
    $('#custom-count').textContent = String(state.customCount || 0);

    [
      '#opt-rounds',
      '#opt-time',
      '#opt-diff',
      '#opt-mode',
      '#opt-typos',
      '#opt-desc-pts',
      '#btn-open-custom',
    ].forEach(sel => {
      const el = $(sel);
      if (el) el.disabled = !isOwner();
    });

    const diffLabel = {
      easy: 'Easy words · varied 10 / 20 / 30 pts · zero repeats.',
      normal: 'Normal words · varied 10 / 20 / 30 pts · zero repeats.',
      hard: 'Hard words · varied 20 / 30 / 40 / 50 pts · zero repeats.',
      extreme: 'Extreme words · varied 30 / 40 / 50 pts · zero repeats.',
      mixed: 'All levels mixed · 10–50 pts · zero repeats.',
    };
    $('#settings-summary').textContent = diffLabel[state.settings.diff] || '';

    const canStart = isOwner() && participants.length >= 1 && (!isTeam || teamReady);
    $('#btn-start-game').disabled = !canStart;
    if (!isOwner()) {
      $('#start-helper').textContent = 'Waiting for the host to start…';
    } else if (isTeam && !teamReady) {
      $('#start-helper').textContent =
        'Each team needs at least 2 players. Use Individual mode for 2–3 players.';
    } else {
      $('#start-helper').textContent = formatRoundsExplain(
        participants.length,
        state.settings.totalRounds,
        isTeam
      );
    }
  }

  function renderPreturn() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const isTeam = state.settings.mode === 'team';
    const isOppTeam =
      isTeam && (state.teams[myId()] || 't1') !== (state.teams[normId(state.speakerId)] || 't1');
    const spkOnline = onlineSet().has(normId(state.speakerId));

    $('#preturn-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} · ${state.settings.roundTime} SEC`;

    if (amSpeaker) {
      $('#preturn-title').textContent = "You're describing! 🎤";
      $('#preturn-sub').textContent =
        'Click Start my turn to reveal all 16 words. Describe them without saying the word itself!';
    } else if (isOppTeam) {
      $('#preturn-title').textContent = 'Watch & Buzz! 🚨';
      $('#preturn-sub').textContent =
        'The other team is describing. You see all 16 words — hit Buzzer (−5s) if they slip!';
    } else {
      $('#preturn-title').textContent = 'Get ready to guess! 👂';
      $('#preturn-sub').textContent = spkOnline
        ? 'Waiting for the describer to click Start my turn.'
        : 'Describer seems offline — Host can pass or change describer.';
    }

    const spkChip = $('#preturn-speaker-chip');
    spkChip.classList.toggle('hidden', !state.speakerId);
    if (state.speakerId) renderProfileChip(spkChip, state.speakerId, 28);

    // Every player owns their own turn. The host cannot start another player's turn.
    const beginBtn = $('#btn-begin-turn');
    beginBtn.classList.toggle('hidden', !amSpeaker);
    beginBtn.disabled = !amSpeaker;
    beginBtn.className = 'btn-cta narrow';
    beginBtn.textContent = 'Start my turn →';

    $('#preturn-wait').classList.toggle('hidden', amSpeaker);
    $('#btn-pass-preturn').classList.toggle('hidden', !amSpeaker || participants.length < 2);
    const chgPre = $('#btn-change-preturn');
    if (chgPre) chgPre.classList.add('hidden');
  }

  function renderCountdown() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const isTeam = state.settings.mode === 'team';
    const isOppTeam =
      isTeam && (state.teams[myId()] || 't1') !== (state.teams[normId(state.speakerId)] || 't1');

    const kicker = $('#countdown-kicker');
    const sub = $('#countdown-sub');
    if (amSpeaker) {
      kicker.textContent = 'GET READY TO DESCRIBE 🎤';
      sub.textContent = 'Your 16 unique words appear in a moment!';
    } else if (isOppTeam) {
      kicker.textContent = 'GET READY TO WATCH & BUZZ 🚨';
      sub.textContent = 'Watch the board and catch forbidden slips!';
    } else {
      kicker.textContent = 'GET READY TO GUESS 👂';
      sub.textContent = 'Listen on voice chat & get ready to type!';
    }
    $('#countdown-num').textContent = String(Math.max(1, state.countdown));
  }

  function renderTurnQueueStrip() {
    const strip = $('#turn-queue-strip');
    if (!strip) return;
    const queue = Array.isArray(state.roundQueue) ? state.roundQueue : [];
    const hash = JSON.stringify({ queue, round: state.round, phase: state.phase });
    if (strip.dataset.hash === hash) return;
    strip.dataset.hash = hash;
    strip.innerHTML = '';

    queue.forEach((id, idx) => {
      const rNum = idx + 1;
      const done = rNum < state.round || (rNum === state.round && state.phase === 'round_end');
      const now = rNum === state.round && state.phase !== 'round_end';
      const chip = document.createElement('div');
      chip.className = `q-chip ${now ? 'now' : ''} ${done ? 'done' : ''}`;
      const lbl = document.createElement('span');
      lbl.className = 'q-num';
      lbl.textContent = `R${rNum}`;
      const av = document.createElement('div');
      av.className = 'q-av';
      av.appendChild(
        bridge.createClientIframe('avatar', id, { width: '18px', height: '18px' })
      );
      chip.append(lbl, av);
      strip.appendChild(chip);
    });
  }

  function renderSideScores() {
    const el = $('#side-scores');
    const counts = getDescribedCountMap();
    const hash = JSON.stringify({
      mode: state.settings.mode,
      scores: state.scores,
      speakerId: normId(state.speakerId),
      counts,
      ids: participants.map(p => p.id),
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
        const nameSpan = document.createElement('span');
        nameSpan.style.color = color;
        nameSpan.style.fontWeight = '700';
        nameSpan.textContent = spkTeam === key ? `🎤 ${label}` : label;
        const numSpan = document.createElement('span');
        numSpan.className = 'score-num';
        numSpan.textContent = String(state.scores[key] || 0);
        row.append(nameSpan, numSpan);
        el.appendChild(row);
      });
      return;
    }

    const sorted = [...participants].sort(
      (a, b) => (state.scores[b.id] || 0) - (state.scores[a.id] || 0)
    );
    sorted.forEach(p => {
      const id = p.id;
      const isActive = id === normId(state.speakerId);
      const turns = counts[id] || 0;
      const row = document.createElement('div');
      row.className = `score-row ${isActive ? 'active-speaker-row' : ''}`;
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      const badge = document.createElement('span');
      badge.className = 'turn-order-num sm';
      badge.textContent = isActive ? '🎤' : `${turns}×`;
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, id, 22);
      ident.append(badge, prof);

      const num = document.createElement('span');
      num.className = 'score-num';
      num.textContent = String(state.scores[id] || 0);
      row.append(ident, num);
      el.appendChild(row);
    });
  }

  function renderGuessFeed(targetEl = $('#guess-feed')) {
    if (!targetEl) return;
    const feed = Array.isArray(state.guessFeed) ? state.guessFeed : [];
    const hash = JSON.stringify(feed);
    if (targetEl.dataset.hash === hash) return;
    targetEl.dataset.hash = hash;
    targetEl.innerHTML = '';

    feed.slice(-15).forEach(item => {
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
    const canSeeWords = amSpeaker || isOppTeam;
    const canGuess = !amSpeaker && !isOppTeam;

    const solvedCount = state.board.filter(c => c.solved).length;
    const leftCount = Math.max(0, state.board.length - solvedCount);

    $('#board-role-label').textContent = amSpeaker
      ? '🎤 YOU describe any word (tap to highlight — does NOT mark solved)'
      : isOppTeam
      ? '🚨 Watch for forbidden slips & hit Buzzer (−5s)!'
      : '👂 Listen & guess any word on the board!';
    $('#board-right-stat').textContent = amSpeaker
      ? `+${state.roundTotalPts} so far`
      : `${leftCount} / ${state.board.length} left`;

    $('#guess-form').classList.toggle('hidden', !canGuess);
    $('#btn-buzzer').classList.toggle('hidden', amSpeaker);
    $('#btn-pass-turn').classList.toggle('hidden', !amSpeaker || participants.length < 2);
    $('#btn-end-game').classList.toggle('hidden', !isOwner());
    $('#feed-turn-label').textContent =
      state.guessFeed.length === 0
        ? 'Guesses will appear here'
        : `Round ${state.round} · Live guesses`;

    renderTurnQueueStrip();
    renderSideScores();
    renderGuessFeed($('#guess-feed'));

    const boardEl = $('#word-board');
    const boardHash = JSON.stringify({
      turnSeq: state.turnSeq,
      canSeeWords,
      amSpeaker,
      cards: state.board.map(c => `${c.word}:${c.solved}:${c.pts}:${c.typedRaw || ''}`),
    });
    if (boardEl.dataset.hash === boardHash) return;
    boardEl.dataset.hash = boardHash;
    boardEl.innerHTML = '';

    state.board.forEach(card => {
      const tile = document.createElement('div');
      const isGold = card.pts >= 30 && card.pts < 50;
      const isInsane = card.pts >= 50;
      if (!canSeeWords && !card.solved) {
        tile.className = 'cipher-tile mystery';
        tile.textContent = '?';
      } else {
        tile.className = `cipher-tile ${isInsane ? 'tier-insane' : isGold ? 'tier-gold' : ''} ${
          card.solved ? 'solved' : ''
        } ${amSpeaker && !card.solved ? 'describer-tile' : ''}`;

        const pts = document.createElement('span');
        pts.className = 'tile-pts';
        pts.textContent = String(card.pts);
        tile.appendChild(pts);

        const w = document.createElement('div');
        w.className = 'tile-word';
        w.textContent = card.word;
        tile.appendChild(w);

        if (card.solved) {
          const sub = document.createElement('div');
          sub.className = 'tile-sub';
          sub.textContent = card.wasCorrected ? `Fixed: ${card.typedRaw}` : `✓ +${card.pts}`;
          tile.appendChild(sub);
        } else if (amSpeaker) {
          tile.title = 'Click to highlight while explaining';
          tile.addEventListener('click', () => {
            sound.playClick();
            tile.classList.toggle('focus-highlight');
          });
        }
      }
      boardEl.appendChild(tile);
    });
  }

  function renderLeaderboard(targetEl) {
    targetEl.innerHTML = '';
    if (state.settings.mode === 'team') {
      const rows = [
        { label: 'Team 1', key: 't1', color: '#1cb8ff' },
        { label: 'Team 2', key: 't2', color: '#fb7185' },
      ].sort((a, b) => (state.scores[b.key] || 0) - (state.scores[a.key] || 0));

      rows.forEach((r, idx) => {
        const el = document.createElement('div');
        el.className = `lb-row ${idx === 0 ? 'first' : ''}`;
        const left = document.createElement('div');
        left.className = 'player-ident';
        const rank = document.createElement('span');
        rank.className = 'lb-rank';
        rank.textContent = idx === 0 ? '🥇' : '🥈';
        const label = document.createElement('strong');
        label.style.color = r.color;
        label.textContent = r.label;
        left.append(rank, label);

        const right = document.createElement('div');
        right.className = 'lb-right';
        const delta = state.roundScores[r.key] || 0;
        if (delta > 0) {
          const dEl = document.createElement('span');
          dEl.className = 'lb-delta';
          dEl.textContent = `+${delta}`;
          right.appendChild(dEl);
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

    const sorted = [...participants].sort(
      (a, b) => (state.scores[b.id] || 0) - (state.scores[a.id] || 0)
    );
    sorted.forEach((p, idx) => {
      const id = p.id;
      const el = document.createElement('div');
      el.className = `lb-row ${idx === 0 ? 'first' : ''}`;
      const left = document.createElement('div');
      left.className = 'player-ident';
      const rank = document.createElement('span');
      rank.className = 'lb-rank';
      rank.textContent = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, id, 24);
      left.append(rank, prof);

      const right = document.createElement('div');
      right.className = 'lb-right';
      const delta = state.roundScores[id] || 0;
      if (delta > 0) {
        const dEl = document.createElement('span');
        dEl.className = 'lb-delta';
        dEl.textContent = `+${delta}`;
        right.appendChild(dEl);
      }
      const tot = document.createElement('span');
      tot.className = 'lb-total';
      tot.textContent = String(state.scores[id] || 0);
      right.appendChild(tot);

      el.append(left, right);
      targetEl.appendChild(el);
    });
  }

  function enterRoundEnd() {
    clearTimers();
    state.phase = 'round_end';

    if (state.round >= state.settings.totalRounds) {
      state.nextSpeakerId = '';
    } else {
      // Read next describer strictly from pre-built roundQueue!
      const nextIdx = state.round; // 0-indexed slot for (round + 1)
      let nextId = normId(state.roundQueue[nextIdx]);
      if (!nextId || !onlineSet().has(nextId)) {
        nextId = pickReplacementDescriber(state.speakerId, nextIdx);
        state.roundQueue[nextIdx] = nextId;
      }
      state.nextSpeakerId = nextId;
    }

    sound.playRoundEnd();
    broadcastEvent({ type: 'FX', fx: 'ROUND_END' });
  }

  function renderRoundEnd() {
    const found = state.board.filter(c => c.solved).length;
    const missed = state.board.length - found;
    $('#sum-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} COMPLETE`;
    $('#sum-total-pts').textContent = `+${state.roundTotalPts}`;
    $('#sum-found-sub').textContent = `${found} of ${state.board.length} words found`;
    $('#sum-words-ratio').textContent = `${found} found · ${missed} missed`;

    const pct = state.board.length > 0 ? Math.round((found / state.board.length) * 100) : 0;
    const pFill = $('#sum-progress-fill');
    if (pFill) pFill.style.width = `${pct}%`;

    const pills = $('#sum-pills');
    pills.innerHTML = '';
    const myDelta =
      state.settings.mode === 'team'
        ? state.roundScores[state.teams[myId()] || 't1'] || 0
        : state.roundScores[myId()] || 0;
    const p1 = document.createElement('span');
    p1.className = 'sum-pill blue';
    p1.textContent = `You +${myDelta}`;
    pills.appendChild(p1);

    const descBonus = state.roundScores[normId(state.speakerId)] || 0;
    if (descBonus > 0 && state.settings.mode === 'party') {
      const p2 = document.createElement('span');
      p2.className = 'sum-pill gold';
      p2.textContent = `Describer +${descBonus}`;
      pills.appendChild(p2);
    }

    const isLast = !state.nextSpeakerId || state.round >= state.settings.totalRounds;
    const nextRoundNum = state.round + 1;
    const online = onlineSet();
    const nextIsOnline = !isLast && online.has(normId(state.nextSpeakerId));
    const nextIsMe = !isLast && normId(state.nextSpeakerId) === myId();

    const nextAv = $('#next-turn-avatar');
    if (!isLast && state.nextSpeakerId) {
      nextAv.classList.remove('hidden');
      renderProfileChip(nextAv, state.nextSpeakerId, 28);
    } else {
      nextAv.classList.add('hidden');
      nextAv.innerHTML = '';
      nextAv.dataset.profileSig = '';
    }

    const statusLine = $('#next-status-line');
    const changeBtn = $('#btn-change-describer');
    const passBtn = $('#btn-pass-summary');
    const goBtn = $('#btn-next-turn');
    const forceBtn = $('#btn-force-next');

    changeBtn.classList.add('hidden');
    passBtn.classList.toggle('hidden', isLast || !nextIsMe || participants.length < 2);
    if (forceBtn) forceBtn.classList.add('hidden');

    if (isLast) {
      $('#next-turn-meta').textContent = 'All rounds finished';
      $('#next-turn-who').textContent = 'Final results ready!';
      statusLine.className = 'next-status-line';
      statusLine.innerHTML = '<span class="status-dot online"></span>Ready to crown the champion';
      goBtn.className = 'btn-cta slim';
      goBtn.textContent = 'See winner →';
      goBtn.disabled = !isOwner();
    } else if (!nextIsOnline) {
      $('#next-turn-meta').textContent = `Up next · round ${nextRoundNum} of ${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'Player is offline';
      statusLine.className = 'next-status-line offline';
      statusLine.innerHTML =
        '<span class="status-dot offline"></span>Choose someone else to describe.';
      goBtn.className = 'btn-cta slim';
      goBtn.textContent = 'Choose a new describer';
      goBtn.disabled = !isOwner();
    } else if (nextIsMe) {
      // EXACT GuessTaboo match: ONLY the next describer gets the glowing cyan Start round button!
      $('#next-turn-meta').textContent = `Your turn · round ${nextRoundNum} of ${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'You describe next';
      statusLine.className = 'next-status-line';
      statusLine.innerHTML = '<span class="status-dot wait"></span>Everyone is waiting for you';
      goBtn.className = 'btn-cta slim';
      goBtn.textContent = `Start round ${nextRoundNum} →`;
      goBtn.disabled = false;
    } else {
      $('#next-turn-meta').textContent = `Up next · round ${nextRoundNum} of ${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'Describes next';
      statusLine.className = 'next-status-line';
      statusLine.innerHTML =
        '<span class="status-dot wait"></span>Waiting for describer to click Start';
      goBtn.className = 'btn-pass-turn';
      goBtn.textContent = 'Waiting for describer…';
      goBtn.disabled = true;
    }

    renderLeaderboard($('#sum-leaderboard'));

    const grid = $('#sum-words-grid');
    grid.innerHTML = '';
    state.board.forEach(c => {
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

    $('#btn-toggle-guesses').textContent = `Show everyone's guesses (${state.guessFeed.length})`;
    renderGuessFeed($('#sum-all-guesses'));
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
    renderLeaderboard($('#victory-podium'));
    $('#btn-play-again').disabled = !isOwner();
  }

  function renderAll() {
    renderTopBar();
    renderDebugInfo();
    $('#btn-back-lobby').classList.toggle('hidden', !isOwner() || state.phase === 'lobby');

    if (state.phase === 'lobby') {
      showScreen('lobby');
      renderLobby();
    } else if (state.phase === 'preturn') {
      showScreen('preturn');
      renderPreturn();
    } else if (state.phase === 'countdown') {
      showScreen('countdown');
      renderCountdown();
    } else if (state.phase === 'playing') {
      showScreen('game');
      renderGame();
    } else if (state.phase === 'round_end') {
      showScreen('round-end');
      renderRoundEnd();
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
    if (isEmoji) {
      chip.style.marginLeft = `${Math.round((Math.random() - 0.5) * 140)}px`;
    }
    layer.appendChild(chip);
    setTimeout(() => chip.remove(), 1450);
  }

  function showAwardPopup(award) {
    const ov = $('#award-overlay');
    if (!ov) return;
    $('#award-svg').innerHTML = award.svg;
    $('#award-kicker').textContent = award.kicker;
    $('#award-title').textContent = award.title;
    $('#award-desc').textContent = award.desc;
    ov.classList.remove('hidden');
    sound.playVictory();
    window.AwardsEngine.launchConfetti(2000);
    setTimeout(() => ov.classList.add('hidden'), 2400);
  }

  function clearTimers() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
    if (countdownHandle) {
      clearInterval(countdownHandle);
      countdownHandle = null;
    }
  }

  function goToVictory() {
    clearTimers();
    state.victorySeq += 1;
    state.phase = 'victory';
    broadcastState();
    renderAll();
  }

  function passActiveOrPendingTurn() {
    if (state.phase === 'round_end') {
      const nextIdx = state.round; // 0-indexed slot for (round + 1)
      const replacement = pickReplacementDescriber(state.nextSpeakerId, nextIdx);
      state.nextSpeakerId = replacement;
      if (nextIdx < state.roundQueue.length) {
        state.roundQueue[nextIdx] = replacement;
      }
      spawnFloatChip('⏭ Passed turn!', false);
      broadcastEvent({ type: 'TOAST', msg: '⏭ Passed turn!' });
      broadcastState();
      renderAll();
      return;
    }

    clearTimers();
    const curIdx = Math.max(0, state.round - 1);
    const replacement = pickReplacementDescriber(state.speakerId, curIdx);
    state.turnSeq += 1;
    state.speakerId = replacement;
    if (curIdx < state.roundQueue.length) {
      state.roundQueue[curIdx] = replacement;
    }
    state.board = [];
    state.guessFeed = [];
    state.roundScores = {};
    state.roundTotalPts = 0;
    state.phase = 'preturn';
    spawnFloatChip('⏭ Switched describer!', false);
    broadcastEvent({ type: 'TOAST', msg: '⏭ Switched describer!' });
    broadcastState();
    renderAll();
  }

  function startCountdownAndPlay() {
    clearTimers();
    state.turnSeq += 1;
    state.phase = 'countdown';
    state.countdown = 3;
    state.board = deck.dealBoard(state.settings.diff, BOARD_SIZE);
    sound.playCountdown(3);
    broadcastEvent({ type: 'FX', fx: 'COUNTDOWN', step: 3 });
    broadcastState();
    renderAll();

    countdownHandle = setInterval(() => {
      state.countdown -= 1;
      if (state.countdown > 0) {
        sound.playCountdown(state.countdown);
        broadcastEvent({ type: 'FX', fx: 'COUNTDOWN', step: state.countdown });
        broadcastState();
        renderAll();
      } else {
        clearTimers();
        sound.playCountdown(0);
        broadcastEvent({ type: 'FX', fx: 'COUNTDOWN', step: 0 });
        state.phase = 'playing';
        state.timeLeft = state.settings.roundTime;
        state.streak = 0;
        state.roundScores = {};
        state.roundTotalPts = 0;
        state.guessFeed = [];
        broadcastState();
        renderAll();

        timerHandle = setInterval(() => {
          if (!isOwner() || state.phase !== 'playing') {
            clearTimers();
            return;
          }
          state.timeLeft = Math.max(0, state.timeLeft - 1);
          if (state.timeLeft > 0 && state.timeLeft <= 10) sound.playTick();
          if (state.timeLeft <= 0) {
            enterRoundEnd();
          }
          broadcastState();
          renderAll();
        }, 1000);
      }
    }, 850);
  }

  function solveTile(idx, guesserId = null, rawTyped = null, wasCorrected = false) {
    const card = state.board[idx];
    if (!card || card.solved) return;

    const gId = normId(guesserId);
    const spkId = normId(state.speakerId);

    card.solved = true;
    card.typedRaw = rawTyped;
    card.wasCorrected = wasCorrected;

    const pts = card.pts;
    let descBonus = 0;

    if (state.settings.mode === 'team') {
      const t = state.teams[spkId] || 't1';
      state.scores[t] = (state.scores[t] || 0) + pts;
      state.roundScores[t] = (state.roundScores[t] || 0) + pts;
      state.roundTotalPts += pts;
    } else if (gId && gId !== spkId) {
      state.scores[gId] = (state.scores[gId] || 0) + pts;
      state.roundScores[gId] = (state.roundScores[gId] || 0) + pts;
      state.roundTotalPts += pts;

      if (state.settings.descPts === 'half') {
        descBonus = Math.round(pts * 0.5);
        state.scores[spkId] = (state.scores[spkId] || 0) + descBonus;
        state.roundScores[spkId] = (state.roundScores[spkId] || 0) + descBonus;
        state.roundTotalPts += descBonus;
      }
    }

    state.streak += 1;
    sound.playHit(state.streak);
    broadcastEvent({ type: 'FX', fx: 'HIT', streak: state.streak });

    const chipMsg = rawTyped
      ? wasCorrected
        ? `+${pts} ${card.word} (fixed "${rawTyped}")`
        : `+${pts} ${card.word}`
      : `+${pts} ${card.word}`;
    spawnFloatChip(chipMsg, false);
    broadcastEvent({ type: 'TOAST', msg: chipMsg });

    if (state.streak > 0 && state.streak % 3 === 0) {
      const award = window.AwardsEngine.getRandomStreakAward();
      showAwardPopup(award);
      broadcastEvent({ type: 'AWARD', award });
    }

    state.guessFeed.push({
      whoId: gId || spkId,
      text: wasCorrected
        ? `✓ Found ${card.word} (typed "${rawTyped}")`
        : `✓ Found ${card.word}`,
      hit: true,
      pts,
      descBonus,
    });
    if (state.guessFeed.length > 30) state.guessFeed = state.guessFeed.slice(-30);

    if (state.board.every(c => c.solved)) {
      enterRoundEnd();
    }

    broadcastState();
    renderAll();
  }

  function handleTypedGuess(fromId, rawText) {
    if (state.phase !== 'playing') return;
    const fId = normId(fromId);
    if (!fId || fId === normId(state.speakerId)) return;
    if (
      state.settings.mode === 'team' &&
      (state.teams[fId] || 't1') !== (state.teams[normId(state.speakerId)] || 't1')
    ) {
      return;
    }
    const allowTypos = state.settings.typos === 'allowed';

    for (let i = 0; i < state.board.length; i++) {
      const card = state.board[i];
      if (card.solved) continue;
      const { matched, corrected } = checkGuessMatch(rawText, card.word, allowTypos);
      if (matched) {
        solveTile(i, fId, rawText.trim(), corrected);
        return;
      }
    }

    sound.playMiss();
    state.guessFeed.push({
      whoId: fId,
      text: rawText.trim(),
      hit: false,
      pts: 0,
      descBonus: 0,
    });
    if (state.guessFeed.length > 30) state.guessFeed = state.guessFeed.slice(-30);
    broadcastEvent({ type: 'FX', fx: 'MISS' });
    broadcastState();
    renderAll();
  }

  function handleBuzzer() {
    if (state.phase !== 'playing') return;
    state.streak = 0;
    state.buzzedCount += 1;
    state.timeLeft = Math.max(0, state.timeLeft - 5);
    sound.playBuzzer();
    const board = $('#word-board');
    board.classList.remove('shake');
    void board.offsetWidth;
    board.classList.add('shake');
    spawnFloatChip('🚨 −5s BUZZER!', false);
    broadcastEvent({ type: 'FX', fx: 'BUZZER' });

    if (state.timeLeft <= 0) {
      enterRoundEnd();
    }
    broadcastState();
    renderAll();
  }

  function submitGuess() {
    const input = $('#guess-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    if (isOwner()) handleTypedGuess(myId(), text);
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'GUESS', text });
    input.focus();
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
  bindSelect('#opt-time', 'roundTime', true);
  bindSelect('#opt-diff', 'diff', false);
  bindSelect('#opt-mode', 'mode', false);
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
    state.round = 1;
    state.turnSeq += 1;

    // Group mode: one describing turn per online player, in a shuffled order.
    // Everyone else guesses together; no player gets skipped by a fixed 4-round default.
    state.settings.mode = 'party';
    $('#opt-mode').value = 'party';
    state.settings.totalRounds = Math.max(1, onlineList().length);
    $('#opt-rounds').value = String(state.settings.totalRounds);

    // Build explicit fair roundQueue up front — every online player describes once.
    state.roundQueue = buildRoundQueue(
      state.settings.totalRounds,
      onlineList(),
      state.settings.mode,
      state.teams
    );
    state.speakerId = state.roundQueue[0] || myId();
    state.nextSpeakerId = state.speakerId;

    state.scores = state.settings.mode === 'team' ? { t1: 0, t2: 0 } : {};
    if (state.settings.mode === 'party') {
      onlineList().forEach(id => (state.scores[id] = 0));
    }
    state.board = [];
    state.guessFeed = [];
    state.roundScores = {};
    state.roundTotalPts = 0;
    state.buzzedCount = 0;
    state.phase = 'preturn';
    broadcastState();
    renderAll();
  });

  $('#btn-begin-turn').addEventListener('click', () => {
    sound.ensureCtx();
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    if (!amSpeaker || state.phase !== 'preturn') return;
    if (isOwner()) startCountdownAndPlay();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'START_TURN' });
  });

  const doPassTurn = () => {
    sound.playClick();
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const amNextSpeaker = Boolean(myId() && myId() === normId(state.nextSpeakerId));
    if ((state.phase === 'preturn' || state.phase === 'playing') && amSpeaker) {
      if (isOwner()) passActiveOrPendingTurn();
      else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'PASS_TURN' });
    } else if (state.phase === 'round_end' && amNextSpeaker) {
      if (isOwner()) passActiveOrPendingTurn();
      else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'PASS_TURN' });
    }
  };
  $('#btn-pass-preturn').addEventListener('click', doPassTurn);
  $('#btn-pass-turn').addEventListener('click', doPassTurn);

  $('#guess-form').addEventListener('submit', e => {
    e.preventDefault();
    submitGuess();
  });
  $('#guess-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitGuess();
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
    if (isOwner()) handleBuzzer();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'BUZZER' });
  });

  $('#btn-end-game').addEventListener('click', () => {
    if (!isOwner()) return;
    goToVictory();
  });

  function openDescriberPicker() {
    const list = $('#picker-list');
    list.innerHTML = '';
    const counts = getDescribedCountMap();
    const sorted = [...participants].sort((a, b) => (counts[a.id] || 0) - (counts[b.id] || 0));
    sorted.forEach(p => {
      const id = p.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      renderProfileChip(ident, id, 26);
      const tag = document.createElement('span');
      tag.className = 'muted-small';
      const cnt = counts[id] || 0;
      const teamTxt =
        state.settings.mode === 'team' ? ` · ${(state.teams[id] || 't1') === 't1' ? 'T1' : 'T2'}` : '';
      tag.textContent = `${cnt} ${cnt === 1 ? 'turn' : 'turns'}${teamTxt} →`;
      btn.append(ident, tag);
      btn.addEventListener('click', () => {
        $('#modal-picker').classList.add('hidden');
        if (state.phase === 'round_end') {
          state.nextSpeakerId = id;
          if (state.round < state.roundQueue.length) state.roundQueue[state.round] = id;
          broadcastState();
          renderAll();
        } else {
          state.turnSeq += 1;
          state.speakerId = id;
          const curIdx = Math.max(0, state.round - 1);
          if (curIdx < state.roundQueue.length) state.roundQueue[curIdx] = id;
          state.board = [];
          state.guessFeed = [];
          state.roundScores = {};
          state.roundTotalPts = 0;
          state.phase = 'preturn';
          broadcastState();
          renderAll();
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
  const chgPreBtn = $('#btn-change-preturn');
  if (chgPreBtn) {
    chgPreBtn.addEventListener('click', () => {
      if (!isOwner()) return;
      openDescriberPicker();
    });
  }
  $('#btn-close-picker').addEventListener('click', () => {
    $('#modal-picker').classList.add('hidden');
  });

  $('#btn-pass-summary').addEventListener('click', doPassTurn);

  const advanceToNextRound = () => {
    state.round += 1;
    state.speakerId = normId(state.nextSpeakerId);
    startCountdownAndPlay();
  };

  $('#btn-next-turn').addEventListener('click', () => {
    sound.playClick();
    const isLast = !state.nextSpeakerId || state.round >= state.settings.totalRounds;
    const online = onlineSet();
    const nextIsMe = !isLast && normId(state.nextSpeakerId) === myId();

    if (isLast) {
      if (isOwner()) goToVictory();
      return;
    }
    if (!nextIsMe || !online.has(normId(state.nextSpeakerId))) return;
    if (isOwner()) advanceToNextRound();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'START_NEXT' });
  });

  const forceNextBtn = $('#btn-force-next');
  if (forceNextBtn) {
    forceNextBtn.addEventListener('click', () => {
      if (!isOwner()) return;
      sound.playClick();
      if (!state.nextSpeakerId || state.round >= state.settings.totalRounds) {
        goToVictory();
        return;
      }
      advanceToNextRound();
    });
  }

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    clearTimers();
    state.phase = 'lobby';
    broadcastState();
    renderAll();
  });

  $('#btn-toggle-guesses').addEventListener('click', () => {
    $('#sum-all-guesses').classList.toggle('hidden');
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
    clearTimers();
    state.phase = 'lobby';
    $('#modal-menu').classList.add('hidden');
    broadcastState();
    renderAll();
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
        const [w, hints] = line.split('|');
        return {
          word: (w || '').trim().toUpperCase(),
          category: 'CUSTOM',
          forbidden: (hints || '')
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
    renderAll();
  });

  window.addEventListener('free4talk:participant-list', e => {
    participants = dedupeParticipants(e.detail.data);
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
        const b = $('#word-board');
        b.classList.remove('shake');
        void b.offsetWidth;
        b.classList.add('shake');
        spawnFloatChip('🚨 −5s BUZZER!', false);
      }
    } else if (data.type === 'TOAST' && data.msg) {
      spawnFloatChip(data.msg, false);
    } else if (data.type === 'REACT' && data.emoji) {
      spawnFloatChip(data.emoji, true);
    } else if (data.type === 'AWARD' && data.award) {
      showAwardPopup(data.award);
    } else if (data.type === 'ACTION' && isOwner()) {
      if (data.action === 'START_TURN' && state.phase === 'preturn' && fId === normId(state.speakerId)) {
        startCountdownAndPlay();
      }
      if (data.action === 'START_NEXT') {
        if (
          state.phase === 'round_end' &&
          state.round < state.settings.totalRounds &&
          state.nextSpeakerId &&
          fId === normId(state.nextSpeakerId)
        ) {
          advanceToNextRound();
        }
      }
      if (data.action === 'PASS_TURN') {
        const isPendingNext =
          state.phase === 'round_end' && state.nextSpeakerId && fId === normId(state.nextSpeakerId);
        const isActiveSpk =
          state.phase === 'preturn' && state.speakerId && fId === normId(state.speakerId);
        if (isPendingNext || isActiveSpk) passActiveOrPendingTurn();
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
    // Late joiners ask Host for current state immediately
    if (!isOwner()) {
      bridge.sendTcp(ownerIds(), { type: 'SYNC_REQ' });
    }
    renderAll();
  });

  bridge.sendReady();
})();
