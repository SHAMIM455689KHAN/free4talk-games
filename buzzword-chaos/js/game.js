/**
 * BuzzWord Cipher - Clean 16-Word Multiplayer Game Engine (Free4Talk Compliant)
 */
(function () {
  const bridge = window.Free4TalkBridge();
  const sound = new window.SoundFX();
  const deck = new window.WordDeck();

  const BOARD_SIZE = 16;
  const RING_CIRC = 2 * Math.PI * 17; // 106.8

  const DIFF_POINTS = {
    easy: 10,
    normal: 20,
    hard: 30,
    extreme: 40,
    custom: 20,
  };

  function getCardPoints(card) {
    const wordLen = card && card.word ? card.word.replace(/\s+/g, '').length : 5;
    let pts = DIFF_POINTS[(card && card.diff) || 'normal'] || 20;
    if (state.settings.diff === 'mixed') {
      if (wordLen >= 10 && pts < 40) pts += 10;
      else if (wordLen <= 4 && pts > 10) pts -= 10;
    }
    return pts;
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
    const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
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
    $(`#screen-${name}`).classList.add('active');
  };

  let me = { id: '', role: 'GUEST' };
  let participants = [];
  let timerHandle = null;
  let countdownHandle = null;

  let state = {
    phase: 'lobby', // 'lobby' | 'preturn' | 'countdown' | 'playing' | 'round_end' | 'victory'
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
    roundScores: {}, // delta earned this turn
    round: 1,
    turnOrder: [],
    turnIdx: 0,
    speakerId: '',
    countdown: 3,
    timeLeft: 90,
    streak: 0,
    board: [], // 16 cards
    guessFeed: [], // { whoId, text, hit, pts, descBonus }
    roundTotalPts: 0,
    customCount: 0,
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
        state.teams[p.id] = idx % 2 === 0 ? 't1' : 't2';
      }
      if (state.settings.mode === 'party' && state.scores[p.id] === undefined) {
        state.scores[p.id] = 0;
      }
    });
  }

  function renderProfileChip(container, id, size = 28) {
    container.innerHTML = '';
    const av = document.createElement('div');
    av.className = 'avatar-wrap';
    av.style.width = `${size}px`;
    av.style.height = `${size}px`;
    av.appendChild(
      bridge.createClientIframe('avatar', id, { width: `${size}px`, height: `${size}px` })
    );

    const nm = document.createElement('div');
    nm.className = 'name-wrap';
    nm.appendChild(
      bridge.createClientIframe('name', id, {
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
      const t = state.teams[me.id] || 't1';
      return state.scores[t] || 0;
    }
    return state.scores[me.id] || 0;
  }

  function renderTopBar() {
    const isActive = state.phase === 'playing';
    $('#top-lobby-label').classList.toggle('hidden', isActive);
    $('#top-timer-strip').classList.toggle('hidden', !isActive);

    if (!isActive) {
      const labels = {
        lobby: `Lobby · ${participants.length} ${participants.length === 1 ? 'player' : 'players'}`,
        preturn: `Round ${state.round}/${state.settings.totalRounds}`,
        countdown: 'Starting…',
        round_end: `Round ${state.round} done`,
        victory: 'Match complete',
      };
      $('#top-lobby-label').textContent = labels[state.phase] || 'BuzzWord Cipher';
      return;
    }

    $('#hud-clock').textContent = formatClock(state.timeLeft);
    $('#hud-round-text').textContent = `R${state.round}/${state.settings.totalRounds}`;
    $('#hud-my-score').innerHTML = `You <strong>${getMyScore()}</strong>`;

    const pct = Math.max(0, Math.min(1, state.timeLeft / Math.max(1, state.settings.roundTime)));
    const fg = $('#ring-fg');
    if (fg) {
      fg.style.strokeDashoffset = String(RING_CIRC * (1 - pct));
    }
    $('#ring-timer').classList.toggle('urgent', state.timeLeft <= 10);
  }

  function renderLobby() {
    const isTeam = state.settings.mode === 'team';
    $('#player-count-pill').textContent = `${participants.length}/16`;
    $('#lobby-solo-box').classList.toggle('hidden', isTeam);
    $('#lobby-teams-box').classList.toggle('hidden', !isTeam);
    $('#host-badge-note').textContent = isOwner() ? "You're the host" : 'Host controls';

    const buildRow = p => {
      const row = document.createElement('div');
      row.className = 'player-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      renderProfileChip(ident, p.id, 30);
      row.appendChild(ident);
      if (p.role === 'OWNER') {
        const badge = document.createElement('span');
        badge.className = 'host-tag';
        badge.textContent = 'HOST';
        row.appendChild(badge);
      }
      return row;
    };

    if (!isTeam) {
      const list = $('#lobby-players');
      list.innerHTML = '';
      participants.forEach(p => list.appendChild(buildRow(p)));
    } else {
      const t1 = participants.filter(p => (state.teams[p.id] || 't1') === 't1');
      const t2 = participants.filter(p => state.teams[p.id] === 't2');
      $('#t1-count').textContent = `${t1.length}/8`;
      $('#t2-count').textContent = `${t2.length}/8`;
      const l1 = $('#team-1-list');
      const l2 = $('#team-2-list');
      l1.innerHTML = '';
      l2.innerHTML = '';
      t1.forEach(p => l1.appendChild(buildRow(p)));
      t2.forEach(p => l2.appendChild(buildRow(p)));
    }

    $('#opt-rounds').value = String(state.settings.totalRounds);
    $('#opt-time').value = String(state.settings.roundTime);
    $('#opt-diff').value = state.settings.diff;
    $('#opt-mode').value = state.settings.mode;
    $('#opt-typos').value = state.settings.typos;
    $('#opt-desc-pts').value = state.settings.descPts;
    $('#custom-count').textContent = String(state.customCount || 0);

    ['#opt-rounds', '#opt-time', '#opt-diff', '#opt-mode', '#opt-typos', '#opt-desc-pts', '#btn-open-custom'].forEach(
      sel => {
        const el = $(sel);
        if (el) el.disabled = !isOwner();
      }
    );

    const diffLabel = {
      easy: 'Easy words score 10 points each.',
      normal: 'Normal words score 20 points each.',
      hard: 'Hard words score 30 points each.',
      extreme: 'Extreme words score 40 points each.',
      mixed: 'Mixed words score 10–40 points by complexity.',
    };
    $('#settings-summary').textContent = diffLabel[state.settings.diff] || '';

    const canStart = isOwner() && participants.length >= 1;
    $('#btn-start-game').disabled = !canStart;
    $('#start-helper').textContent = isOwner()
      ? participants.length < 2
        ? 'You can preview solo or invite friends into this Free4Talk room.'
        : `${participants.length} players ready!`
      : 'Waiting for the host to start…';
  }

  function renderPreturn() {
    const amSpeaker = me.id === state.speakerId;
    $('#preturn-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} · ${state.settings.roundTime} SEC`;
    $('#preturn-title').textContent = amSpeaker ? "You're describing" : 'Get ready to guess';
    $('#preturn-sub').textContent = amSpeaker
      ? "Describe as many words as you can. Don't say the word itself."
      : 'Listen closely on voice chat and type any word from the 16-word board.';

    const spkChip = $('#preturn-speaker-chip');
    spkChip.classList.toggle('hidden', amSpeaker);
    if (!amSpeaker && state.speakerId) {
      renderProfileChip(spkChip, state.speakerId, 26);
    }

    const canTrigger = amSpeaker || isOwner();
    $('#btn-begin-turn').classList.toggle('hidden', !canTrigger);
    $('#preturn-wait').classList.toggle('hidden', canTrigger);
  }

  function renderCountdown() {
    $('#countdown-num').textContent = String(Math.max(1, state.countdown));
  }

  function renderSideScores() {
    const el = $('#side-scores');
    const hash = JSON.stringify({
      mode: state.settings.mode,
      scores: state.scores,
      ids: participants.map(p => p.id),
    });
    if (el.dataset.hash === hash) return;
    el.dataset.hash = hash;
    el.innerHTML = '';

    if (state.settings.mode === 'team') {
      [
        ['t1', 'Team 1', '#1cb8ff'],
        ['t2', 'Team 2', '#fb7185'],
      ].forEach(([key, label, color]) => {
        const row = document.createElement('div');
        row.className = 'score-row';
        row.innerHTML = `<span style="color:${color};font-weight:700">${label}</span><span class="score-num">${
          state.scores[key] || 0
        }</span>`;
        el.appendChild(row);
      });
      return;
    }

    const sorted = [...participants].sort(
      (a, b) => (state.scores[b.id] || 0) - (state.scores[a.id] || 0)
    );
    sorted.forEach(p => {
      const row = document.createElement('div');
      row.className = 'score-row';
      const ident = document.createElement('div');
      ident.className = 'player-ident';
      renderProfileChip(ident, p.id, 24);
      const num = document.createElement('span');
      num.className = 'score-num';
      num.textContent = String(state.scores[p.id] || 0);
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

    feed.slice(-12).forEach(item => {
      const row = document.createElement('div');
      row.className = `feed-row ${item.hit ? 'hit' : 'miss'}`;
      const left = document.createElement('span');
      if (item.hit) {
        left.textContent = item.text;
      } else {
        left.innerHTML = `<span class="feed-who">${item.whoId === me.id ? 'You' : 'Guess'}</span>${item.text}`;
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
    const amSpeaker = me.id === state.speakerId;
    const isTeam = state.settings.mode === 'team';
    const isOppTeam = isTeam && state.teams[me.id] !== state.teams[state.speakerId];
    const canSeeWords = amSpeaker || isOppTeam;
    const canGuess = !amSpeaker && !isOppTeam;

    const solvedCount = state.board.filter(c => c.solved).length;
    const leftCount = Math.max(0, state.board.length - solvedCount);

    $('#board-role-label').textContent = amSpeaker
      ? 'Describe any word'
      : isOppTeam
      ? 'Watch for forbidden words'
      : 'Guess any word on the board';
    $('#board-right-stat').textContent = amSpeaker
      ? `+${state.roundTotalPts} so far`
      : `${leftCount} / ${state.board.length} left`;

    $('#guess-form').classList.toggle('hidden', !canGuess);
    $('#btn-buzzer').classList.toggle('hidden', amSpeaker);
    $('#btn-end-game').classList.toggle('hidden', !isOwner());
    $('#feed-turn-label').textContent =
      state.guessFeed.length === 0
        ? 'Guesses will appear here'
        : `Round ${state.round} · Live guesses`;

    renderSideScores();
    renderGuessFeed($('#guess-feed'));

    const boardEl = $('#word-board');
    const boardHash = JSON.stringify({
      canSeeWords,
      amSpeaker,
      cards: state.board.map(c => `${c.word}:${c.solved}:${c.pts}:${c.typedRaw || ''}`),
    });
    if (boardEl.dataset.hash === boardHash) return;
    boardEl.dataset.hash = boardHash;
    boardEl.innerHTML = '';

    state.board.forEach((card, i) => {
      const tile = document.createElement('div');
      const isGold = card.pts >= 30;
      if (!canSeeWords && !card.solved) {
        tile.className = 'cipher-tile mystery';
        tile.textContent = '?';
      } else {
        tile.className = `cipher-tile ${isGold ? 'tier-gold' : ''} ${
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
          tile.title = 'Tap to mark solved if guessed on voice chat';
          tile.addEventListener('click', () => {
            if (isOwner()) solveTile(i);
            else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'SOLVE_IDX', idx: i });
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
        const delta = state.roundScores[r.key] || 0;
        el.innerHTML = `<div class="player-ident"><span class="lb-rank">${
          idx + 1
        }</span><strong style="color:${r.color}">${r.label}</strong></div>
          <div class="lb-right">${
            delta > 0 ? `<span class="lb-delta">+${delta}</span>` : ''
          }<span class="lb-total">${state.scores[r.key] || 0}</span></div>`;
        targetEl.appendChild(el);
      });
      return;
    }

    const sorted = [...participants].sort(
      (a, b) => (state.scores[b.id] || 0) - (state.scores[a.id] || 0)
    );
    sorted.forEach((p, idx) => {
      const el = document.createElement('div');
      el.className = `lb-row ${idx === 0 ? 'first' : ''}`;
      const left = document.createElement('div');
      left.className = 'player-ident';
      const rank = document.createElement('span');
      rank.className = 'lb-rank';
      rank.textContent = String(idx + 1);
      const prof = document.createElement('div');
      prof.className = 'player-ident';
      renderProfileChip(prof, p.id, 24);
      left.append(rank, prof);

      const right = document.createElement('div');
      right.className = 'lb-right';
      const delta = state.roundScores[p.id] || 0;
      if (delta > 0) {
        const dEl = document.createElement('span');
        dEl.className = 'lb-delta';
        dEl.textContent = `+${delta}`;
        right.appendChild(dEl);
      }
      const tot = document.createElement('span');
      tot.className = 'lb-total';
      tot.textContent = String(state.scores[p.id] || 0);
      right.appendChild(tot);

      el.append(left, right);
      targetEl.appendChild(el);
    });
  }

  function renderRoundEnd() {
    const found = state.board.filter(c => c.solved).length;
    const missed = state.board.length - found;
    $('#sum-kicker').textContent = `ROUND ${state.round} OF ${state.settings.totalRounds} COMPLETE`;
    $('#sum-total-pts').textContent = `+${state.roundTotalPts}`;
    $('#sum-found-sub').textContent = `${found} of ${state.board.length} words found`;
    $('#sum-words-ratio').textContent = `${found} found · ${missed} missed`;

    const pills = $('#sum-pills');
    pills.innerHTML = '';
    const myDelta =
      state.settings.mode === 'team'
        ? state.roundScores[state.teams[me.id] || 't1'] || 0
        : state.roundScores[me.id] || 0;
    const p1 = document.createElement('span');
    p1.className = 'sum-pill blue';
    p1.textContent = `You +${myDelta}`;
    pills.appendChild(p1);

    const descBonus = state.roundScores[state.speakerId] || 0;
    if (descBonus > 0 && state.settings.mode === 'party') {
      const p2 = document.createElement('span');
      p2.className = 'sum-pill gold';
      p2.textContent = `Describer +${descBonus}`;
      pills.appendChild(p2);
    }

    const isLast =
      state.round >= state.settings.totalRounds &&
      state.turnIdx + 1 >= Math.max(1, state.turnOrder.length);
    $('#next-turn-meta').textContent = isLast ? 'All turns finished' : `Next up`;
    $('#next-turn-who').textContent = isLast ? 'See final winner' : 'Ready for next turn';
    $('#btn-next-turn').textContent = isLast
      ? 'Show winner →'
      : `Start round ${
          state.turnIdx + 1 >= state.turnOrder.length ? state.round + 1 : state.round
        } →`;
    $('#btn-next-turn').disabled = !isOwner();

    renderLeaderboard($('#sum-leaderboard'));

    const grid = $('#sum-words-grid');
    grid.innerHTML = '';
    state.board.forEach(c => {
      const tile = document.createElement('div');
      tile.className = `sum-word-tile ${c.solved ? 'found' : ''}`;
      tile.innerHTML = `<div class="w">${c.word}</div><div class="m">${
        c.solved ? `✓ +${c.pts}` : `missed · ${c.pts}`
      }</div>`;
      grid.appendChild(tile);
    });

    $('#btn-toggle-guesses').textContent = `Show everyone's guesses (${state.guessFeed.length})`;
    renderGuessFeed($('#sum-all-guesses'));
  }

  function renderVictory() {
    const award = window.AwardsEngine.getRandomVictoryAward();
    $('#victory-art').innerHTML = award.svg;
    $('#victory-tag').textContent = award.tag;
    $('#victory-title').textContent = award.title;
    $('#victory-caption').textContent = award.caption;
    renderLeaderboard($('#victory-podium'));
    $('#btn-play-again').disabled = !isOwner();
    sound.playVictory();
    window.AwardsEngine.launchConfetti(3200);
  }

  function renderAll() {
    renderTopBar();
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

  function spawnFloatChip(msg) {
    const layer = $('#float-toast-layer');
    if (!layer) return;
    const chip = document.createElement('div');
    chip.className = 'float-chip';
    chip.textContent = msg;
    layer.appendChild(chip);
    setTimeout(() => chip.remove(), 1400);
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

  function dealBoard() {
    const tiers = ['easy', 'normal', 'hard', 'extreme'];
    const cards = [];
    for (let i = 0; i < BOARD_SIZE; i++) {
      let pickDiff = state.settings.diff;
      if (state.settings.diff === 'mixed') {
        pickDiff = tiers[i % tiers.length];
      }
      const c = deck.drawCard(pickDiff, false);
      cards.push({
        word: c.word,
        diff: c.diff,
        pts: getCardPoints(c),
        solved: false,
        typedRaw: null,
        wasCorrected: false,
      });
    }
    state.board = cards;
  }

  function startCountdownAndPlay() {
    clearTimers();
    state.phase = 'countdown';
    state.countdown = 3;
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
        dealBoard();
        broadcastState();
        renderAll();

        timerHandle = setInterval(() => {
          if (!isOwner() || state.phase !== 'playing') {
            clearTimers();
            return;
          }
          state.timeLeft = Math.max(0, state.timeLeft - 1);
          if (state.timeLeft > 0 && state.timeLeft <= 10) {
            sound.playTick();
          }
          if (state.timeLeft <= 0) {
            clearTimers();
            state.phase = 'round_end';
            sound.playRoundEnd();
            broadcastEvent({ type: 'FX', fx: 'ROUND_END' });
          }
          broadcastState();
          renderAll();
        }, 1000);
      }
    }, 900);
  }

  function solveTile(idx, guesserId = null, rawTyped = null, wasCorrected = false) {
    const card = state.board[idx];
    if (!card || card.solved) return;

    card.solved = true;
    card.typedRaw = rawTyped;
    card.wasCorrected = wasCorrected;

    const pts = card.pts;
    let descBonus = 0;

    if (state.settings.mode === 'team') {
      const t = state.teams[state.speakerId] || 't1';
      state.scores[t] = (state.scores[t] || 0) + pts;
      state.roundScores[t] = (state.roundScores[t] || 0) + pts;
      state.roundTotalPts += pts;
    } else if (guesserId && guesserId !== state.speakerId) {
      state.scores[guesserId] = (state.scores[guesserId] || 0) + pts;
      state.roundScores[guesserId] = (state.roundScores[guesserId] || 0) + pts;
      state.roundTotalPts += pts;

      if (state.settings.descPts === 'half') {
        descBonus = Math.round(pts * 0.5);
        state.scores[state.speakerId] = (state.scores[state.speakerId] || 0) + descBonus;
        state.roundScores[state.speakerId] =
          (state.roundScores[state.speakerId] || 0) + descBonus;
        state.roundTotalPts += descBonus;
      }
    } else {
      state.scores[state.speakerId] = (state.scores[state.speakerId] || 0) + pts;
      state.roundScores[state.speakerId] = (state.roundScores[state.speakerId] || 0) + pts;
      state.roundTotalPts += pts;
    }

    state.streak += 1;
    sound.playHit(state.streak);
    broadcastEvent({ type: 'FX', fx: 'HIT', streak: state.streak });

    const chipMsg = rawTyped
      ? wasCorrected
        ? `+${pts} ${card.word} (fixed "${rawTyped}")`
        : `+${pts} ${card.word}`
      : `+${pts} ${card.word}`;
    spawnFloatChip(chipMsg);
    broadcastEvent({ type: 'TOAST', msg: chipMsg });

    state.guessFeed.push({
      whoId: guesserId || state.speakerId,
      text: wasCorrected
        ? `✓ Found ${card.word} (typed "${rawTyped}")`
        : `✓ Found ${card.word}`,
      hit: true,
      pts,
      descBonus,
    });
    if (state.guessFeed.length > 30) state.guessFeed = state.guessFeed.slice(-30);

    // If all 16 solved, automatically end the round cleanly!
    if (state.board.every(c => c.solved)) {
      clearTimers();
      state.phase = 'round_end';
      sound.playRoundEnd();
      broadcastEvent({ type: 'FX', fx: 'ROUND_END' });
    }

    broadcastState();
    renderAll();
  }

  function handleTypedGuess(fromId, rawText) {
    if (state.phase !== 'playing') return;
    if (fromId === state.speakerId) return;
    const allowTypos = state.settings.typos === 'allowed';

    for (let i = 0; i < state.board.length; i++) {
      const card = state.board[i];
      if (card.solved) continue;
      const { matched, corrected } = checkGuessMatch(rawText, card.word, allowTypos);
      if (matched) {
        solveTile(i, fromId, rawText.trim(), corrected);
        return;
      }
    }

    sound.playMiss();
    state.guessFeed.push({
      whoId: fromId,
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
    state.timeLeft = Math.max(0, state.timeLeft - 5);
    sound.playBuzzer();
    const board = $('#word-board');
    board.classList.remove('shake');
    void board.offsetWidth;
    board.classList.add('shake');
    broadcastEvent({ type: 'FX', fx: 'BUZZER' });

    if (state.timeLeft <= 0) {
      clearTimers();
      state.phase = 'round_end';
    }
    broadcastState();
    renderAll();
  }

  function submitGuess() {
    const input = $('#guess-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    if (isOwner()) handleTypedGuess(me.id, text);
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
      state.teams[me.id] = team;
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
    state.turnIdx = 0;
    state.turnOrder = participants.map(p => p.id);
    state.speakerId = state.turnOrder[0] || me.id;
    state.scores = state.settings.mode === 'team' ? { t1: 0, t2: 0 } : {};
    if (state.settings.mode === 'party') {
      participants.forEach(p => (state.scores[p.id] = 0));
    }
    state.phase = 'preturn';
    broadcastState();
    renderAll();
  });

  $('#btn-begin-turn').addEventListener('click', () => {
    sound.ensureCtx();
    if (isOwner()) startCountdownAndPlay();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'START_TURN' });
  });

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

  $('#btn-buzzer').addEventListener('click', () => {
    if (isOwner()) handleBuzzer();
    else bridge.sendTcp(ownerIds(), { type: 'ACTION', action: 'BUZZER' });
  });

  $('#btn-end-game').addEventListener('click', () => {
    if (!isOwner()) return;
    clearTimers();
    state.phase = 'victory';
    broadcastState();
    renderAll();
  });

  $('#btn-next-turn').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    state.turnIdx += 1;
    if (state.turnIdx >= state.turnOrder.length) {
      state.turnIdx = 0;
      state.round += 1;
    }
    if (state.round > state.settings.totalRounds) {
      state.phase = 'victory';
    } else {
      state.speakerId = state.turnOrder[state.turnIdx] || me.id;
      state.phase = 'preturn';
    }
    broadcastState();
    renderAll();
  });

  $('#btn-play-again').addEventListener('click', () => {
    if (!isOwner()) return;
    sound.playClick();
    state.phase = 'lobby';
    broadcastState();
    renderAll();
  });

  $('#btn-toggle-guesses').addEventListener('click', () => {
    $('#sum-all-guesses').classList.toggle('hidden');
  });

  // Modals & Audio Toggle
  $('#btn-sound').addEventListener('click', () => {
    const muted = sound.toggleUserMute();
    $('#btn-sound').textContent = muted ? '🔇' : '🔊';
    if (!muted) sound.playClick();
  });
  $('#btn-menu').addEventListener('click', () => $('#modal-menu').classList.remove('hidden'));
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
    const parsed = lines.map(line => {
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
    }).filter(c => c.word);
    deck.setCustomCards(parsed);
    state.customCount = parsed.length;
    $('#custom-count').textContent = String(parsed.length);
    $('#modal-custom').classList.add('hidden');
    broadcastState();
  });

  // ================= FREE4TALK BRIDGE =================
  window.addEventListener('free4talk:me', e => {
    me = e.detail.data || me;
    renderAll();
  });

  window.addEventListener('free4talk:participant-list', e => {
    participants = Array.isArray(e.detail.data) ? e.detail.data : [];
    syncRoster();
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
      }
    } else if (data.type === 'TOAST' && data.msg) {
      spawnFloatChip(data.msg);
    } else if (data.type === 'ACTION' && isOwner()) {
      if (data.action === 'START_TURN' && from === state.speakerId) startCountdownAndPlay();
      if (data.action === 'SOLVE_IDX' && from === state.speakerId) solveTile(data.idx);
      if (data.action === 'GUESS' && data.text) handleTypedGuess(from, data.text);
      if (data.action === 'BUZZER') handleBuzzer();
      if (data.action === 'JOIN_TEAM') {
        state.teams[from] = data.team === 't2' ? 't2' : 't1';
        broadcastState();
        renderLobby();
      }
    }
  });

  window.addEventListener('free4talk:ready', () => renderAll());

  bridge.sendReady();
})();
