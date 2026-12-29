/**
 * BuzzWord Chaos - Pro Web Audio Game-Show Sound Synthesizer
 * Zero annoying speech spam. Automatically mutes when Free4Talk DISPLAY_MODE === 'MINIMIZED'.
 */
window.SoundFX = class SoundFX {
  constructor() {
    this.ctx = null;
    this.userMuted = false;
    this.minimized = false;

    const unlock = () => this.ensureCtx();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
  }

  ensureCtx() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  isMuted() {
    return this.userMuted || this.minimized;
  }

  setMinimized(flag) {
    this.minimized = Boolean(flag);
  }

  toggleUserMute() {
    this.userMuted = !this.userMuted;
    return this.userMuted;
  }

  tone(freq, dur, type = 'sine', startOffset = 0, vol = 0.2, endFreq = null) {
    if (this.isMuted()) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + dur);
    }

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(vol, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  playClick() {
    this.tone(580, 0.045, 'triangle', 0, 0.1, 760);
  }

  playStart() {
    const notes = [392, 523.25, 659.25, 783.99];
    notes.forEach((f, i) => this.tone(f, 0.13, 'triangle', i * 0.065, 0.2));
  }

  playGotIt(streak = 1) {
    const base = Math.min(820, 520 + (streak - 1) * 35);
    this.tone(base, 0.085, 'triangle', 0, 0.22);
    this.tone(base * 1.25, 0.16, 'triangle', 0.065, 0.24);
  }

  playWrongGuess() {
    this.tone(190, 0.09, 'sawtooth', 0, 0.09, 140);
  }

  /**
   * Authentic punchy dual-tone game-show buzzer (zero speech!).
   */
  playBuzzer() {
    // Dual detuned sawtooth chord for that classic TV game-show "ERRRR!" buzzer
    this.tone(146, 0.42, 'sawtooth', 0, 0.22, 134);
    this.tone(155, 0.42, 'square', 0, 0.14, 142);
    this.tone(73, 0.45, 'sawtooth', 0.02, 0.14, 68);
  }

  playTick() {
    this.tone(940, 0.04, 'square', 0, 0.08);
  }

  playChaos() {
    this.tone(300, 0.2, 'triangle', 0, 0.14, 680);
    this.tone(680, 0.16, 'triangle', 0.16, 0.14, 480);
  }

  playAward() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => this.tone(n, 0.15, 'triangle', i * 0.055, 0.2));
  }

  playVictory() {
    const seq = [
      [523.25, 0.13, 0],
      [659.25, 0.13, 0.11],
      [783.99, 0.13, 0.22],
      [1046.5, 0.36, 0.33],
      [783.99, 0.13, 0.54],
      [1046.5, 0.55, 0.67],
    ];
    seq.forEach(([f, d, t]) => this.tone(f, d, 'triangle', t, 0.25));
  }
};
