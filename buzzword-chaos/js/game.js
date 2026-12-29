/**
 * BuzzWord Chaos - 20-Word Board, Fuzzy Spelling Match & Free4Talk Sync
 */
(function () {
  const bridge = window.Free4TalkBridge();
  const sound = new window.SoundFX();
  const deck = new window.WordDeck();

  const BOARD_SIZE = 20;

  const DIFF_POINTS = {
    easy: 10,
    normal: 20,
    hard: 30,
    extreme: 40,
    custom: 20,
  };

  const CHAOS_MODIFIERS = [
    { icon: '🤖', title: 'ROBOT MODE', desc: 'Speak like a monotone robot!' },
    { icon: '⚡', title: 'PANIC BOOST!', desc: 'Explain 3 words super fast!' },
    { icon: '🎓', title: 'PROFESSOR MODE', desc: 'Explain like a serious university lecture!' },
    { icon: '🍼', title: '5-YEAR-OLD MODE', desc: 'Explain using super simple baby words!' },
    { icon: '🎬', title: 'MOVIE TRAILER', desc: 'Speak in a dramatic epic movie voice!' },
    { icon: '🚫', title: 'FORBIDDEN LETTER: E', desc: 'Try not to use words with the letter E!' },
  ];

  function getCardPoints(card, isSuddenDeath) {
    const word = (card && card.word) || '';
    const compactLength = word.replace(/\s+/g, '').length;
    const base = DIFF_POINTS[(card && card.diff) || state.settings.diff] || 20;
    // Difficulty is the main value; longer/multi-part answers earn a small bonus.
    const lengthBonus = compactLength >= 13 ? 15 : compactLength >= 9 ? 10 : compactLength >= 5 ? 5 : 0;
    const phraseBonus = word.trim().includes(' ') ? 5 : 0;
    const points = Math.min(60, base + lengthBonus + phraseBonus);
    return isSuddenDeath ? points * 2 : points;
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

    // Keep typo tolerance generous enough for voice-room typing, but avoid
    // accepting unrelated long words just because their edit distance is large.
    const maxDist = t.length <= 3 ? 0 : t.length <= 8 ? 1 : 2;
    if (Math.abs(g.length - t.length) <= maxDist && maxDist > 0 && levenshtein(g, t) <= maxDist) {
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
  let lastBuzzerAt = 0;
  let lastRenderedPhase = 'lobby';

  let state = {
    phase: 'lobby', // 'lobby' | 'playing' | 'round_end' | 'victory'
    settings: {
      style: 'cipher', // 'cipher' (20-word board) | 'classic' (1-card stack)
      mode: 'party', // 'party' | 'team'
      diff: 'normal',
      roundTime: 90,
      totalRounds: 3,
      chaos: true,
      suddenDeath: true,
    },
    teams: {},
    scores: {},
    round: 1,
    turnOrder: [],
    turnIdx: 0,
    speakerId: '',
    timeLeft: 90,
    streak: 0,
    solvedCount: 0,
    isSuddenDeath: false,
    board: [], // Array of 20 cards
    selectedIdx: 0,
    activeChaos: null,
    victoryAward: null,
  };

  const $ = sel => document.querySelector(sel);
  const showScreen = name => {
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    $(`#screen-${name}`).classList.add('active');
  };

  const isOwner = () => me.role === 'OWNER';
  const otherIds = () => participants.map(p => p.id).filter(id => id !== me.id);
  const ownerIds = () => {
    const owners = participants.filter(p => p.role === 'OWNER').map(p => p.id);
    return owners.length > 0 ? owners : otherIds();
  };

  function broadcastState() {
    if (!isOwner()) return;
    bridge.sendTcp(otherIds(), { type: 'STATE_SYNC', state });
  }

  function broadcastEvent(payload) {
    bridge.sendTcp(otherIds(), payload);
  }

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

  function renderProfileChip(container, id, size = 26) {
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
        fontSize: '12.5px',
        fontWeight: '600',
        color: '#f8fafc',
        width: '110px',
        height: '18px',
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
      renderProfileChip(ident, p.id, 28);
      row.appendChild(ident);

      if (state.settings.mode === 'team') {
        const t = state.teams[p.id] || 'red';
        const teamBtn = document.createElement('button');
        teamBtn.type = 'button';
        teamBtn.className = `team-pill ${t}`;
        teamBtn.textContent = t === 'red' ? '🔴 Red' : '🔵 Blue';
        teamBtn.disabled = !isOwner() && p.id !== me.id;
        teamBtn.addEventListener('click', () => {
          sound.playClick();
          const next = t === 'red' ? 'blue' : 'red';
          if (isOwner()) {
            state.teams[p.id] = next;
            broadcastState();
            renderLobby();
          } else {
            bridge.sendTcp(ownerIds(), {
              type: 'ACTION',
              action: 'SWAP_TEAM',
              targetId: p.id,
              team: next,
            });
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

    document.querySelectorAll('#opt-style .mode-card').forEach(b => {
      b.classList.toggle('active', b.dataset.val === state.settings.style);
      b.disabled = !isOwner();
    });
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

    $('#btn-start-game').disabled = !isOwner() || participants.length < 2;
    $('#btn-custom-pack').disabled = !isOwner();
  }

  function renderScoreboard(targetEl, force = false) {
    const hash = JSON.stringify({
      mode: state.settings.mode,
      scores: state.scores,
      speakerId: state.speakerId,
      ids: participants.map(p => p.id),
    });
    if (!force && targetEl.dataset.scoreHash === hash) return;
    targetEl.dataset.scoreHash = hash;

    targetEl.innerHTML = '';
    if (state.settings.mode === 'team') {
      const redChip = document.createElement('div');
      redChip.className = 'score-chip';
      redChip.innerHTML = `🔴 Red: <strong>${state.scores.red || 0}</strong>`;
      const blueChip = document.createElement('div');
      blueChip.className = 'score-chip';
      blueChip.innerHTML = `🔵 Blue: <strong>${state.scores.blue || 0}</strong>`;
      targetEl.append(redChip, blueChip);
      return;
    }

    const roster = targetEl.id === 'victory-podium'
      ? [...participants].sort((a, b) => (state.scores[b.id] || 0) - (state.scores[a.id] || 0))
      : participants;
    roster.forEach(p => {
      const chip = document.createElement('div');
      chip.className = `score-chip ${p.id === state.speakerId ? 'active-turn' : ''}`;
      const prof = document.createElement('div');
      prof.className = 'player-identity';
      renderProfileChip(prof, p.id, 20);
      const pts = document.createElement('strong');
      pts.textContent = `${state.scores[p.id] || 0}`;
      chip.append(prof, pts);
      targetEl.appendChild(chip);
    });
  }

  function renderPlaying() {
    $('#hud-round').textContent = `R${state.round}/${state.settings.totalRounds} · T${state.turnIdx + 1}/${Math.max(1, state.turnOrder.length)}`;
    const diffEl = $('#hud-diff');
    if (state.isSuddenDeath) {
      diffEl.textContent = '💀 2×';
      diffEl.classList.add('sudden');
    } else {
      diffEl.textContent = state.settings.diff.toUpperCase();
      diffEl.classList.remove('sudden');
    }

    const solvedNow = state.board.filter(c => c.solved).length;
    const isClassic = state.settings.style === 'classic';
    $('#hud-solved').textContent = isClassic
      ? `${state.solvedCount} ✅`
      : `${solvedNow}/${state.board.length} ✅`;
    $('#hud-timer').textContent = state.timeLeft;
    $('#timer-box').classList.toggle('urgent', state.timeLeft <= 10);

    const barFill = $('#timer-bar-fill');
    if (barFill) {
      const pct = Math.max(0, Math.min(100, (state.timeLeft / (state.settings.roundTime || 90)) * 100));
      barFill.style.width = `${pct}%`;
      barFill.classList.toggle('urgent', state.timeLeft <= 10);
    }

    $('#btn-got-it').textContent = isClassic ? '✅ Got It!' : '✅ Mark Selected Solved';
    $('#word-board').classList.toggle('hidden', isClassic);
    $('#btn-end-early').classList.toggle('hidden', !isOwner());

    renderScoreboard($('#scoreboard-bar'));

    const spkProf = $('#speaker-profile');
    if (spkProf.dataset.lastId !== state.speakerId && state.speakerId) {
      renderProfileChip(spkProf, state.speakerId, 24);
      spkProf.dataset.lastId = state.speakerId;
    }

    const streakEl = $('#streak-badge');
    if (state.streak >= 2) {
      streakEl.textContent = `🔥 ${state.streak} Streak`;
      streakEl.classList.remove('hidden');
    } else {
      streakEl.classList.add('hidden');
    }

    const chaosEl = $('#chaos-banner');
    if (state.activeChaos) {
      $('#chaos-icon').textContent = state.activeChaos.icon;
      $('#chaos-title').textContent = state.activeChaos.title;
      $('#chaos-desc').textContent = state.activeChaos.desc;
      chaosEl.classList.remove('hidden');
    } else {
      chaosEl.classList.add('hidden');
    }

    // Role logic:
    // - Speaker: sees all 20 words + forbidden words, can mark any tile solved.
    // - In Team Battle:
    //     * Speaker's teammates see Guess bar + masked tiles (turn green when solved!).
    //     * Opposing team sees all 20 words + forbidden words + Buzzer (-5s)!
    // - In Party Mode:
    //     * Everyone else (non-speaker) sees Guess bar + masked tiles + Buzzer (-5s)!
    const amSpeaker = me.id === state.speakerId;
    const isTeamMode = state.settings.mode === 'team';
    const isOppositeTeam = isTeamMode && state.teams[me.id] !== state.teams[state.speakerId];
    const canSeeSecrets = amSpeaker || isOppositeTeam;
    const canTypeGuess = !amSpeaker && !isOppositeTeam;

    $('#spotlight-card').classList.toggle('hidden', !canSeeSecrets);
    $('#speaker-controls').classList.toggle('hidden', !amSpeaker);
    $('#watcher-controls').classList.toggle('hidden', !isOppositeTeam);
    $('#guesser-bar').classList.toggle('hidden', !canTypeGuess);
    $('#btn-buzzer-party').classList.toggle('hidden', isTeamMode);

    // Spotlight Card
    const spotCard = state.board[state.selectedIdx] || state.board[0];
    if (canSeeSecrets && spotCard) {
      $('#spot-cat').textContent = spotCard.category;
      $('#spot-pts').textContent = `+${spotCard.pts} PTS`;
      $('#spot-word').textContent = spotCard.solved ? `✅ ${spotCard.word}` : spotCard.word;
      const forbEl = $('#spot-forbidden');
      forbEl.innerHTML = '';
      spotCard.forbidden.forEach(w => {
        const sp = document.createElement('span');
        sp.textContent = `🚫 ${w}`;
        forbEl.appendChild(sp);
      });
    }

    // 20-Word Board Grid (only rebuild when board state or selection changes)
    const boardEl = $('#word-board');
    const boardHash = JSON.stringify({
      canSeeSecrets,
      amSpeaker,
      selectedIdx: state.selectedIdx,
      words: state.board.map(c => `${c.word}:${c.solved}:${c.typedRaw || ''}`),
    });
    if (boardEl.dataset.boardHash === boardHash) return;
    boardEl.dataset.boardHash = boardHash;
    boardEl.innerHTML = '';
    state.board.forEach((card, i) => {
      const tile = document.createElement('div');
      tile.className = `word-tile ${card.solved ? 'solved' : ''} ${
        canSeeSecrets && i === state.selectedIdx ? 'selected' : ''
      }`;

      const top = document.createElement('div');
      top.className = 'tile-top';
      const ptsClass = `pts-badge-${Math.min(50, Math.round(card.pts / 10) * 10)}`;
      top.innerHTML = `<span>#${i + 1} · ${card.category}</span><span class="tile-pts ${ptsClass}">+${card.pts}</span>`;
      tile.appendChild(top);

      const wordEl = document.createElement('div');
      wordEl.className = 'tile-word';
      if (canSeeSecrets || card.solved) {
        wordEl.textContent = card.solved ? `✅ ${card.word}` : card.word;
      } else {
        wordEl.textContent = '❓ ???';
      }
      tile.appendChild(wordEl);

      if (card.solved) {
        const doneEl = document.createElement('div');
        doneEl.className = 'tile-solved-badge';
        doneEl.textContent = card.wasCorrected
          ? `Fixed: "${card.typedRaw}"`
          : 'Guessed!';
        tile.appendChild(doneEl);
      } else if (canSeeSecrets) {
        const forb = document.createElement('div');
        forb.className = 'tile-forbid';
        forb.textContent = `🚫 ${card.forbidden.slice(0, 3).join(', ')}`;
        tile.appendChild(forb);

        if (amSpeaker) {
          const solveBtn = document.createElement('button');
          solveBtn.type = 'button';
          solveBtn.className = 'tile-solve-btn';
          solveBtn.textContent = '✅ Got It';
          solveBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            if (me.id !== state.speakerId || state.phase !== 'playing') return;
            if (isOwner()) solveBoardIndex(i);
            else {
              bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'SOLVE_IDX', idx: i });
            }
          });
          tile.appendChild(solveBtn);
        }
      }

      if (canSeeSecrets) {
        tile.addEventListener('click', () => {
          sound.playClick();
          state.selectedIdx = i;
          renderPlaying();
        });
      }

      boardEl.appendChild(tile);
    });
  }

  function renderRoundEnd() {
    $('#round-end-badge').textContent = state.isSuddenDeath ? '💀 Sudden Death!' : "⏱️ Time's Up!";
    $('#round-end-title').textContent =
      state.round >= state.settings.totalRounds && state.turnIdx + 1 >= state.turnOrder.length
        ? 'Final Scores Ready!'
        : 'Turn Complete!';
    $('#round-end-sub').textContent = isOwner()
      ? 'Catch your breath. The host can start the next turn when everyone is ready.'
      : 'Waiting for the host to start the next turn...';
    renderScoreboard($('#round-end-scores'));
    $('#btn-next-turn').disabled = !isOwner();
  }

  function getWinningLabel() {
    if (state.settings.mode === 'team') {
      const red = Number(state.scores.red || 0);
      const blue = Number(state.scores.blue || 0);
      return red === blue ? `It's a tie! Red ${red} · Blue ${blue}` : `${red > blue ? 'Red Team' : 'Blue Team'} wins!`;
    }
    const ranked = participants
      .map(p => ({ id: p.id, score: Number(state.scores[p.id] || 0) }))
      .sort((a, b) => b.score - a.score);
    if (!ranked.length) return 'Thanks for playing!';
    if (ranked.length > 1 && ranked[0].score === ranked[1].score) return `It's a tie at ${ranked[0].score} points!`;
    const winner = participants.find(p => p.id === ranked[0].id);
    return `${winner && winner.id === me.id ? 'You win' : 'Top score'}: ${ranked[0].score} points!`;
  }

  function renderVictory() {
    const award = state.victoryAward || window.AwardsEngine.getRandomVictoryAward();
    $('#victory-art').innerHTML = award.svg;
    $('#victory-tag').textContent = award.tag;
    $('#victory-title').textContent = award.title;
    $('#victory-caption').textContent = `${getWinningLabel()} ${award.caption}`;
    renderScoreboard($('#victory-podium'), true);
    $('#btn-play-again').disabled = !isOwner();
  }

  function finishGame() {
    stopTimer();
    state.phase = 'victory';
    state.victoryAward = window.AwardsEngine.getRandomVictoryAward();
    broadcastState();
    renderAll();
  }

  function renderAll() {
    const phaseChanged = state.phase !== lastRenderedPhase;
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
      if (phaseChanged) {
        localStats.wins += 1;
        saveStats(localStats);
        $('#local-wins').textContent = localStats.wins;
        sound.playVictory();
        window.AwardsEngine.launchConfetti(3200);
      }
    }
    lastRenderedPhase = state.phase;
  }

  function spawnFloatChip(msg) {
    const layer = $('#float-toast-layer');
    if (!layer) return;
    const chip = document.createElement('div');
    chip.className = 'float-chip';
    chip.textContent = msg;
    layer.appendChild(chip);
    setTimeout(() => chip.remove(), 1400);
  }

  function showGuessToast(msg) {
    spawnFloatChip(msg);
  }

  function showAwardPopup(award) {
    $('#award-svg').innerHTML = award.svg;
    $('#award-kicker').textContent = award.kicker;
    $('#award-title').textContent = award.title;
    $('#award-desc').textContent = award.desc;
    $('#award-overlay').classList.remove('hidden');
    sound.playAward();
    window.AwardsEngine.launchConfetti(1800);
    setTimeout(() => $('#award-overlay').classList.add('hidden'), 2400);
  }

  function triggerBuzzerEffect() {
    sound.playBuzzer();
    const card = $('#spotlight-card');
    card.classList.remove('buzzed');
    void card.offsetWidth;
    card.classList.add('buzzed');

    const pen = $('#penalty-float');
    pen.classList.remove('show');
    void pen.offsetWidth;
    pen.classList.add('show');
  }

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function dealBoard() {
    const count = state.settings.style === 'classic' ? 1 : BOARD_SIZE;
    const tiers = ['easy', 'normal', 'hard', 'extreme'];
    const baseIdx = Math.max(0, tiers.indexOf(state.settings.diff));
    const cards = [];
    for (let i = 0; i < count; i++) {
      // Mix nearby complexity tiers across the board so words have varied point values!
      let pickDiff = state.settings.diff;
      if (count > 1 && !state.isSuddenDeath) {
        const roll = Math.random();
        if (roll < 0.25 && baseIdx > 0) pickDiff = tiers[baseIdx - 1];
        else if (roll > 0.72 && baseIdx < tiers.length - 1) pickDiff = tiers[baseIdx + 1];
      }
      const c = deck.drawCard(pickDiff, state.isSuddenDeath);
      cards.push({
        ...c,
        pts: getCardPoints(c, state.isSuddenDeath),
        solved: false,
        typedRaw: null,
        wasCorrected: false,
      });
    }
    state.board = cards;
    state.selectedIdx = 0;
  }

  function startTurn() {
    stopTimer();
    lastBuzzerAt = 0;
    if (!state.turnOrder.length) {
      finishGame();
      return;
    }
    state.phase = 'playing';
    state.speakerId = state.turnOrder[state.turnIdx] || me.id;
    state.timeLeft = state.settings.roundTime;
    state.streak = 0;
    state.solvedCount = 0;
    state.isSuddenDeath =
      state.settings.suddenDeath && state.round === state.settings.totalRounds;
    state.activeChaos = state.settings.chaos
      ? CHAOS_MODIFIERS[Math.floor(Math.random() * CHAOS_MODIFIERS.length)]
      : null;

    dealBoard();
    sound.playStart();
    broadcastEvent({ type: 'FX', fx: 'START' });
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

  function solveBoardIndex(idx, guesserId = null, rawTyped = null, wasCorrected = false) {
    const card = state.board[idx];
    if (!card || card.solved) return;

    card.solved = true;
    card.typedRaw = rawTyped;
    card.wasCorrected = wasCorrected;

    const pts = card.pts;
    if (state.settings.mode === 'team') {
      const t = state.teams[state.speakerId] || 'red';
      state.scores[t] = (state.scores[t] || 0) + pts;
    } else if (guesserId && guesserId !== state.speakerId) {
      state.scores[guesserId] = (state.scores[guesserId] || 0) + pts;
      state.scores[state.speakerId] =
        (state.scores[state.speakerId] || 0) + Math.round(pts * 0.5);
    } else {
      state.scores[state.speakerId] = (state.scores[state.speakerId] || 0) + pts;
    }

    state.streak += 1;
    state.solvedCount += 1;
    if (state.streak > localStats.bestStreak) {
      localStats.bestStreak = state.streak;
      saveStats(localStats);
    }

    sound.playGotIt(state.streak);
    broadcastEvent({ type: 'FX', fx: 'GOT_IT', streak: state.streak });

    const toastMsg = rawTyped
      ? wasCorrected
        ? `✨ "${rawTyped}" → ${card.word} (+${pts})`
        : `✅ ${card.word} (+${pts})`
      : `✅ ${card.word} (+${pts})`;
    showGuessToast(toastMsg);
    broadcastEvent({ type: 'GUESS_TOAST', msg: toastMsg });

    if (state.streak > 0 && state.streak % 4 === 0) {
      const award = window.AwardsEngine.getRandomStreakAward();
      showAwardPopup(award);
      broadcastEvent({ type: 'AWARD', award });
    }

    // Move selection to next unsolved word
    const nextIdx = state.board.findIndex(c => !c.solved);
    if (nextIdx === -1) {
      // Cleared the board (or Classic card)! Deal next
      dealBoard();
      if (state.settings.style !== 'classic') {
        if (state.settings.chaos) {
          state.activeChaos = CHAOS_MODIFIERS[Math.floor(Math.random() * CHAOS_MODIFIERS.length)];
          sound.playChaos();
          broadcastEvent({ type: 'FX', fx: 'CHAOS' });
        }
        showGuessToast('🎉 ALL 20 CLEARED! Fresh 20 words dealt!');
        broadcastEvent({ type: 'GUESS_TOAST', msg: '🎉 ALL 20 CLEARED! Fresh 20 words dealt!' });
      }
    } else if (state.selectedIdx === idx) {
      state.selectedIdx = nextIdx;
    }

    broadcastState();
    renderAll();
  }

  function canPlayerGuess(playerId) {
    if (!playerId || playerId === state.speakerId) return false;
    if (state.settings.mode !== 'team') return true;
    return (state.teams[playerId] || 'red') === (state.teams[state.speakerId] || 'red');
  }

  function canPlayerBuzzer(playerId) {
    if (!playerId || playerId === state.speakerId) return false;
    if (state.settings.mode !== 'team') return true;
    return (state.teams[playerId] || 'red') !== (state.teams[state.speakerId] || 'red');
  }

  function handleTypedGuess(fromId, rawText) {
    if (state.phase !== 'playing' || !canPlayerGuess(fromId)) return;
    if (typeof rawText !== 'string' || rawText.length > 60) return;
    rawText = rawText.trim();
    if (!rawText) return;

    // Match against ANY unsolved card on the board (no serial order needed).
    for (let i = 0; i < state.board.length; i++) {
      const card = state.board[i];
      if (card.solved) continue;
      const { matched, corrected } = checkGuessMatch(rawText, card.word);
      if (matched) {
        solveBoardIndex(i, fromId, rawText.trim(), corrected);
        return;
      }
    }

    sound.playWrongGuess();
    const missMsg = `❌ "${rawText.trim()}" — not on board`;
    $('#guess-feed').textContent = missMsg;
    broadcastEvent({ type: 'GUESS_MISS', msg: missMsg });
  }

  function handleBuzzer(fromId) {
    if (state.phase !== 'playing' || !canPlayerBuzzer(fromId)) return;
    const now = Date.now();
    if (now - lastBuzzerAt < 1800) return;
    lastBuzzerAt = now;
    state.streak = 0;
    state.timeLeft = Math.max(0, state.timeLeft - 5);
    triggerBuzzerEffect();
    broadcastEvent({ type: 'FX', fx: 'BUZZER' });

    if (state.timeLeft <= 0) {
      stopTimer();
      state.phase = 'round_end';
    }
    broadcastState();
    renderAll();
  }

  function submitGuessInput() {
    const input = $('#guess-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    if (isOwner()) {
      handleTypedGuess(me.id, text);
    } else {
      bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'GUESS', text });
    }
    input.focus();
  }

  // Event Bindings
  document.querySelectorAll('#opt-style .mode-card').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isOwner()) return;
      sound.playClick();
      state.settings.style = btn.dataset.val;
      broadcastState();
      renderLobby();
    });
  });

  document.querySelectorAll('#opt-mode .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isOwner()) return;
      sound.playClick();
      state.settings.mode = btn.dataset.val;
      broadcastState();
      renderLobby();
    });
  });

  document.querySelectorAll('#opt-diff .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!isOwner()) return;
      sound.playClick();
      state.settings.diff = btn.dataset.val;
      broadcastState();
      renderLobby();
    });
  });

  $('#opt-time').addEventListener('change', e => {
    if (!isOwner()) return;
    state.settings.roundTime = Number(e.target.value) || 90;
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
    sound.ensureCtx();
    deck.resetSession();
    if (participants.length < 2) return;
    state.round = 1;
    state.turnIdx = 0;
    state.turnOrder = participants.map(p => p.id);
    // Randomize the first speaker so the room owner does not always go first.
    for (let i = state.turnOrder.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.turnOrder[i], state.turnOrder[j]] = [state.turnOrder[j], state.turnOrder[i]];
    }
    state.victoryAward = null;
    lastBuzzerAt = 0;
    state.scores = state.settings.mode === 'team' ? { red: 0, blue: 0 } : {};
    if (state.settings.mode === 'party') {
      participants.forEach(p => (state.scores[p.id] = 0));
    }
    startTurn();
  });

  $('#guess-form').addEventListener('submit', e => {
    e.preventDefault();
    submitGuessInput();
  });

  $('#guess-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitGuessInput();
    }
  });

  $('#btn-got-it').addEventListener('click', () => {
    if (me.id !== state.speakerId || state.phase !== 'playing') return;
    const idx = state.selectedIdx;
    if (isOwner()) solveBoardIndex(idx);
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'SOLVE_IDX', idx });
  });

  const triggerBuzzerClick = () => {
    if (!canPlayerBuzzer(me.id)) return;
    if (isOwner()) handleBuzzer(me.id);
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'BUZZER' });
  };
  $('#btn-buzzer').addEventListener('click', triggerBuzzerClick);
  $('#btn-buzzer-party').addEventListener('click', triggerBuzzerClick);

  $('#btn-next-turn').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    state.turnIdx += 1;
    if (state.turnIdx >= state.turnOrder.length) {
      state.turnIdx = 0;
      state.round += 1;
    }
    if (state.round > state.settings.totalRounds) {
      finishGame();
    } else {
      startTurn();
    }
  });

  $('#btn-end-early').addEventListener('click', () => {
    if (!isOwner()) return;
    finishGame();
  });

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    state.phase = 'lobby';
    broadcastState();
    renderAll();
  });

  $('#btn-sound').addEventListener('click', () => {
    const muted = sound.toggleUserMute();
    $('#btn-sound').textContent = muted ? '🔇' : '🔊';
    if (!muted) sound.playClick();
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

  // Free4Talk Listeners
  window.addEventListener('free4talk:me', e => {
    me = e.detail.data || me;
    $('#room-status').textContent = bridge.isIframe ? 'Connected to Free4Talk' : 'Local Preview Mode';
    renderAll();
  });

  window.addEventListener('free4talk:participant-list', e => {
    const previousIds = new Set(participants.map(p => p.id));
    participants = Array.isArray(e.detail.data) ? e.detail.data.filter(p => p && p.id) : [];
    syncRoster();

    if (isOwner() && state.phase !== 'lobby' && state.turnOrder.length) {
      const currentTurnIndex = state.turnIdx;
      const currentSpeakerStillHere = participants.some(p => p.id === state.speakerId);
      state.turnOrder = state.turnOrder.filter(id => participants.some(p => p.id === id));
      participants.forEach(p => {
        if (!previousIds.has(p.id) && !state.turnOrder.includes(p.id)) state.turnOrder.push(p.id);
      });
      if (!currentSpeakerStillHere) {
        if (state.phase === 'playing') {
          stopTimer();
          state.phase = 'round_end';
          state.timeLeft = 0;
        }
        state.turnIdx = Math.max(-1, Math.min(currentTurnIndex - 1, state.turnOrder.length - 1));
      } else {
        state.turnIdx = state.turnOrder.indexOf(state.speakerId);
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
      if (!data.state || !['lobby', 'playing', 'round_end', 'victory'].includes(data.state.phase)) return;
      state = data.state;
      if (Number(state.streak || 0) > localStats.bestStreak) {
        localStats.bestStreak = Number(state.streak || 0);
        saveStats(localStats);
      }
      renderAll();
    } else if (data.type === 'FX') {
      if (data.fx === 'START') sound.playStart();
      if (data.fx === 'BUZZER') triggerBuzzerEffect();
      if (data.fx === 'GOT_IT') {
        sound.playGotIt(data.streak || 1);
      }
      if (data.fx === 'CHAOS') sound.playChaos();
    } else if (data.type === 'AWARD' && data.award) {
      showAwardPopup(data.award);
    } else if (data.type === 'GUESS_TOAST' && data.msg) {
      showGuessToast(data.msg);
    } else if (data.type === 'GUESS_MISS' && data.msg) {
      sound.playWrongGuess();
      $('#guess-feed').textContent = data.msg;
    } else if (data.type === 'ACTION' && isOwner()) {
      const isRoomPlayer = participants.some(p => p.id === from);
      if (!isRoomPlayer) return;
      if (data.action === 'SOLVE_IDX' && from === state.speakerId && Number.isInteger(data.idx)) solveBoardIndex(data.idx);
      if (data.action === 'BUZZER') handleBuzzer(from);
      if (data.action === 'GUESS' && typeof data.text === 'string') handleTypedGuess(from, data.text);
      if (data.action === 'SWAP_TEAM' && data.targetId === from && state.phase === 'lobby') {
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
