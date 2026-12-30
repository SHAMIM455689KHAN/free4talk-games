/**
 * BuzzWord Act & Guess v3.0 — Option B (Group Guessing)
 *
 * Exact Turn System (ZERO Host Hijacking!):
 * - Host sets `Rounds` (1..10). 1 full Round = EVERY player gets 1 turn in strict serial order!
 *   Example: 3 players, 2 rounds -> 6 turns total (R1: P1→P2→P3, R2: P1→P2→P3).
 *   Example: 2 players, 5 rounds -> 10 turns total (R1: P1→P2, R2: P1→P2, ..., R5: P1→P2).
 * - On each turn:
 *     * The current Describer sees the secret Character + Funny Scenario + Forbidden Words.
 *     * ONLY that Describer can click "Start my turn →" (Host CANNOT start another online player's turn!).
 *     * Host can only Skip/Change a player if they leave/go offline.
 *     * Everyone else sees "??? MYSTERY CHARACTER ???", types guesses (typos auto-accepted!),
 *       and can slam the 🚨 Buzzer (−5s) if the Describer slips up!
 * - First correct guess reveals the card in emerald green, awards full pts to Guesser
 *   and half bonus to Describer, and rotates strictly to the next player!
 */
(function () {
  const APP_VERSION = 'v3.0';
  const bridge = window.Free4TalkBridge();
  const sound = new window.SoundFX();
  const deck = new window.CharacterDeck();

  const RING_CIRC = 2 * Math.PI * 17; // 106.8
  const REACTIONS = ['😂', '🔥', '💀', '👏', '😱', '🏆'];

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
  let participants = [];
  let knownOwnerId = '';
  let timerHandle = null;
  let countdownHandle = null;
  let lastVictorySeq = -1;

  // Explicit serial schedule: turnQueue is an array of { round, playerId }
  // Built cleanly when Start game is clicked so:
  //   totalTurns = totalRounds * players.length!
  let state = {
    phase: 'lobby', // 'lobby' | 'preturn' | 'countdown' | 'playing' | 'turn_end' | 'victory'
    turnSeq: 0,
    victorySeq: 0,
    settings: {
      totalRounds: 3, // full rounds (every player describes ONCE per round!)
      turnTime: 60, // seconds per turn (30 / 45 / 60 / 90 / 120)
      diff: 'mixed', // easy | normal | hard | mixed
      typos: 'allowed', // allowed | exact
      descPts: 'half', // half | off
    },
    scores: {}, // { [id]: number }
    playerOrder: [], // fixed serial order [p1, p2, p3, ...]
    round: 1, // 1..totalRounds
    turnInRound: 0, // 0..playerOrder.length-1
    speakerId: '', // current turn's describer
    nextSpeakerId: '', // next turn's describer
    nextRound: 1,
    nextTurnInRound: 0,
    isFinalTurnDone: false,
    countdown: 3,
    timeLeft: 60,
    card: null, // { character, scenario, forbidden, diff, pts }
    turnResult: null, // { guessed, winnerId, typedRaw, wasCorrected, pts, descBonus, buzzed }
    buzzedCount: 0,
    guessFeed: [], // [{ whoId, text, hit, pts, descBonus }]
    customCount: 0,
    streak: 0,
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
    participants.forEach(p => {
      if (p.role === 'OWNER') knownOwnerId = p.id;
      if (state.scores[p.id] === undefined) {
        state.scores[p.id] = 0;
      }
      // Late joiners get added cleanly to the end of playerOrder so they join upcoming rounds!
      if (state.phase !== 'lobby' && !state.playerOrder.includes(p.id)) {
        state.playerOrder.push(p.id);
      }
    });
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
      `Order: [${(state.playerOrder || []).join(' → ')}]`,
      `Phase: ${state.phase} | Round ${state.round}/${state.settings.totalRounds} | Turn ${state.turnInRound + 1}/${Math.max(1, state.playerOrder.length)}`,
      `Describer: ${state.speakerId || '-'} | Next: ${state.nextSpeakerId || '-'}`,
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
        preturn: `Round ${state.round}/${state.settings.totalRounds} · Turn ${state.turnInRound + 1}/${Math.max(1, state.playerOrder.length)}`,
        countdown: `Get ready…`,
        turn_end: `Round ${state.round}/${state.settings.totalRounds} · Turn done`,
        victory: 'Match complete',
      };
      $('#top-lobby-label').textContent = labels[state.phase] || 'BuzzWord Act & Guess';
      return;
    }

    $('#hud-clock').textContent = formatClock(state.timeLeft);
    $('#hud-round-text').textContent = `R${state.round}/${state.settings.totalRounds} · T${state.turnInRound + 1}/${Math.max(1, state.playerOrder.length)}`;
    $('#hud-my-score').innerHTML = `You <strong>${getMyScore()}</strong>`;

    const pct = Math.max(0, Math.min(1, state.timeLeft / Math.max(1, state.settings.turnTime)));
    const fg = $('#ring-fg');
    if (fg) fg.style.strokeDashoffset = String(RING_CIRC * (1 - pct));
    $('#ring-timer').classList.toggle('urgent', state.timeLeft <= 10);
  }

  function renderLobby() {
    $('#player-count-pill').textContent = `${participants.length}/16`;
    $('#host-badge-note').textContent = isOwner() ? `Host · ${APP_VERSION}` : `Guest · ${APP_VERSION}`;
    $('#deck-stats').textContent = `${deck.getTotalCharacters()}+ characters × ${window.SCENARIOS.length} funny scenarios`;

    const list = $('#lobby-players');
    list.innerHTML = '';
    participants.forEach((p, idx) => {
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
      list.appendChild(row);
    });

    $('#opt-rounds').value = String(state.settings.totalRounds);
    $('#opt-time').value = String(state.settings.turnTime);
    $('#opt-diff').value = state.settings.diff;
    $('#opt-typos').value = state.settings.typos;
    $('#opt-desc-pts').value = state.settings.descPts;
    $('#custom-count').textContent = String(state.customCount || 0);

    ['#opt-rounds', '#opt-time', '#opt-diff', '#opt-typos', '#opt-desc-pts', '#btn-open-custom'].forEach(
      sel => {
        const el = $(sel);
        if (el) el.disabled = !isOwner();
      }
    );

    const n = participants.length;
    const totalTurns = n * state.settings.totalRounds;
    $('#settings-summary').textContent =
      n <= 1
        ? 'Invite 1+ friends into this Free4Talk room to play together.'
        : `${state.settings.totalRounds} full ${state.settings.totalRounds === 1 ? 'round' : 'rounds'} × ${n} players = ${totalTurns} total turns (every player describes ${state.settings.totalRounds}× in serial order!)`;

    $('#btn-start-game').disabled = !isOwner() || n < 1;
    $('#start-helper').textContent = isOwner()
      ? n >= 2
        ? 'Each round rotates 1 → 2 → 3… Everyone else guesses together!'
        : 'Preview solo or invite a friend to test real turns.'
      : 'Waiting for the host to start the game…';
  }

  function renderTurnStrip() {
    const strip = $('#turn-order-strip');
    if (!strip) return;
    const hash = JSON.stringify({
      order: state.playerOrder,
      turnInRound: state.turnInRound,
      speakerId: state.speakerId,
      round: state.round,
    });
    if (strip.dataset.hash === hash) return;
    strip.dataset.hash = hash;
    strip.innerHTML = '';

    state.playerOrder.forEach((id, idx) => {
      const done = idx < state.turnInRound || state.phase === 'turn_end' && idx <= state.turnInRound;
      const now = id === normId(state.speakerId) && state.phase !== 'turn_end';
      const chip = document.createElement('div');
      chip.className = `q-chip ${now ? 'now' : ''} ${done ? 'done' : ''}`;
      const lbl = document.createElement('span');
      lbl.textContent = now ? `🎤 #${idx + 1}` : `#${idx + 1}`;
      const av = document.createElement('div');
      av.className = 'q-av';
      av.appendChild(
        bridge.createClientIframe('avatar', id, { width: '18px', height: '18px' })
      );
      chip.append(lbl, av);
      strip.appendChild(chip);
    });
  }

  function renderPreturn() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    const spkOnline = onlineSet().has(normId(state.speakerId));
    const totalTurns = Math.max(1, state.playerOrder.length);

    $('#preturn-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} · TURN ${state.turnInRound + 1} OF ${totalTurns} · ${state.settings.turnTime} SEC`;

    if (amSpeaker) {
      $('#preturn-role-pill').className = 'role-pill speaker';
      $('#preturn-role-pill').textContent = '🎤 YOUR TURN TO DESCRIBE';
      $('#preturn-title').textContent = 'Get ready to act & explain!';
      $('#preturn-sub').textContent =
        'You will see the secret Character, a funny Scenario, and Forbidden Words. Everyone else tries to guess!';
    } else {
      $('#preturn-role-pill').className = 'role-pill guesser';
      $('#preturn-role-pill').textContent = '👂 YOUR TURN TO GUESS';
      $('#preturn-title').textContent = spkOnline
        ? 'Get ready to guess!'
        : 'Describer went offline';
      $('#preturn-sub').textContent = spkOnline
        ? 'Waiting for the describer to click Start my turn.'
        : 'Host can skip to the next player or pick a replacement.';
    }

    const spkChip = $('#preturn-speaker-chip');
    spkChip.classList.toggle('hidden', !state.speakerId);
    if (state.speakerId) renderProfileChip(spkChip, state.speakerId, 28);

    // STRICT OWNERSHIP: ONLY the active describer can click "Start my turn →"!
    // Host CANNOT start another online player's turn!
    const beginBtn = $('#btn-begin-turn');
    beginBtn.classList.toggle('hidden', !amSpeaker);
    beginBtn.disabled = !amSpeaker;

    const passBtn = $('#btn-pass-preturn');
    passBtn.classList.toggle('hidden', (!amSpeaker && !isOwner()) || onlineList().length < 2);
    passBtn.textContent = amSpeaker ? '⏭ Pass my turn' : '⏭ Skip offline player';

    const changeBtn = $('#btn-change-preturn');
    changeBtn.classList.toggle('hidden', !isOwner() || onlineList().length < 2);

    const waitEl = $('#preturn-wait');
    waitEl.classList.toggle('hidden', amSpeaker);
    waitEl.textContent = spkOnline
      ? 'Only the describer can start their turn.'
      : 'Waiting for Host to pick a new describer…';
  }

  function renderCountdown() {
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    $('#countdown-kicker').textContent = amSpeaker
      ? '🎤 GET READY TO DESCRIBE'
      : '👂 GET READY TO GUESS';
    $('#countdown-sub').textContent = amSpeaker
      ? 'Your secret character & scenario appear in a moment!'
      : 'Listen closely on voice chat and get ready to type!';
    $('#countdown-num').textContent = String(Math.max(1, state.countdown));
  }

  function renderSideScores() {
    const el = $('#side-scores');
    const hash = JSON.stringify({
      scores: state.scores,
      speakerId: normId(state.speakerId),
      order: state.playerOrder,
    });
    if (el.dataset.hash === hash) return;
    el.dataset.hash = hash;
    el.innerHTML = '';

    const ordered = state.playerOrder.length > 0 ? state.playerOrder : onlineList();
    ordered.forEach((id, idx) => {
      const isActive = id === normId(state.speakerId);
      const row = document.createElement('div');
      row.className = `score-row ${isActive ? 'active-speaker-row' : ''}`;
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      const badge = document.createElement('span');
      badge.className = 'turn-order-num sm';
      badge.textContent = isActive ? '🎤' : String(idx + 1);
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
    const card = state.card;

    $('#role-banner').className = `role-banner ${amSpeaker ? 'speaker' : 'guesser'}`;
    $('#role-banner').textContent = amSpeaker
      ? '🎤 YOU ARE DESCRIBING — Explain the Character in the Scenario without saying the Forbidden Words!'
      : '👂 YOU ARE GUESSING — Listen on voice chat & type the secret Character below!';

    renderTurnStrip();
    renderSideScores();
    renderGuessFeed($('#guess-feed'));

    // Describer sees Secret Card; Guessers see Mystery Card!
    $('#secret-card').classList.toggle('hidden', !amSpeaker);
    $('#mystery-card').classList.toggle('hidden', amSpeaker);
    $('#guess-form').classList.toggle('hidden', amSpeaker);
    $('#btn-buzzer').classList.toggle('hidden', amSpeaker);
    $('#btn-skip-offline').classList.toggle('hidden', !isOwner() || onlineList().length < 2);
    $('#btn-end-game').classList.toggle('hidden', !isOwner());

    if (amSpeaker && card) {
      $('#card-diff').textContent = `${card.diff.toUpperCase()} · +${card.pts} PTS`;
      $('#card-character').textContent = card.character;
      $('#card-scenario').textContent = `Scenario: ${card.scenario}`;
      const forbList = $('#card-forbidden');
      forbList.innerHTML = '';
      card.forbidden.forEach(w => {
        const span = document.createElement('span');
        span.className = 'forbid-pill';
        span.textContent = `🚫 ${w}`;
        forbList.appendChild(span);
      });
    }

    if (!amSpeaker && card) {
      $('#mystery-pts').textContent = `${card.diff.toUpperCase()} · WORTH +${card.pts} PTS`;
      $('#mystery-hint').textContent =
        state.buzzedCount > 0 ? `Buzzer hit ${state.buzzedCount}× (−${state.buzzedCount * 5}s)` : 'Type your guess below (typos accepted!)';
    }
  }

  function renderLeaderboard(targetEl) {
    targetEl.innerHTML = '';
    const sorted = [...onlineList()].sort(
      (a, b) => (state.scores[b] || 0) - (state.scores[a] || 0)
    );
    sorted.forEach((id, idx) => {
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

      const tot = document.createElement('span');
      tot.className = 'lb-total';
      tot.textContent = String(state.scores[id] || 0);
      el.append(left, tot);
      targetEl.appendChild(el);
    });
  }

  function computeNextSlot() {
    const order = state.playerOrder.length > 0 ? state.playerOrder : onlineList();
    if (order.length === 0) return { isDone: true };

    let nextIdx = state.turnInRound + 1;
    let nextRound = state.round;
    if (nextIdx >= order.length) {
      nextIdx = 0;
      nextRound += 1;
    }
    if (nextRound > state.settings.totalRounds) {
      return { isDone: true, nextRound, nextIdx, nextSpeakerId: '' };
    }
    return {
      isDone: false,
      nextRound,
      nextIdx,
      nextSpeakerId: normId(order[nextIdx]),
    };
  }

  function enterTurnEnd(result) {
    clearTimers();
    state.turnResult = result;
    const next = computeNextSlot();
    state.isFinalTurnDone = next.isDone;
    state.nextRound = next.nextRound || state.round;
    state.nextTurnInRound = next.nextIdx || 0;
    state.nextSpeakerId = next.nextSpeakerId || '';
    state.phase = 'turn_end';
    if (result.guessed) {
      sound.playHit(state.streak);
      window.AwardsEngine.launchConfetti(1600);
    } else {
      sound.playRoundEnd();
    }
  }

  function renderTurnEnd() {
    const res = state.turnResult || {};
    const card = state.card || { character: '—', scenario: '—', pts: 0 };

    $('#turn-end-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} · TURN ${state.turnInRound + 1} OF ${Math.max(1, state.playerOrder.length)} COMPLETE`;
    $('#turn-end-badge').textContent = res.guessed ? '✅ GUESSED!' : "⏱️ TIME'S UP!";
    $('#turn-end-badge').className = `reveal-badge ${res.guessed ? 'hit' : 'miss'}`;
    $('#turn-end-char').textContent = card.character;
    $('#turn-end-scen').textContent = `Scenario: ${card.scenario}`;

    const pills = $('#turn-end-pills');
    pills.innerHTML = '';
    if (res.guessed) {
      const p1 = document.createElement('span');
      p1.className = 'sum-pill blue';
      p1.textContent = res.wasCorrected
        ? `Fixed "${res.typedRaw}" → +${res.pts}`
        : `Guesser +${res.pts}`;
      pills.appendChild(p1);
      if (res.descBonus > 0) {
        const p2 = document.createElement('span');
        p2.className = 'sum-pill gold';
        p2.textContent = `Describer +${res.descBonus}`;
        pills.appendChild(p2);
      }
    } else {
      const p = document.createElement('span');
      p.className = 'sum-pill';
      p.textContent = 'No one guessed it this turn';
      pills.appendChild(p);
    }

    const isDone = Boolean(state.isFinalTurnDone);
    const online = onlineSet();
    const nextIsOnline = !isDone && online.has(normId(state.nextSpeakerId));
    const nextIsMe = !isDone && normId(state.nextSpeakerId) === myId();

    const nextAv = $('#next-turn-avatar');
    if (!isDone && state.nextSpeakerId) {
      nextAv.classList.remove('hidden');
      renderProfileChip(nextAv, state.nextSpeakerId, 28);
    } else {
      nextAv.classList.add('hidden');
      nextAv.innerHTML = '';
      nextAv.dataset.profileSig = '';
    }

    const statusLine = $('#next-status-line');
    const goBtn = $('#btn-next-turn');
    const passBtn = $('#btn-pass-summary');
    const changeBtn = $('#btn-change-describer');

    changeBtn.classList.toggle('hidden', isDone || !isOwner() || onlineList().length < 2);
    passBtn.classList.toggle('hidden', isDone || (!nextIsMe && !isOwner()) || onlineList().length < 2);
    passBtn.textContent = nextIsMe ? '⏭ Pass my turn' : '⏭ Skip player';

    if (isDone) {
      $('#next-turn-meta').textContent = 'All rounds finished!';
      $('#next-turn-who').textContent = 'Ready for the final winner';
      statusLine.className = 'next-status-line';
      statusLine.innerHTML = '<span class="status-dot online"></span>Match complete';
      goBtn.className = 'btn-cta slim';
      goBtn.textContent = 'See winner →';
      goBtn.disabled = !isOwner();
    } else if (!nextIsOnline) {
      $('#next-turn-meta').textContent = `Up next · Round ${state.nextRound}, Turn ${state.nextTurnInRound + 1}`;
      $('#next-turn-who').textContent = 'Player is offline';
      statusLine.className = 'next-status-line offline';
      statusLine.innerHTML = '<span class="status-dot offline"></span>Host: choose someone else to describe.';
      goBtn.className = 'btn-cta slim';
      goBtn.textContent = 'Choose a new describer';
      goBtn.disabled = !isOwner();
    } else if (nextIsMe) {
      // ONLY the next describer gets the glowing cyan Start button!
      $('#next-turn-meta').textContent = `Your turn · Round ${state.nextRound} of ${state.settings.totalRounds}`;
      $('#next-turn-who').textContent = 'You describe next!';
      statusLine.className = 'next-status-line';
      statusLine.innerHTML = '<span class="status-dot wait"></span>Everyone is waiting for you';
      goBtn.className = 'btn-cta slim';
      goBtn.textContent = 'Start my turn →';
      goBtn.disabled = false;
    } else {
      $('#next-turn-meta').textContent = `Up next · Round ${state.nextRound}, Turn ${state.nextTurnInRound + 1}`;
      $('#next-turn-who').textContent = 'Describes next';
      statusLine.className = 'next-status-line';
      statusLine.innerHTML = '<span class="status-dot wait"></span>Waiting for the next describer to click Start…';
      goBtn.className = 'btn-pass-turn';
      goBtn.textContent = 'Waiting…';
      goBtn.disabled = true;
    }

    renderLeaderboard($('#sum-leaderboard'));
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

  function startCountdownAndPlay() {
    clearTimers();
    state.turnSeq += 1;
    state.phase = 'countdown';
    state.countdown = 3;
    state.card = deck.pickNextCard(state.settings.diff);
    state.turnResult = null;
    state.buzzedCount = 0;
    state.guessFeed = [];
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
        state.timeLeft = state.settings.turnTime;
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
            state.streak = 0;
            enterTurnEnd({ guessed: false, buzzed: state.buzzedCount });
            broadcastEvent({ type: 'FX', fx: 'ROUND_END' });
          }
          broadcastState();
          renderAll();
        }, 1000);
      }
    }, 850);
  }

  function skipCurrentOrNextPlayer() {
    const online = onlineList();
    if (online.length < 2) return;

    if (state.phase === 'turn_end') {
      const curNext = normId(state.nextSpeakerId);
      const nextIdx = (online.indexOf(curNext) + 1) % online.length;
      state.nextSpeakerId = online[nextIdx];
      spawnFloatChip('⏭ Skipped to next player', false);
      broadcastEvent({ type: 'TOAST', msg: '⏭ Skipped to next player' });
      broadcastState();
      renderAll();
      return;
    }

    clearTimers();
    const curSpk = normId(state.speakerId);
    const nextIdx = (online.indexOf(curSpk) + 1) % online.length;
    state.turnSeq += 1;
    state.speakerId = online[nextIdx];
    state.card = null;
    state.guessFeed = [];
    state.phase = 'preturn';
    spawnFloatChip('⏭ Switched describer', false);
    broadcastEvent({ type: 'TOAST', msg: '⏭ Switched describer' });
    broadcastState();
    renderAll();
  }

  function handleTypedGuess(fromId, rawText) {
    if (state.phase !== 'playing' || !state.card) return;
    const fId = normId(fromId);
    if (!fId || fId === normId(state.speakerId)) return;

    const allowTypos = state.settings.typos === 'allowed';
    const { matched, corrected } = checkGuessMatch(rawText, state.card.character, allowTypos);
    if (matched) {
      const pts = state.card.pts;
      const descBonus = state.settings.descPts === 'half' ? Math.round(pts * 0.5) : 0;
      state.scores[fId] = (state.scores[fId] || 0) + pts;
      if (descBonus > 0) {
        state.scores[state.speakerId] = (state.scores[state.speakerId] || 0) + descBonus;
      }
      state.streak += 1;
      state.guessFeed.push({
        whoId: fId,
        text: corrected
          ? `✓ Guessed ${state.card.character} (typed "${rawText.trim()}")`
          : `✓ Guessed ${state.card.character}!`,
        hit: true,
        pts,
        descBonus,
      });

      const chipMsg = corrected
        ? `🎉 "${rawText.trim()}" → ${state.card.character} (+${pts})`
        : `🎉 ${state.card.character} (+${pts})`;
      spawnFloatChip(chipMsg, false);
      broadcastEvent({ type: 'TOAST', msg: chipMsg });
      broadcastEvent({ type: 'FX', fx: 'HIT', streak: state.streak });

      enterTurnEnd({
        guessed: true,
        winnerId: fId,
        typedRaw: rawText.trim(),
        wasCorrected: corrected,
        pts,
        descBonus,
      });
      broadcastState();
      renderAll();
      return;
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
    state.buzzedCount += 1;
    state.timeLeft = Math.max(0, state.timeLeft - 5);
    sound.playBuzzer();
    const box = $('#mystery-card');
    if (box) {
      box.classList.remove('shake');
      void box.offsetWidth;
      box.classList.add('shake');
    }
    const sec = $('#secret-card');
    if (sec) {
      sec.classList.remove('shake');
      void sec.offsetWidth;
      sec.classList.add('shake');
    }
    spawnFloatChip('🚨 −5s BUZZER!', false);
    broadcastEvent({ type: 'FX', fx: 'BUZZER' });

    if (state.timeLeft <= 0) {
      state.streak = 0;
      enterTurnEnd({ guessed: false, buzzed: state.buzzedCount });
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
      broadcastState();
      renderLobby();
    });
  };
  bindSelect('#opt-rounds', 'totalRounds', true);
  bindSelect('#opt-time', 'turnTime', true);
  bindSelect('#opt-diff', 'diff', false);
  bindSelect('#opt-typos', 'typos', false);
  bindSelect('#opt-desc-pts', 'descPts', false);

  $('#btn-start-game').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.ensureCtx();
    sound.playClick();
    deck.resetSession();
    state.playerOrder = [...onlineList()];
    state.scores = {};
    state.playerOrder.forEach(id => (state.scores[id] = 0));
    state.round = 1;
    state.turnInRound = 0;
    state.speakerId = state.playerOrder[0] || myId();
    state.nextSpeakerId = state.speakerId;
    state.nextRound = 1;
    state.nextTurnInRound = 0;
    state.isFinalTurnDone = false;
    state.turnSeq += 1;
    state.streak = 0;
    state.card = null;
    state.turnResult = null;
    state.guessFeed = [];
    state.phase = 'preturn';
    broadcastState();
    renderAll();
  });

  // Strictly ONLY the active describer can click "Start my turn →"!
  $('#btn-begin-turn').addEventListener('click', () => {
    sound.ensureCtx();
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    if (!amSpeaker) return;
    if (isOwner()) startCountdownAndPlay();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'START_TURN' });
  });

  const doSkip = () => {
    sound.playClick();
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    if (isOwner()) skipCurrentOrNextPlayer();
    else if (amSpeaker) bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'SKIP_TURN' });
  };
  $('#btn-pass-preturn').addEventListener('click', doSkip);
  $('#btn-skip-offline').addEventListener('click', doSkip);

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
    const amSpeaker = Boolean(myId() && myId() === normId(state.speakerId));
    if (amSpeaker) return;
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
    onlineList().forEach(id => {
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
          renderAll();
        } else {
          state.turnSeq += 1;
          state.speakerId = id;
          state.card = null;
          state.guessFeed = [];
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
  $('#btn-change-preturn').addEventListener('click', () => {
    if (!isOwner()) return;
    openDescriberPicker();
  });
  $('#btn-close-picker').addEventListener('click', () => {
    $('#modal-picker').classList.add('hidden');
  });

  $('#btn-pass-summary').addEventListener('click', () => {
    sound.playClick();
    const nextIsMe = !state.isFinalTurnDone && normId(state.nextSpeakerId) === myId();
    if (isOwner()) skipCurrentOrNextPlayer();
    else if (nextIsMe) bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'SKIP_NEXT' });
  });

  $('#btn-next-turn').addEventListener('click', () => {
    sound.playClick();
    const isDone = Boolean(state.isFinalTurnDone);
    const online = onlineSet();
    const nextIsMe = !isDone && normId(state.nextSpeakerId) === myId();

    if (isDone) {
      if (isOwner()) goToVictory();
      return;
    }
    if (!online.has(normId(state.nextSpeakerId))) {
      if (isOwner()) openDescriberPicker();
      return;
    }
    // Strictly ONLY the next describer can start their own turn!
    if (!nextIsMe) return;

    if (isOwner()) {
      state.round = state.nextRound;
      state.turnInRound = state.nextTurnInRound;
      state.speakerId = normId(state.nextSpeakerId);
      startCountdownAndPlay();
    } else {
      bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'START_NEXT' });
    }
  });

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    clearTimers();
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
        const [name, fStr] = line.split('|');
        return {
          character: String(name || '').trim().toUpperCase(),
          forbidden: String(fStr || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean),
          diff: 'custom',
        };
      })
      .filter(c => c.character);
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
      if (data.fx === 'HIT') {
        sound.playHit(data.streak || 1);
        window.AwardsEngine.launchConfetti(1600);
      }
      if (data.fx === 'MISS') sound.playMiss();
      if (data.fx === 'ROUND_END') sound.playRoundEnd();
      if (data.fx === 'BUZZER') {
        sound.playBuzzer();
        const box = $('#mystery-card');
        if (box) {
          box.classList.remove('shake');
          void box.offsetWidth;
          box.classList.add('shake');
        }
        spawnFloatChip('🚨 −5s BUZZER!', false);
      }
    } else if (data.type === 'TOAST' && data.msg) {
      spawnFloatChip(data.msg, false);
    } else if (data.type === 'REACT' && data.emoji) {
      spawnFloatChip(data.emoji, true);
    } else if (data.type === 'ACTION' && isOwner()) {
      if (data.action === 'START_TURN' && state.phase === 'preturn' && fId === normId(state.speakerId)) {
        startCountdownAndPlay();
      }
      if (data.action === 'SKIP_TURN' && state.phase === 'preturn' && fId === normId(state.speakerId)) {
        skipCurrentOrNextPlayer();
      }
      if (
        data.action === 'START_NEXT' &&
        state.phase === 'turn_end' &&
        !state.isFinalTurnDone &&
        fId === normId(state.nextSpeakerId)
      ) {
        state.round = state.nextRound;
        state.turnInRound = state.nextTurnInRound;
        state.speakerId = normId(state.nextSpeakerId);
        startCountdownAndPlay();
      }
      if (
        data.action === 'SKIP_NEXT' &&
        state.phase === 'turn_end' &&
        !state.isFinalTurnDone &&
        fId === normId(state.nextSpeakerId)
      ) {
        skipCurrentOrNextPlayer();
      }
      if (data.action === 'GUESS' && data.text) handleTypedGuess(fId, data.text);
      if (data.action === 'BUZZER' && fId !== normId(state.speakerId)) handleBuzzer();
    }
  });

  window.addEventListener('free4talk:ready', () => {
    if (!isOwner()) bridge.sendTcp(ownerIds(), { type: 'SYNC_REQ' });
    renderAll();
  });

  bridge.sendReady();
})();
