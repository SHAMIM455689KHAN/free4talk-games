/**
 * BuzzWord Cipher - Crisp Web Audio Synthesizer
 * Auto-mutes when Free4Talk DISPLAY_MODE === 'MINIMIZED'.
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

  tone(freq, dur, type = 'sine', startOffset = 0, vol = 0.18, endFreq = null) {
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
    this.tone(540, 0.04, 'triangle', 0, 0.09, 720);
  }

  playCountdown(step) {
    if (step > 0) {
      this.tone(520, 0.11, 'sine', 0, 0.16);
    } else {
      this.tone(784, 0.18, 'triangle', 0, 0.22);
      this.tone(1046.5, 0.22, 'triangle', 0.06, 0.2);
    }
  }

  playHit(streak = 1) {
    const base = Math.min(780, 520 + (streak - 1) * 35);
    this.tone(base, 0.08, 'triangle', 0, 0.2);
    this.tone(base * 1.33, 0.16, 'triangle', 0.06, 0.22);
  }

  playMiss() {
    this.tone(185, 0.08, 'sawtooth', 0, 0.07, 138);
  }

  playBuzzer() {
    this.tone(146, 0.38, 'sawtooth', 0, 0.22, 132);
    this.tone(155, 0.38, 'square', 0, 0.13, 140);
    this.tone(73, 0.42, 'sawtooth', 0.02, 0.13, 68);
  }

  playTick() {
    this.tone(920, 0.04, 'square', 0, 0.08);
  }

  playRoundEnd() {
    this.tone(440, 0.18, 'triangle', 0, 0.18);
    this.tone(330, 0.26, 'triangle', 0.12, 0.18);
  }

  playVictory() {
    const seq = [
      [523.25, 0.13, 0],
      [659.25, 0.13, 0.11],
      [783.99, 0.13, 0.22],
      [1046.5, 0.34, 0.33],
      [783.99, 0.13, 0.54],
      [1046.5, 0.5, 0.67],
    ];
    seq.forEach(([f, d, t]) => this.tone(f, d, 'triangle', t, 0.24));
  }
};
