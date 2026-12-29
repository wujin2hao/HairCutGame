import './style.css';
import portrait0 from '../../Assets/03.png';
import portrait1 from '../../Assets/02.png';
import portrait2 from '../../Assets/01.png';
import portrait3 from '../../Assets/04.png';
import { STATE } from '../stateMachine.js';
import { ADVANCE } from '../systems/Physics.js';

const REACTIONS = [
  { img: portrait0, text: '我的刘海！！！' },
  { img: portrait1, text: '呃……好像不太对……' },
  { img: portrait2, text: '嗯，挺不错的～' },
  { img: portrait3, text: '太完美了！就是这个！' },
];

const STEPS = [
  [STATE.GESTURING, '看比划'], [STATE.SETTING_GUIDE, '设虚线'],
  [STATE.AIMING, '剪刘海'], [STATE.RESULT, '结算'],
];

const HINTS = {
  [STATE.GESTURING]: '看手势：停得最久、还会点头的那次才是想要的长度',
  [STATE.SETTING_GUIDE]: '把红色虚线拖到你记住的高度',
  [STATE.AIMING]: '按住 SPACE 抬升，按 J 剪断，沿着虚线剪过去',
  [STATE.RESULT]: '',
};

const TEMPLATE = `
  <header>
    <h1>✂ 剪刘海 3D</h1>
    <span class="customer"></span>
    <ol class="steps">${STEPS.map(([id, label]) => `<li data-step="${id}">${label}</li>`).join('')}</ol>
  </header>
  <main class="stage">
    <div class="view"></div>
    <div class="hint" role="status"></div>
    <button class="btn primary confirm" data-act="confirm" hidden>✓ 确认</button>
    <div class="keys" hidden>
      <button class="key lift" tabindex="-1">抬升<b>SPACE</b></button>
      <button class="key snip" tabindex="-1"><span></span><b>J</b></button>
    </div>
    <div class="debug" hidden></div>
    <section class="result" aria-live="polite" hidden></section>
  </main>
  <nav class="toolbar">
    <button class="btn" data-act="reset">🔄 重置</button>
    <button class="btn" data-act="skip">⏭ 直接进切割 (K)</button>
    <button class="btn" data-act="tilt" aria-pressed="false">🧊 3D 视角预览</button>
    <button class="btn" data-act="mode"></button>
    <button class="btn" data-act="debug" aria-pressed="false">🔵 调试</button>
    <button class="btn" data-act="mute" aria-pressed="false">🔊 声音</button>
  </nav>`;

const signed = (v) => `${Math.abs(v).toFixed(1)} px ${Math.abs(v) < 0.05 ? '' : v < 0 ? '偏短' : '偏长'}`;

/** 纯 DOM 层。actions: { confirm, reset, skip, tilt, mode, debug, mute, retry, next, lift(on, source), snip(on, source) } */
export class OverlayUI {
  constructor(root, actions) {
    this.root = root;
    root.innerHTML = TEMPLATE;
    const $ = (sel) => root.querySelector(sel);
    this.view = $('.view');
    this.el = {
      customer: $('.customer'), hint: $('.hint'), confirm: $('.confirm'), keys: $('.keys'),
      lift: $('.key.lift'), snip: $('.key.snip'), snipText: $('.key.snip span'),
      debug: $('.debug'), result: $('.result'), skip: $('[data-act=skip]'), mode: $('[data-act=mode]'),
      tilt: $('[data-act=tilt]'), dbg: $('[data-act=debug]'), mute: $('[data-act=mute]'),
    };

    this.abort = new AbortController();
    const { signal } = this.abort;
    root.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      // 鼠标点击后不保留焦点，否则游戏中按 Space 会再次触发该按钮
      if (e.detail > 0) btn.blur();
      actions[btn.dataset.act]();
    }, { signal });
    // 按键状态块同时是触屏按钮
    for (const name of ['lift', 'snip']) {
      const key = this.el[name];
      key.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        key.setPointerCapture(e.pointerId);
        actions[name](true, `touch:${e.pointerId}`);
      }, { signal });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        key.addEventListener(type, (e) => actions[name](false, `touch:${e.pointerId}`), { signal });
      }
    }
  }

  setState(state) {
    for (const li of this.root.querySelectorAll('[data-step]')) {
      const on = li.dataset.step === state;
      li.classList.toggle('on', on);
      if (on) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    }
    this.el.hint.textContent = HINTS[state];
    this.el.confirm.hidden = state !== STATE.SETTING_GUIDE;
    this.el.keys.hidden = state !== STATE.AIMING;
    this.el.skip.disabled = state !== STATE.GESTURING && state !== STATE.SETTING_GUIDE;
    if (state !== STATE.RESULT) this.el.result.hidden = true;
    this.setCursor('');
  }

  setCustomer(name, number) { this.el.customer.textContent = `第 ${number} 位顾客 · ${name}`; }

  /** 临时覆盖提示；不传则恢复当前状态的默认提示 */
  setHint(state, text = HINTS[state]) { this.el.hint.textContent = text; }

  setCursor(kind) {
    this.view.classList.toggle('grab', kind === 'grab');
    this.view.classList.toggle('grabbing', kind === 'grabbing');
  }

  setKeys(lift, open) {
    if (lift === this.lastLift && open === this.lastOpen) return;
    this.lastLift = lift;
    this.lastOpen = open;
    this.el.lift.classList.toggle('on', lift);
    this.el.snip.classList.toggle('on', !open);
    this.el.snipText.textContent = open ? '✂ 张开' : '✂ 合拢';
  }

  setToggles({ tilted, mode, debug, muted }) {
    this.el.tilt.setAttribute('aria-pressed', tilted);
    this.el.dbg.setAttribute('aria-pressed', debug);
    this.el.mute.setAttribute('aria-pressed', muted);
    this.el.mute.textContent = muted ? '🔇 静音' : '🔊 声音';
    this.el.mode.textContent = mode === ADVANCE.AUTO ? '🅰 自动推进' : '🅱 每剪推进';
    this.el.debug.hidden = !debug;
  }

  setDebug(lines) { this.el.debug.textContent = lines.join('\n'); }

  /** 结算面板的客户区矩形，未显示时为 null */
  get resultRect() {
    return this.el.result.hidden ? null : this.el.result.getBoundingClientRect();
  }

  showResult(r) {
    const { img, text } = REACTIONS[r.stars];
    const stars = [0, 1, 2].map((i) =>
      `<span class="${i < r.stars ? 'lit' : ''}" style="animation-delay:${0.15 + i * 0.13}s">★</span>`).join('');
    const used = (source) => (r.lengthSource === source ? ' class="used"' : '');
    this.el.result.innerHTML = `
      ${r.practice ? '<p class="practice">调试 / 练习局（不计正式成绩）</p>' : ''}
      <img src="${img}" alt="顾客表情">
      <div class="stars" role="img" aria-label="${r.stars} 星">${stars}</div>
      <div class="score">${r.total} <small>分</small></div>
      <p class="quote">「${text}」</p>
      <dl>
        <dt${used('memory')}>记忆虚线偏差</dt><dd>${signed(r.memoryDiff)}</dd>
        <dt${used('actual')}>实剪均值偏差</dt><dd>${signed(r.actualDiff)}</dd>
        <dt>不平整度</dt><dd>${r.unevenness.toFixed(1)} px</dd>
        <dt>已剪发丝</dt><dd>${r.cutCount} / ${r.strandCount}</dd>
        <dt>长度分 × 直线分</dt><dd>${(r.length * 100).toFixed(0)}% × ${(r.straight * 100).toFixed(0)}%</dd>
      </dl>
      <p class="rule">长度分按两项偏差中较差的「${r.lengthSource === 'memory' ? '记忆虚线' : '实剪均值'}」计算，偏短按 1.5 倍计</p>
      <div class="actions">
        <button class="btn" data-act="retry">重试本位</button>
        <button class="btn primary" data-act="next">下一位顾客</button>
      </div>`;
    this.el.result.hidden = false;
    this.el.result.scrollTop = 0;
  }

  dispose() {
    this.abort.abort();
    this.root.innerHTML = '';
  }
}
