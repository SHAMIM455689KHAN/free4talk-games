/**
 * BuzzWord Chaos - Unique Victory Titles, Streak Badges, SVG Art & Confetti
 */
window.AwardsEngine = (function () {
  const SVG_ART = {
    oscar: `<svg viewBox="0 0 120 120" width="88" height="88">
      <circle cx="60" cy="60" r="54" fill="#fbbf24" opacity="0.18"/>
      <path d="M44 96h32l-4-12H48l-4 12z" fill="#92400e"/>
      <rect x="40" y="96" width="40" height="10" rx="3" fill="#78350f"/>
      <path d="M52 84l2-34c-6-3-10-9-10-16 0-9 7-16 16-16s16 7 16 16c0 7-4 13-10 16l2 34H52z" fill="#fbbf24" stroke="#f59e0b" stroke-width="3"/>
      <circle cx="55" cy="31" r="2.5" fill="#78350f"/><circle cx="65" cy="31" r="2.5" fill="#78350f"/>
      <path d="M54 38q6 5 12 0" stroke="#78350f" stroke-width="2.5" fill="none" stroke-linecap="round"/>
      <text x="20" y="28" font-size="16">✨</text><text x="86" y="34" font-size="16">🌟</text>
    </svg>`,
    brain: `<svg viewBox="0 0 120 120" width="88" height="88">
      <circle cx="60" cy="60" r="54" fill="#ec4899" opacity="0.18"/>
      <path d="M36 66c-8-2-12-10-10-18 2-7 8-11 14-11 2-8 10-14 20-14s18 6 20 14c6 0 12 4 14 11 2 8-2 16-10 18 2 7-3 15-11 16-4 5-10 7-13 7s-9-2-13-7c-8-1-13-9-11-16z" fill="#f472b6" stroke="#db2777" stroke-width="3"/>
      <path d="M60 25v62M42 48q10 6 18 0M60 54q10 6 18 0" stroke="#9d174d" stroke-width="2.5" fill="none" stroke-linecap="round"/>
      <text x="82" y="28" font-size="18">⚡</text><text x="20" y="30" font-size="16">💡</text>
    </svg>`,
    mic: `<svg viewBox="0 0 120 120" width="88" height="88">
      <circle cx="60" cy="60" r="54" fill="#38bdf8" opacity="0.18"/>
      <rect x="46" y="22" width="28" height="44" rx="14" fill="#e2e8f0" stroke="#38bdf8" stroke-width="3"/>
      <path d="M36 54c0 14 11 24 24 24s24-10 24-24" stroke="#facc15" stroke-width="4" fill="none" stroke-linecap="round"/>
      <line x1="60" y1="78" x2="60" y2="98" stroke="#facc15" stroke-width="5" stroke-linecap="round"/>
      <line x1="44" y1="98" x2="76" y2="98" stroke="#facc15" stroke-width="5" stroke-linecap="round"/>
      <text x="82" y="34" font-size="18">🔥</text>
    </svg>`,
    crown: `<svg viewBox="0 0 120 120" width="88" height="88">
      <circle cx="60" cy="60" r="54" fill="#a855f7" opacity="0.18"/>
      <path d="M24 82L18 40l24 18 18-28 18 28 24-18-6 42H24z" fill="#facc15" stroke="#eab308" stroke-width="3" stroke-linejoin="round"/>
      <rect x="24" y="84" width="72" height="10" rx="4" fill="#eab308"/>
      <circle cx="60" cy="30" r="5" fill="#ec4899"/>
      <circle cx="18" cy="38" r="4" fill="#38bdf8"/>
      <circle cx="102" cy="38" r="4" fill="#38bdf8"/>
    </svg>`,
    rocket: `<svg viewBox="0 0 120 120" width="88" height="88">
      <circle cx="60" cy="60" r="54" fill="#22c55e" opacity="0.18"/>
      <path d="M60 18c16 14 20 34 18 54H42c-2-20 2-40 18-54z" fill="#f8fafc" stroke="#38bdf8" stroke-width="3"/>
      <circle cx="60" cy="46" r="8" fill="#38bdf8"/>
      <path d="M42 58l-12 16h12zM78 58l12 16H78z" fill="#ef4444"/>
      <path d="M50 72l10 26 10-26z" fill="#f97316"/>
    </svg>`,
  };

  const STREAK_AWARDS = [
    {
      art: 'oscar',
      kicker: 'STREAK AWARD',
      title: 'Take This Oscar! 🏆',
      desc: 'Best Explaining Performance of the Night!',
    },
    {
      art: 'brain',
      kicker: 'BIG BRAIN',
      title: '1000 IQ Unlocked! 🧠',
      desc: 'Sharp clues, zero hesitation.',
    },
    {
      art: 'mic',
      kicker: 'ON FIRE',
      title: 'Mic Drop Legend! 🎤',
      desc: 'That streak is unreal!',
    },
    {
      art: 'rocket',
      kicker: 'SPEED RUN',
      title: 'Warp Speed! 🚀',
      desc: 'Clearing words faster than anyone else.',
    },
    {
      art: 'crown',
      kicker: 'UNSTOPPABLE',
      title: 'Word Boss! 👑',
      desc: 'Not even the buzzer could stop that run.',
    },
  ];

  const VICTORY_AWARDS = [
    {
      art: 'oscar',
      tag: '🏆 MATCH CHAMPION',
      title: 'Winner Winner Doggy Dinner! 🌭',
      caption: 'Absolute victory! Give this champion the trophy.',
    },
    {
      art: 'crown',
      tag: '👑 SUPREME WINNER',
      title: 'Take The Golden Crown!',
      caption: 'Top scorer of the entire room—unmatched energy!',
    },
    {
      art: 'brain',
      tag: '🧠 BIGGEST BRAIN',
      title: 'Winner Winner Chicken Dinner! 🏆',
      caption: 'Master-class clues and lightning-fast guesses!',
    },
    {
      art: 'rocket',
      tag: '🚀 GRAND FINALE',
      title: 'Out Of This World Victory!',
      caption: 'Pure dominance from Round 1 to the final buzzer!',
    },
    {
      art: 'mic',
      tag: '🎤 MIC DROP',
      title: 'Legend Of The Voice Room!',
      caption: 'Everyone else is demanding a rematch right now!',
    },
  ];

  let lastStreakIdx = -1;
  let lastVictoryIdx = -1;

  function pickRandom(list, lastIdx) {
    let idx = Math.floor(Math.random() * list.length);
    if (list.length > 1 && idx === lastIdx) idx = (idx + 1) % list.length;
    return { item: list[idx], idx };
  }

  function getRandomStreakAward() {
    const { item, idx } = pickRandom(STREAK_AWARDS, lastStreakIdx);
    lastStreakIdx = idx;
    return { ...item, svg: SVG_ART[item.art] };
  }

  function getRandomVictoryAward() {
    const { item, idx } = pickRandom(VICTORY_AWARDS, lastVictoryIdx);
    lastVictoryIdx = idx;
    return { ...item, svg: SVG_ART[item.art] };
  }

  function getVictoryAward(n) {
    const item = VICTORY_AWARDS[n % VICTORY_AWARDS.length];
    return { ...item, svg: SVG_ART[item.art] };
  }

  function launchConfetti(durationMs = 2200) {
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#facc15', '#ec4899', '#38bdf8', '#22c55e', '#a855f7', '#fb7185'];
    const pieces = Array.from({ length: 90 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * 120,
      w: 6 + Math.random() * 7,
      h: 4 + Math.random() * 6,
      vx: (Math.random() - 0.5) * 5,
      vy: 3 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));

    const endAt = performance.now() + durationMs;
    function frame(now) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      pieces.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      if (now < endAt) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    requestAnimationFrame(frame);
  }

  return {
    getRandomStreakAward,
    getRandomVictoryAward,
    getVictoryAward,
    launchConfetti,
  };
})();
