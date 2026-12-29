/**
 * BuzzWord Chaos - Main Game Engine & Free4Talk Multiplayer Sync
 */
(function () {
  const bridge = window.Free4TalkBridge();
  const sound = new window.SoundFX();
  const deck = new window.WordDeck();

  const CHAOS_MODIFIERS = [
    { icon: '🤖', title: 'ROBOT MODE', desc: 'Speak like a monotone robot!' },
    { icon: '⚡', title: '10s PANIC!', desc: 'Next card must be guessed in 10 seconds!' },
    { icon: '🎓', title: 'PROFESSOR MODE', desc: 'Explain like a serious university lecture!' },
    { icon: '🍼', title: '5-YEAR-OLD MODE', desc: 'Explain using super simple baby words!' },
    { icon: '🎬', title: 'MOVIE TRAILER', desc: 'Speak in a dramatic epic movie voice!' },
    { icon: '🚫', title: 'FORBIDDEN LETTER: E', desc: 'Try not to use words with the letter E!' },
  ];

  const DIFF_POINTS = {
    easy: 10,
    normal: 20,
    hard: 30,
    extreme: 40,
    custom: 20,
  };

  function getCardPoints(card, isSuddenDeath) {
    const base = DIFF_POINTS[(card && card.diff) || state.settings.diff] || 20;
    return isSuddenDeath ? base * 2 : base;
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

  function checkGuessMatch(rawGuess, targetWord) {
    const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const g = norm(rawGuess);
    const t = norm(targetWord);
    if (!g || !t) return { matched: false, corrected: false };
    if (g === t) return { matched: true, corrected: false };

    const maxDist = t.length <= 3 ? 0 : t.length <= 6 ? 1 : t.length <= 10 ? 2 : 3;
    if (maxDist > 0 && levenshtein(g, t) <= maxDist) {
      return { matched: true, corrected: true };
    }
    return { matched: false, corrected: false };
  }

  // Local non-tracking stats (device-only)
  const STATS_KEY = 'buzzword_chaos_stats_v1';
  const loadStats = () => {
    try {
      return JSON.parse(localStorage.getItem(STATS_KEY)) || { bestStreak: 0, wins: 0 };
    } catch {
      return { bestStreak: 0, wins: 0 };
    }
  };
  const saveStats = stats => {
    try {
      localStorage.setItem(STATS_KEY, JSON.stringify(stats));
    } catch {}
  };

  let localStats = loadStats();
  let me = { id: '', role: 'GUEST' };
  let participants = [];
  let timerHandle = null;

  // Authoritative state (managed by OWNER, synced to GUESTs)
  let state = {
    phase: 'lobby', // 'lobby' | 'playing' | 'round_end' | 'victory'
    settings: {
      mode: 'party', // 'party' | 'team'
      diff: 'normal',
      roundTime: 60,
      totalRounds: 3,
      chaos: true,
      suddenDeath: true,
    },
    teams: {}, // { [id]: 'red' | 'blue' }
    scores: {}, // { [id]: number } or { red: number, blue: number }
    round: 1,
    turnOrder: [],
    turnIdx: 0,
    speakerId: '',
    guardId: '', // Buzzer guard in party mode
    timeLeft: 60,
    streak: 0,
    cardsThisTurn: 0,
    isSuddenDeath: false,
    currentCard: null,
    activeChaos: null,
  };

  // DOM helpers
  const $ = sel => document.querySelector(sel);
  const showScreen = name => {
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    $(`#screen-${name}`).classList.add('active');
  };

  const isOwner = () => me.role === 'OWNER';
  const otherIds = () => participants.map(p => p.id).filter(id => id !== me.id);

  function broadcastState() {
    if (!isOwner()) return;
    bridge.sendTcp(otherIds(), { type: 'STATE_SYNC', state });
  }

  function broadcastEvent(payload) {
    bridge.sendTcp(otherIds(), payload);
  }

  // Ensure every participant has a team & score entry
  function syncRoster() {
    participants.forEach((p, idx) => {
      if (!state.teams[p.id]) {
        state.teams[p.id] = idx % 2 === 0 ? 'red' : 'blue';
      }
      if (state.scores[p.id] === undefined) {
        state.scores[p.id] = 0;
      }
    });
  }

  // Profile rendering helper (cached to avoid unnecessary iframe reloads)
  function renderProfileChip(container, id, size = 28) {
    container.innerHTML = '';
    const avWrap = document.createElement('div');
    avWrap.className = 'avatar-wrap';
    avWrap.style.width = `${size}px`;
    avWrap.style.height = `${size}px`;
    avWrap.appendChild(
      bridge.createClientIframe('avatar', id, { width: `${size}px`, height: `${size}px` })
    );

    const nmWrap = document.createElement('div');
    nmWrap.className = 'name-wrap';
    nmWrap.appendChild(
      bridge.createClientIframe('name', id, {
        fontSize: '13px',
        fontWeight: '600',
        color: '#f8fafc',
        width: '120px',
        height: '20px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      })
    );

    container.append(avWrap, nmWrap);
  }

  function renderLobby() {
    $('#deck-count').textContent = deck.getTotalCount().toLocaleString();
    $('#local-best-streak').textContent = localStats.bestStreak;
    $('#local-wins').textContent = localStats.wins;
    $('#player-count').textContent = participants.length;
    $('#my-role-badge').textContent = isOwner() ? '👑 Host' : '🎮 Guest';
    $('#host-lock-note').textContent = isOwner() ? 'You are Host' : 'Host Controls';

    const listEl = $('#lobby-players');
    listEl.innerHTML = '';
    participants.forEach(p => {
      const row = document.createElement('div');
      row.className = 'player-row';

      const ident = document.createElement('div');
      ident.className = 'player-identity';
      renderProfileChip(ident, p.id, 30);
      row.appendChild(ident);

      if (state.settings.mode === 'team') {
        const t = state.teams[p.id] || 'red';
        const teamBtn = document.createElement('button');
        teamBtn.type = 'button';
        teamBtn.className = `team-pill ${t}`;
        teamBtn.textContent = t === 'red' ? '🔴 Red' : '🔵 Blue';
        teamBtn.disabled = !isOwner() && p.id !== me.id;
        teamBtn.addEventListener('click', () => {
          const next = t === 'red' ? 'blue' : 'red';
          if (isOwner()) {
            state.teams[p.id] = next;
            broadcastState();
            renderLobby();
          } else {
            bridge.sendTcp(
              participants.filter(x => x.role === 'OWNER').map(x => x.id),
              { type: 'ACTION', action: 'SWAP_TEAM', targetId: p.id, team: next }
            );
          }
        });
        row.appendChild(teamBtn);
      } else {
        const tag = document.createElement('span');
        tag.className = 'role-badge';
        tag.textContent = p.role === 'OWNER' ? 'Host' : 'Ready';
        row.appendChild(tag);
      }
      listEl.appendChild(row);
    });

    // Reflect settings UI
    document.querySelectorAll('#opt-mode .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.val === state.settings.mode);
      b.disabled = !isOwner();
    });
    document.querySelectorAll('#opt-diff .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.val === state.settings.diff);
      b.disabled = !isOwner();
    });
    $('#opt-time').value = String(state.settings.roundTime);
    $('#opt-time').disabled = !isOwner();
    $('#opt-rounds').value = String(state.settings.totalRounds);
    $('#opt-rounds').disabled = !isOwner();
    $('#opt-chaos').checked = state.settings.chaos;
    $('#opt-chaos').disabled = !isOwner();
    $('#opt-sudden').checked = state.settings.suddenDeath;
    $('#opt-sudden').disabled = !isOwner();

    $('#btn-start-game').disabled = !isOwner() || participants.length < 1;
    $('#btn-custom-pack').disabled = !isOwner();
  }

  function renderScoreboard(targetEl) {
    targetEl.innerHTML = '';
    if (state.settings.mode === 'team') {
      const redChip = document.createElement('div');
      redChip.className = 'score-chip';
      redChip.innerHTML = `🔴 Red Team: <strong>${state.scores.red || 0}</strong>`;
      const blueChip = document.createElement('div');
      blueChip.className = 'score-chip';
      blueChip.innerHTML = `🔵 Blue Team: <strong>${state.scores.blue || 0}</strong>`;
      targetEl.append(redChip, blueChip);
      return;
    }

    participants.forEach(p => {
      const chip = document.createElement('div');
      chip.className = `score-chip ${p.id === state.speakerId ? 'active-turn' : ''}`;
      const prof = document.createElement('div');
      prof.className = 'player-identity';
      renderProfileChip(prof, p.id, 22);
      const pts = document.createElement('strong');
      pts.textContent = `${state.scores[p.id] || 0}`;
      chip.append(prof, pts);
      targetEl.appendChild(chip);
    });
  }

  function renderPlaying() {
    $('#hud-round').textContent = `Round ${state.round}/${state.settings.totalRounds}`;
    const diffEl = $('#hud-diff');
    if (state.isSuddenDeath) {
      diffEl.textContent = '💀 SUDDEN DEATH (2×)';
      diffEl.classList.add('sudden');
    } else {
      diffEl.textContent = state.settings.diff.toUpperCase();
      diffEl.classList.remove('sudden');
    }

    $('#hud-timer').textContent = state.timeLeft;
    $('#timer-box').classList.toggle('urgent', state.timeLeft <= 10);
    $('#btn-end-early').classList.toggle('hidden', !isOwner());

    renderScoreboard($('#scoreboard-bar'));

    const spkProf = $('#speaker-profile');
    if (spkProf.dataset.lastId !== state.speakerId && state.speakerId) {
      renderProfileChip(spkProf, state.speakerId, 26);
      spkProf.dataset.lastId = state.speakerId;
    }

    const streakEl = $('#streak-badge');
    if (state.streak >= 2) {
      streakEl.textContent = `🔥 ${state.streak} Streak`;
      streakEl.classList.remove('hidden');
    } else {
      streakEl.classList.add('hidden');
    }

    // Chaos banner
    const chaosEl = $('#chaos-banner');
    if (state.activeChaos) {
      $('#chaos-icon').textContent = state.activeChaos.icon;
      $('#chaos-title').textContent = state.activeChaos.title;
      $('#chaos-desc').textContent = state.activeChaos.desc;
      chaosEl.classList.remove('hidden');
    } else {
      chaosEl.classList.add('hidden');
    }

    // Role visibility:
    // Speaker sees word card + Got It / Skip.
    // Watcher (opposing team in Team mode, or Guard in Party mode) sees word card + BUZZER!
    // Guesser sees Guesser Card!
    const amSpeaker = me.id === state.speakerId;
    let amWatcher = false;
    if (!amSpeaker) {
      if (state.settings.mode === 'team') {
        amWatcher = state.teams[me.id] !== state.teams[state.speakerId];
      } else {
        amWatcher = me.id === state.guardId;
      }
    }

    const showCard = amSpeaker || amWatcher;
    $('#word-card').classList.toggle('hidden', !showCard);
    $('#guesser-card').classList.toggle('hidden', showCard);
    $('#speaker-controls').classList.toggle('hidden', !amSpeaker);
    $('#watcher-controls').classList.toggle('hidden', !amWatcher);

    if (showCard && state.currentCard) {
      const pts = getCardPoints(state.currentCard, state.isSuddenDeath);
      $('#card-category').textContent = state.currentCard.category;
      $('#card-points').textContent = `+${pts} PTS`;
      $('#secret-word').textContent = state.currentCard.word;
      $('#btn-got-it').textContent = `✅ Got It! (+${pts})`;
      const ul = $('#forbidden-list');
      ul.innerHTML = '';
      state.currentCard.forbidden.forEach(w => {
        const li = document.createElement('li');
        li.textContent = w;
        ul.appendChild(li);
      });
    }
  }

  function renderRoundEnd() {
    $('#round-end-badge').textContent = state.isSuddenDeath ? '💀 Sudden Death!' : "⏱️ Time's Up!";
    $('#round-end-title').textContent =
      state.round >= state.settings.totalRounds && state.turnIdx + 1 >= state.turnOrder.length
        ? 'Final Scores Ready!'
        : `Turn Complete!`;
    $('#round-end-sub').textContent = isOwner()
      ? 'Click Next Turn when everyone is ready.'
      : 'Waiting for Host to start the next turn...';
    renderScoreboard($('#round-end-scores'));
    $('#btn-next-turn').disabled = !isOwner();
  }

  function renderVictory() {
    const award = window.AwardsEngine.getRandomVictoryAward();
    $('#victory-art').innerHTML = award.svg;
    $('#victory-tag').textContent = award.tag;
    $('#victory-title').textContent = award.title;
    $('#victory-caption').textContent = award.caption;
    renderScoreboard($('#victory-podium'));
    $('#btn-play-again').disabled = !isOwner();
    sound.playVictory();
    window.AwardsEngine.launchConfetti(3200);
  }

  function renderAll() {
    if (state.phase === 'lobby') {
      showScreen('lobby');
      renderLobby();
    } else if (state.phase === 'playing') {
      showScreen('game');
      renderPlaying();
    } else if (state.phase === 'round_end') {
      showScreen('round-end');
      renderRoundEnd();
    } else if (state.phase === 'victory') {
      showScreen('victory');
      renderVictory();
    }
  }

  function showAwardPopup(award) {
    $('#award-svg').innerHTML = award.svg;
    $('#award-kicker').textContent = award.kicker;
    $('#award-title').textContent = award.title;
    $('#award-desc').textContent = award.desc;
    $('#award-overlay').classList.remove('hidden');
    sound.playAward();
    window.AwardsEngine.launchConfetti(1800);
    setTimeout(() => {
      $('#award-overlay').classList.add('hidden');
    }, 2600);
  }

  function triggerBuzzerEffect() {
    sound.playBuzzer();
    const card = $('#word-card');
    card.classList.remove('buzzed');
    void card.offsetWidth;
    card.classList.add('buzzed');

    const pen = $('#penalty-float');
    pen.classList.remove('show');
    void pen.offsetWidth;
    pen.classList.add('show');
  }

  // Host-only game loop helpers
  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function drawNextCard(isInitial = false) {
    state.cardsThisTurn += 1;
    state.currentCard = deck.drawCard(state.settings.diff, state.isSuddenDeath);

    if (state.settings.chaos && !isInitial && state.cardsThisTurn % 2 === 0) {
      state.activeChaos = CHAOS_MODIFIERS[Math.floor(Math.random() * CHAOS_MODIFIERS.length)];
      sound.playChaos();
      broadcastEvent({ type: 'FX', fx: 'CHAOS' });
      if (state.activeChaos.title.includes('10s PANIC') && state.timeLeft > 10) {
        state.timeLeft = 10;
      }
    } else if (isInitial) {
      state.activeChaos = null;
    }
  }

  function startTurn() {
    stopTimer();
    state.phase = 'playing';
    state.speakerId = state.turnOrder[state.turnIdx] || me.id;
    const others = participants.map(p => p.id).filter(id => id !== state.speakerId);
    state.guardId = others.length > 0 ? others[state.turnIdx % others.length] : '';
    state.timeLeft = state.settings.roundTime;
    state.streak = 0;
    state.cardsThisTurn = 0;
    state.isSuddenDeath =
      state.settings.suddenDeath && state.round === state.settings.totalRounds;

    drawNextCard(true);
    broadcastState();
    renderAll();

    timerHandle = setInterval(() => {
      if (!isOwner() || state.phase !== 'playing') {
        stopTimer();
        return;
      }
      state.timeLeft = Math.max(0, state.timeLeft - 1);
      if (state.timeLeft > 0 && state.timeLeft <= 10) {
        sound.playTick();
      }
      if (state.timeLeft <= 0) {
        stopTimer();
        state.phase = 'round_end';
      }
      broadcastState();
      renderAll();
    }, 1000);
  }

  function showGuessToast(msg) {
    const el = $('#guess-toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function handleGotIt(guesserId = null, rawTyped = null, wasCorrected = false) {
    const pts = getCardPoints(state.currentCard, state.isSuddenDeath);
    const word = state.currentCard ? state.currentCard.word : '';

    if (state.settings.mode === 'team') {
      const t = state.teams[state.speakerId] || 'red';
      state.scores[t] = (state.scores[t] || 0) + pts;
    } else if (guesserId && guesserId !== state.speakerId) {
      // Party mode: Guesser gets full points, Speaker gets 50% explain bonus!
      state.scores[guesserId] = (state.scores[guesserId] || 0) + pts;
      state.scores[state.speakerId] =
        (state.scores[state.speakerId] || 0) + Math.round(pts * 0.5);
    } else {
      state.scores[state.speakerId] = (state.scores[state.speakerId] || 0) + pts;
    }

    state.streak += 1;
    if (state.streak > localStats.bestStreak) {
      localStats.bestStreak = state.streak;
      saveStats(localStats);
    }

    sound.playGotIt();
    broadcastEvent({ type: 'FX', fx: 'GOT_IT' });

    if (rawTyped) {
      const msg = wasCorrected
        ? `✨ Spell-Corrected! "${rawTyped}" → ${word} (+${pts} pts)`
        : `🎯 Spot On! ${word} (+${pts} pts)`;
      showGuessToast(msg);
      broadcastEvent({ type: 'GUESS_TOAST', msg });
    }

    if (state.streak > 0 && state.streak % 3 === 0) {
      const award = window.AwardsEngine.getRandomStreakAward();
      showAwardPopup(award);
      broadcastEvent({ type: 'AWARD', award });
    }

    drawNextCard(false);
    broadcastState();
    renderAll();
  }

  function handleTypedGuess(fromId, rawText) {
    if (state.phase !== 'playing' || !state.currentCard) return;
    if (fromId === state.speakerId) return;
    const { matched, corrected } = checkGuessMatch(rawText, state.currentCard.word);
    if (matched) {
      handleGotIt(fromId, rawText.trim(), corrected);
    } else {
      const missMsg = `❌ "${rawText.trim()}"`;
      $('#guess-feed').textContent = missMsg;
      broadcastEvent({ type: 'GUESS_MISS', msg: missMsg });
    }
  }

  function handleSkip() {
    state.streak = 0;
    sound.playSkip();
    drawNextCard(false);
    broadcastState();
    renderAll();
  }

  function handleBuzzer() {
    state.streak = 0;
    state.timeLeft = Math.max(0, state.timeLeft - 5);
    triggerBuzzerEffect();
    broadcastEvent({ type: 'FX', fx: 'BUZZER' });

    if (state.timeLeft <= 0) {
      stopTimer();
      state.phase = 'round_end';
    } else {
      drawNextCard(false);
    }
    broadcastState();
    renderAll();
  }

  // UI Event Bindings
  document.querySelectorAll('#opt-mode .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isOwner()) return;
      state.settings.mode = btn.dataset.val;
      broadcastState();
      renderLobby();
    });
  });

  document.querySelectorAll('#opt-diff .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isOwner()) return;
      state.settings.diff = btn.dataset.val;
      broadcastState();
      renderLobby();
    });
  });

  $('#opt-time').addEventListener('change', e => {
    if (!isOwner()) return;
    state.settings.roundTime = Number(e.target.value) || 60;
    broadcastState();
  });

  $('#opt-rounds').addEventListener('change', e => {
    if (!isOwner()) return;
    state.settings.totalRounds = Number(e.target.value) || 3;
    broadcastState();
  });

  $('#opt-chaos').addEventListener('change', e => {
    if (!isOwner()) return;
    state.settings.chaos = e.target.checked;
    broadcastState();
  });

  $('#opt-sudden').addEventListener('change', e => {
    if (!isOwner()) return;
    state.settings.suddenDeath = e.target.checked;
    broadcastState();
  });

  $('#btn-start-game').addEventListener('click', () => {
    if (!isOwner()) return;
    deck.resetSession();
    state.round = 1;
    state.turnIdx = 0;
    state.turnOrder = participants.map(p => p.id);
    state.scores = state.settings.mode === 'team' ? { red: 0, blue: 0 } : {};
    if (state.settings.mode === 'party') {
      participants.forEach(p => (state.scores[p.id] = 0));
    }
    startTurn();
  });

  $('#btn-got-it').addEventListener('click', () => {
    if (isOwner()) handleGotIt();
    else {
      bridge.sendTcp(
        participants.filter(p => p.role === 'OWNER').map(p => p.id),
        { type: 'ACTION', action: 'GOT_IT' }
      );
    }
  });

  $('#guess-form').addEventListener('submit', e => {
    e.preventDefault();
    const input = $('#guess-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    if (isOwner()) {
      handleTypedGuess(me.id, text);
    } else {
      bridge.sendTcp(
        participants.filter(p => p.role === 'OWNER').map(p => p.id),
        { type: 'ACTION', action: 'GUESS', text }
      );
    }
  });

  $('#btn-skip').addEventListener('click', () => {
    if (isOwner()) handleSkip();
    else {
      bridge.sendTcp(
        participants.filter(p => p.role === 'OWNER').map(p => p.id),
        { type: 'ACTION', action: 'SKIP' }
      );
    }
  });

  $('#btn-buzzer').addEventListener('click', () => {
    if (isOwner()) handleBuzzer();
    else {
      bridge.sendTcp(
        participants.filter(p => p.role === 'OWNER').map(p => p.id),
        { type: 'ACTION', action: 'BUZZER' }
      );
    }
  });

  $('#btn-next-turn').addEventListener('click', () => {
    if (!isOwner()) return;
    state.turnIdx += 1;
    if (state.turnIdx >= state.turnOrder.length) {
      state.turnIdx = 0;
      state.round += 1;
    }
    if (state.round > state.settings.totalRounds) {
      state.phase = 'victory';
      localStats.wins += 1;
      saveStats(localStats);
      broadcastState();
      renderAll();
    } else {
      startTurn();
    }
  });

  $('#btn-end-early').addEventListener('click', () => {
    if (!isOwner()) return;
    stopTimer();
    state.phase = 'victory';
    broadcastState();
    renderAll();
  });

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    state.phase = 'lobby';
    broadcastState();
    renderAll();
  });

  // Topbar & Modals
  $('#btn-sound').addEventListener('click', () => {
    const muted = sound.toggleUserMute();
    $('#btn-sound').textContent = muted ? '🔇' : '🔊';
  });

  $('#btn-howto').addEventListener('click', () => $('#modal-howto').classList.remove('hidden'));
  $('#btn-close-howto').addEventListener('click', () => $('#modal-howto').classList.add('hidden'));

  $('#btn-custom-pack').addEventListener('click', () => $('#modal-custom').classList.remove('hidden'));
  $('#btn-close-custom').addEventListener('click', () => $('#modal-custom').classList.add('hidden'));
  $('#btn-clear-custom').addEventListener('click', () => {
    $('#custom-words-input').value = '';
    deck.setCustomCards([]);
    $('#custom-count').textContent = '0';
  });
  $('#btn-save-custom').addEventListener('click', () => {
    const raw = $('#custom-words-input').value;
    const parsed = deck.parseRaw(raw, 'custom');
    deck.setCustomCards(parsed);
    $('#custom-count').textContent = String(parsed.length);
    $('#deck-count').textContent = deck.getTotalCount().toLocaleString();
    $('#modal-custom').classList.add('hidden');
  });

  // Free4Talk Event Listeners
  window.addEventListener('free4talk:me', e => {
    me = e.detail.data || me;
    $('#room-status').textContent = bridge.isIframe ? 'Connected to Free4Talk' : 'Local Preview Mode';
    renderAll();
  });

  window.addEventListener('free4talk:participant-list', e => {
    participants = Array.isArray(e.detail.data) ? e.detail.data : [];
    syncRoster();
    if (isOwner() && state.phase === 'playing') {
      const hasOwner = participants.some(p => p.id === state.speakerId);
      if (!hasOwner && participants.length > 0) {
        state.speakerId = participants[0].id;
      }
    }
    if (isOwner()) broadcastState();
    renderAll();
  });

  window.addEventListener('free4talk:display-mode', e => {
    sound.setMinimized(e.detail.data === 'MINIMIZED');
  });

  window.addEventListener('free4talk:message', e => {
    const { from, data } = e.detail;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'STATE_SYNC' && !isOwner()) {
      state = data.state;
      renderAll();
    } else if (data.type === 'FX') {
      if (data.fx === 'BUZZER') triggerBuzzerEffect();
      if (data.fx === 'GOT_IT') sound.playGotIt();
      if (data.fx === 'CHAOS') sound.playChaos();
    } else if (data.type === 'AWARD' && data.award) {
      showAwardPopup(data.award);
    } else if (data.type === 'GUESS_TOAST' && data.msg) {
      showGuessToast(data.msg);
    } else if (data.type === 'GUESS_MISS' && data.msg) {
      $('#guess-feed').textContent = data.msg;
    } else if (data.type === 'ACTION' && isOwner()) {
      if (data.action === 'GOT_IT' && from === state.speakerId) handleGotIt();
      if (data.action === 'SKIP' && from === state.speakerId) handleSkip();
      if (data.action === 'BUZZER') handleBuzzer();
      if (data.action === 'GUESS' && data.text) handleTypedGuess(from, data.text);
      if (data.action === 'SWAP_TEAM' && data.targetId === from) {
        state.teams[from] = data.team === 'blue' ? 'blue' : 'red';
        broadcastState();
        renderLobby();
      }
    }
  });

  window.addEventListener('free4talk:ready', () => {
    renderAll();
  });

  bridge.sendReady();
})();
