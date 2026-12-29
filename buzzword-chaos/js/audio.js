/**
 * BuzzWord Chaos - Web Audio API Sound Synthesizer
 * Automatically mutes when Free4Talk DISPLAY_MODE === 'MINIMIZED'.
 */
window.SoundFX = class SoundFX {
  constructor() {
    this.ctx = null;
    this.userMuted = false;
    this.minimized = false;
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
    gain.gain.exponentialRampToValueAtTime(vol, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  playGotIt() {
    this.tone(523.25, 0.1, 'triangle', 0, 0.2);
    this.tone(783.99, 0.18, 'triangle', 0.08, 0.22);
  }

  playSkip() {
    this.tone(320, 0.12, 'sine', 0, 0.12, 180);
  }

  /**
   * Comical descending "BWAA-wah-wah" + rattle buzzer for -5s penalty!
   */
  playBuzzer() {
    this.tone(240, 0.18, 'sawtooth', 0, 0.22, 160);
    this.tone(175, 0.22, 'sawtooth', 0.16, 0.22, 110);
    this.tone(115, 0.35, 'square', 0.34, 0.18, 65);
  }

  playTick() {
    this.tone(880, 0.04, 'sine', 0, 0.08);
  }

  playChaos() {
    this.tone(280, 0.25, 'sawtooth', 0, 0.14, 720);
    this.tone(720, 0.2, 'triangle', 0.22, 0.15, 440);
  }

  playAward() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => this.tone(n, 0.18, 'triangle', i * 0.07, 0.2));
  }

  playVictory() {
    const seq = [
      [523.25, 0.14, 0],
      [659.25, 0.14, 0.12],
      [783.99, 0.14, 0.24],
      [1046.5, 0.45, 0.36],
      [783.99, 0.14, 0.56],
      [1046.5, 0.55, 0.7],
    ];
    seq.forEach(([f, d, t]) => this.tone(f, d, 'triangle', t, 0.24));
  }
};
