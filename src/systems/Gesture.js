import { GESTURE } from '../config.js';

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t));
const between = (rng, [lo, hi]) => lo + rng() * (hi - lo);

/** 1~2 次干扰 + 1 次真目标 + 0~1 次干扰 */
export function buildGestureSequence(targetY, rng = Math.random, cfg = GESTURE) {
  const range = [cfg.TARGET_MIN, cfg.TARGET_MAX];
  const before = 1 + Math.floor(rng() * 2);
  const after = Math.floor(rng() * 2);
  const steps = [];
  const fake = () => {
    // 与真目标、与上一个停留点都拉开间距，否则看不出换过位置
    const avoid = [targetY, ...steps.slice(-1).map((s) => s.y)];
    const gap = (y) => Math.min(...avoid.map((a) => Math.abs(y - a)));
    let y = between(rng, range);
    for (let i = 0; i < 12 && gap(y) < cfg.MIN_SEPARATION; i++) y = between(rng, range);
    if (gap(y) < cfg.MIN_SEPARATION) {
      // 兜底：取离所有停留点最远的高度
      for (let c = range[0]; c <= range[1]; c++) if (gap(c) > gap(y)) y = c;
    }
    steps.push({ y, hold: between(rng, cfg.FAKE_STOP), isReal: false });
  };
  for (let i = 0; i < before; i++) fake();
  steps.push({ y: targetY, hold: between(rng, cfg.REAL_STOP), isReal: true });
  for (let i = 0; i < after; i++) fake();
  return steps;
}

/** 比划播放器：delay → (transition → hold)* → exiting → paused → done */
export class GesturePlayer {
  constructor(steps, { delay = 0, cfg = GESTURE } = {}) {
    this.cfg = cfg;
    this.steps = steps;
    this.index = 0;
    this.phase = delay > 0 ? 'delay' : 'transition';
    this.delay = delay;
    this.time = 0;
    this.fromY = cfg.OFFSCREEN_Y;
    this.handY = cfg.OFFSCREEN_Y;
  }

  get visible() { return ['transition', 'hold', 'exiting'].includes(this.phase); }
  get done() { return this.phase === 'done'; }
  /** 真目标停留期间为 true，用于顾客点头 */
  get nodding() { return this.phase === 'hold' && this.steps[this.index].isReal; }

  #go(phase) { this.phase = phase; this.time = 0; }

  update(dt) {
    const { cfg } = this;
    this.time += dt;
    const step = this.steps[this.index];
    const k = easeInOut(Math.min(1, this.time / cfg.TRANSITION));

    switch (this.phase) {
      case 'delay':
        if (this.time >= this.delay) this.#go('transition');
        break;
      case 'transition':
        this.handY = this.fromY + (step.y - this.fromY) * k;
        if (this.time >= cfg.TRANSITION) this.#go('hold');
        break;
      case 'hold':
        this.handY = step.y + (step.isReal
          ? Math.sin(this.time * Math.PI * 2 * cfg.NOD_FREQUENCY) * cfg.NOD_AMPLITUDE : 0);
        if (this.time >= step.hold) {
          this.fromY = this.handY;
          this.index++;
          this.#go(this.index < this.steps.length ? 'transition' : 'exiting');
        }
        break;
      case 'exiting':
        this.handY = this.fromY + (cfg.OFFSCREEN_Y - this.fromY) * k;
        if (this.time >= cfg.TRANSITION) this.#go('paused');
        break;
      case 'paused':
        if (this.time >= cfg.PAUSE_AFTER) this.#go('done');
        break;
    }
  }
}
