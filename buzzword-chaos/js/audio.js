/**
 * BuzzWord Chaos - Crazy Web Audio Synth + Playful Voice Callouts
 * Automatically mutes when Free4Talk DISPLAY_MODE === 'MINIMIZED'.
 */
window.SoundFX = class SoundFX {
  constructor() {
    this.ctx = null;
    this.userMuted = false;
    this.minimized = false;
    this.unlocked = false;

    const unlock = () => {
      this.ensureCtx();
      this.unlocked = true;
    };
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
    if (this.minimized && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
  }

  toggleUserMute() {
    this.userMuted = !this.userMuted;
    if (this.userMuted && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    return this.userMuted;
  }

  speak(text, pitch = 1.15, rate = 1.1) {
    if (this.isMuted()) return;
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.pitch = pitch;
      utter.rate = rate;
      utter.volume = 0.85;
      window.speechSynthesis.speak(utter);
    } catch {}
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
    gain.gain.exponentialRampToValueAtTime(vol, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  playClick() {
    this.tone(620, 0.05, 'triangle', 0, 0.12, 840);
  }

  playStart() {
    const notes = [392, 523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => this.tone(f, 0.14, 'triangle', i * 0.07, 0.22));
    this.speak('Let the chaos begin!', 1.2, 1.1);
  }

  playGotIt(streak = 1) {
    const base = Math.min(880, 480 + streak * 45);
    this.tone(base, 0.09, 'triangle', 0, 0.22);
    this.tone(base * 1.5, 0.18, 'triangle', 0.07, 0.25);
  }

  playWrongGuess() {
    this.tone(210, 0.1, 'sawtooth', 0, 0.1, 160);
  }

  playSkip() {
    this.tone(360, 0.12, 'sine', 0, 0.14, 180);
  }

  /**
   * Hilarious descending "BWAA-wah-wah" + alarm rattle for -5s penalty!
   */
  playBuzzer() {
    this.tone(260, 0.18, 'sawtooth', 0, 0.25, 170);
    this.tone(185, 0.22, 'sawtooth', 0.16, 0.25, 115);
    this.tone(120, 0.38, 'square', 0.34, 0.2, 62);
    this.speak('Buzzer! Minus 5 seconds!', 0.95, 1.15);
  }

  playTick() {
    this.tone(920, 0.045, 'square', 0, 0.09);
  }

  playChaos() {
    this.tone(260, 0.25, 'sawtooth', 0, 0.16, 760);
    this.tone(760, 0.2, 'triangle', 0.22, 0.18, 420);
  }

  playAward(spokenLine = '') {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((n, i) => this.tone(n, 0.16, 'triangle', i * 0.06, 0.22));
    if (spokenLine) this.speak(spokenLine, 1.25, 1.08);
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
    seq.forEach(([f, d, t]) => this.tone(f, d, 'triangle', t, 0.26));
    this.speak('Congratulations! Take this Oscar!', 1.2, 1.05);
  }
};
