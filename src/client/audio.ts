/**
 * The manor's voice, synthesized live with the Web Audio API — no audio files,
 * so nothing to load and nothing the CSP can block. A soft rain hiss, a low
 * organ drone, and a single bell toll at nightfall.
 *
 * Muted by default (autoplaying audio in a Reddit feed is hostile). The first
 * unmute doubles as the user gesture browsers require to start audio.
 */

class ManorAudio {
  private ctx?: AudioContext;
  private master?: GainNode;
  private nodes: AudioNode[] = [];
  private on = false;

  isOn(): boolean {
    return this.on;
  }

  /** Toggles ambience. Returns the new state. Safe to call before any gesture. */
  toggle(): boolean {
    if (this.on) this.stop();
    else this.start();
    return this.on;
  }

  private ensureCtx(): AudioContext | undefined {
    if (this.ctx) return this.ctx;
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return undefined;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.ctx.destination);
    return this.ctx;
  }

  private start(): void {
    const ctx = this.ensureCtx();
    if (!ctx || !this.master) return;
    void ctx.resume();
    this.on = true;

    // Rain: filtered white noise.
    const noise = ctx.createBufferSource();
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noise.buffer = buffer;
    noise.loop = true;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 1400;
    rainFilter.Q.value = 0.5;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0.06;
    noise.connect(rainFilter).connect(rainGain).connect(this.master);
    noise.start();

    // Low organ drone (two detuned oscillators).
    for (const freq of [55, 82.5]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = 0.05;
      osc.connect(g).connect(this.master);
      osc.start();
      this.nodes.push(osc, g);
    }
    this.nodes.push(noise, rainFilter, rainGain);

    // Fade in.
    this.master.gain.cancelScheduledValues(ctx.currentTime);
    this.master.gain.setValueAtTime(0, ctx.currentTime);
    this.master.gain.linearRampToValueAtTime(0.8, ctx.currentTime + 1.5);
  }

  private stop(): void {
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.linearRampToValueAtTime(0, now + 0.6);
    this.on = false;
    window.setTimeout(() => {
      for (const n of this.nodes) {
        try {
          (n as OscillatorNode).stop?.();
        } catch {
          /* already stopped */
        }
        n.disconnect();
      }
      this.nodes = [];
    }, 700);
  }

  /** A single bell toll — call at nightfall. No-op while muted. */
  bell(): void {
    if (!this.on || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    for (const [freq, gain] of [
      [220, 0.5],
      [660, 0.2],
      [880, 0.12],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 3);
      osc.connect(g).connect(this.master);
      osc.start(now);
      osc.stop(now + 3);
    }
  }

  /** A soft page-turn/click for opening panels. No-op while muted. */
  page(): void {
    if (!this.on || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const noise = ctx.createBufferSource();
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 0.2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 2000;
    const g = ctx.createGain();
    g.gain.value = 0.25;
    noise.connect(filter).connect(g).connect(this.master);
    noise.start(now);
  }
}

export const audio = new ManorAudio();
