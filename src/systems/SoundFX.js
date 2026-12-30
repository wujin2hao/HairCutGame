// 全部音效由 Web Audio 实时合成。首次用户手势时调用 unlock()，此前所有播放都是空操作。
// 任何音频异常都在此处吞掉并永久降级为静音，绝不影响输入与游戏流程。
export class SoundFX {
  constructor(ContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext) {
    this.ContextClass = ContextClass;
    this.ctx = null;
    this.failed = !ContextClass;
    this.muted = false;
  }

  unlock() {
    if (this.failed) return;
    if (!this.ctx) this.#init();
    this.#safe(() => {
      if (this.ctx.state === 'suspended') this.ctx.resume()?.catch?.(() => {});
    });
  }

  /** 全部节点建好之后才写入实例，避免留下半初始化状态 */
  #init() {
    let ctx = null;
    try {
      ctx = new this.ContextClass();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.5;
      master.connect(ctx.destination);

      const n = ctx.sampleRate;
      const noise = ctx.createBuffer(1, n, n);
      const data = noise.getChannelData(0);
      for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;

      // 抬升气音：常驻循环噪声，用增益开关
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 620;
      filter.Q.value = 0.8;
      const airGain = ctx.createGain();
      airGain.gain.value = 0;
      src.connect(filter).connect(airGain).connect(master);
      src.start();
      Object.assign(this, { ctx, master, noise, airGain });
    } catch {
      this.failed = true;
      closeQuietly(ctx);
    }
  }

  #safe(fn) {
    if (!this.ctx) return;
    try {
      fn();
    } catch {
      this.failed = true;
      this.dispose();
    }
  }

  setMuted(muted) {
    this.muted = muted;
    this.#safe(() => this.master.gain.setTargetAtTime(muted ? 0 : 0.5, this.ctx.currentTime, 0.01));
  }

  #envelope(at, peak, dur) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    g.connect(this.master);
    return g;
  }

  #tone(freq, { delay = 0, dur = 0.15, peak = 0.2, type = 'sine', to = freq } = {}) {
    const at = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + dur);
    osc.connect(this.#envelope(at, peak, dur));
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  #hiss(freq, { delay = 0, dur = 0.05, peak = 0.4 } = {}) {
    const at = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = freq;
    src.connect(filter).connect(this.#envelope(at, peak, dur));
    src.start(at, Math.random() * 0.8, dur + 0.02);
  }

  setLift(on) {
    this.#safe(() => this.airGain.gain.setTargetAtTime(on ? 0.1 : 0, this.ctx.currentTime, 0.03));
  }

  snip(hit) {
    this.#safe(() => {
      this.#hiss(3800, { dur: 0.045, peak: 0.35 });
      this.#hiss(2200, { delay: 0.05, dur: 0.06, peak: hit ? 0.55 : 0.2 });
      this.#tone(2600, { delay: 0.05, dur: 0.07, peak: 0.07, type: 'triangle', to: 1900 });
    });
  }

  tick() { this.#safe(() => this.#tone(1300, { dur: 0.03, peak: 0.08, type: 'square' })); }

  confirm() {
    this.#safe(() => {
      this.#tone(660, { dur: 0.12 });
      this.#tone(990, { delay: 0.09, dur: 0.2 });
    });
  }

  shutter() {
    this.#safe(() => {
      this.#hiss(2600, { dur: 0.03, peak: 0.5 });
      this.#hiss(1500, { delay: 0.07, dur: 0.05, peak: 0.4 });
    });
  }

  result(stars) {
    this.#safe(() => {
      if (stars === 0) {
        [330, 277, 220].forEach((f, i) => this.#tone(f, { delay: i * 0.18, dur: 0.3, type: 'triangle', to: f * 0.92 }));
        return;
      }
      [523, 659, 784, 1047].slice(0, stars + 1)
        .forEach((f, i) => this.#tone(f, { delay: i * 0.13, dur: 0.28, type: 'triangle' }));
    });
  }

  dispose() {
    const { ctx } = this;
    this.ctx = null;
    closeQuietly(ctx);
  }
}

function closeQuietly(ctx) {
  try {
    ctx?.close?.()?.catch?.(() => {});
  } catch { /* 上下文已损坏，无需处理 */ }
}
