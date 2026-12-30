import './style.css';
import { SHOP } from '../config.js';
import { STATE } from '../stateMachine.js';
import { ADVANCE } from '../systems/Physics.js';
import { normalizeShopName } from '../systems/SocialPost.js';

const COUNT_UP_MS = 1100;

const STEPS = [
  [STATE.GESTURING, '看比划'], [STATE.SETTING_GUIDE, '设虚线'],
  [STATE.AIMING, '剪刘海'], [STATE.SELFIE, '自拍'], [STATE.RESULT, '结算'],
];

const HINTS = {
  [STATE.GESTURING]: '看手势：停得最久、还会点头的那次才是想要的长度',
  [STATE.SETTING_GUIDE]: '把红色虚线拖到你记住的高度',
  [STATE.AIMING]: '按住 SPACE 抬升，按 J 剪断，沿着虚线剪过去',
  [STATE.SELFIE]: '她要拍照发帖了…（任意键跳过）',
  [STATE.RESULT]: '',
};

const TEMPLATE = `
  <header>
    <h1>✂ 剪刘海 3D</h1>
    <span class="customer"></span>
    <label class="shop">店名 #<input type="text" maxlength="200" autocomplete="off" spellcheck="false" aria-label="理发店名"></label>
    <ol class="steps">${STEPS.map(([id, label]) => `<li data-step="${id}">${label}</li>`).join('')}</ol>
  </header>
  <main class="stage">
    <div class="view"></div>
    <div class="flash" aria-hidden="true"></div>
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

/** 外层 .result 只负责定位且保持静止（镜头按它的矩形避让），入场动画与滚动都在内层手机上。
    按钮不随手机移动：一开始就在最终位置，首帧即可点；手机里的 .dock 为它留位 */
const POST_TEMPLATE = `
<div class="shell">
  <div class="bar" aria-hidden="true"><span class="clock"></span><i class="island"></i><span class="status">5G <i class="battery"></i></span></div>
  <div class="screen" tabindex="0" role="region" aria-label="自拍帖子">
    <p class="practice" hidden>调试 / 练习局（不计正式成绩）</p>
    <div class="poster"><span class="avatar"></span><b class="name"></b><span class="ago">刚刚</span>
      <span class="mini" aria-hidden="true"><span class="clock"></span> <i class="battery"></i></span></div>
    <div class="post">
      <div class="photo"></div>
      <div class="verdict">
        <div class="stars" role="img"></div>
        <div class="score"><span></span> <small>分</small></div>
        <div class="votes" aria-live="off">
          <span class="like">👍 <b></b></span><span class="dislike">👎 <b></b></span>
          <div class="ratio"><i></i></div>
          <small>网友对这家店的评价</small>
        </div>
      </div>
    </div>
    <p class="caption"><span></span> <button class="tag" data-act="shop" title="修改店名"></button></p>
    <p class="heat" aria-live="off">👀 <b class="views"></b> 浏览 · 💬 <b class="replies"></b> 评论</p>
    <ul class="comments"></ul>
    <details><summary>详细数据</summary><div class="numbers"></div></details>
  </div>
  <div class="dock"></div>
  <i class="home" aria-hidden="true"></i>
</div>
<div class="actions">
  <button class="btn" data-act="retry">重试本位</button>
  <button class="btn primary" data-act="next">下一位顾客</button>
</div>`;

function loadShopName() {
  try { return localStorage.getItem(SHOP.STORAGE_KEY); } catch { return null; }
}
function saveShopName(name) {
  try { localStorage.setItem(SHOP.STORAGE_KEY, name); } catch { /* 隐私模式等：仅本次有效 */ }
}

const signed = (v) => `${Math.abs(v).toFixed(1)} px ${Math.abs(v) < 0.05 ? '' : v < 0 ? '偏短' : '偏长'}`;

const percent = (v) => `${(v * 100).toFixed(0)}%`;

/** 「详细数据」的内容。特殊造型先列造型分项，再附齐刘海的测量值作参考 */
function numbersOf(r) {
  const element = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
  const { style } = r;
  const used = (source) => (!style && r.lengthSource === source ? 'used' : '');
  const rows = [
    ...(style ? [...style.parts.map(({ label, value }) => [label, percent(value)]), ['齐刘海参考分', `${r.straightTotal} 分`]] : []),
    ['记忆虚线偏差', signed(r.memoryDiff), used('memory')],
    ['实剪均值偏差', signed(r.actualDiff), used('actual')],
    ['不平整度', `${r.unevenness.toFixed(1)} px`],
    ['已剪发丝', `${r.cutCount} / ${r.strandCount}`],
    ['长度分 × 直线分', `${percent(r.length)} × ${percent(r.straight)}`],
  ];
  const list = document.createElement('dl');
  for (const [label, value, className] of rows) list.append(element('dt', label, className), element('dd', value));
  return [
    element('p', `识别造型：${style ? style.name : '齐刘海'}`, 'style-name'),
    list,
    element('p', style
      ? `总分 = ${style.maxTotal} × 各造型分项，再四舍五入（分项显示已取整），与顾客要求的长度无关；其余为齐刘海的测量值，仅供参考`
      : `长度分按两项偏差中较差的「${r.lengthSource === 'memory' ? '记忆虚线' : '实剪均值'}」计算，偏短按 1.5 倍计`, 'rule'),
  ];
}

/** 纯 DOM 层。actions: { confirm, reset, skip, editShop, tilt, mode, debug, mute, retry, next, lift(on, source), snip(on, source) } */
export class OverlayUI {
  constructor(root, actions) {
    this.root = root;
    root.innerHTML = TEMPLATE;
    const $ = (sel) => root.querySelector(sel);
    this.view = $('.view');
    this.el = {
      customer: $('.customer'), hint: $('.hint'), confirm: $('.confirm'), keys: $('.keys'),
      lift: $('.key.lift'), snip: $('.key.snip'), snipText: $('.key.snip span'),
      debug: $('.debug'), result: $('.result'), flash: $('.flash'), shop: $('.shop input'), skip: $('[data-act=skip]'), mode: $('[data-act=mode]'),
      tilt: $('[data-act=tilt]'), dbg: $('[data-act=debug]'), mute: $('[data-act=mute]'),
    };

    this.abort = new AbortController();
    const { signal } = this.abort;
    root.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      // 鼠标点击后不保留焦点，否则游戏中按 Space 会再次触发该按钮
      if (e.detail > 0) btn.blur();
      if (btn.dataset.act === 'shop') { this.el.shop.focus(); this.el.shop.select(); }
      else actions[btn.dataset.act]();
    }, { signal });
    // 店名：输入时实时同步到帖子，离开输入框时规范化并保存
    const { shop } = this.el;
    this.shopName = normalizeShopName(loadShopName());
    shop.value = this.shopName;
    const commit = () => { this.shopName = normalizeShopName(shop.value); this.#syncTag(); };
    for (const type of ['focus', 'input']) shop.addEventListener(type, () => actions.editShop(), { signal });
    shop.addEventListener('input', (e) => { if (!e.isComposing) commit(); }, { signal });   // 输入法组字中不提交
    shop.addEventListener('compositionend', commit, { signal });
    shop.addEventListener('blur', () => { commit(); shop.value = this.shopName; saveShopName(this.shopName); }, { signal });
    shop.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) shop.blur(); }, { signal });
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
    if (state === STATE.AIMING) this.endShopEdit();
    if (state !== STATE.RESULT) { this.el.result.hidden = true; cancelAnimationFrame(this.countFrame); }
    this.setCursor('');
  }

  endShopEdit() { this.el.shop.blur(); }

  /** 用户输入只经 textContent 进入页面 */
  #syncTag() {
    const tag = this.el.result.querySelector('.tag');
    if (tag) tag.textContent = `#${this.shopName}`;
  }

  /** 快门闪光；重新插入节点以重播动画 */
  flash() {
    const next = this.el.flash.cloneNode();
    next.classList.add('on');
    this.el.flash.replaceWith(next);
    this.el.flash = next;
  }

  clearFlash() { this.el.flash.classList.remove('on'); }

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
  }

  setPreview(on) { this.root.classList.toggle('previewing', on); }
  setDebugVisible(on) { this.el.debug.hidden = !on; }

  setDebug(lines) { this.el.debug.textContent = lines.join('\n'); }

  /** 结算面板的客户区矩形，未显示时为 null */
  get resultRect() {
    return this.el.result.hidden ? null : this.el.result.getBoundingClientRect();
  }

  /** r 评分结果；post 由 buildPost() 生成；photo 为自拍 canvas，拍照失败时为 null */
  showResult(r, { customer, post, photo }) {
    const { result } = this.el;
    result.innerHTML = POST_TEMPLATE;
    const $ = (sel) => result.querySelector(sel);
    const text = (sel, value) => { $(sel).textContent = value; };

    $('.practice').hidden = !r.practice;
    const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    for (const clock of result.querySelectorAll('.clock')) clock.textContent = now;
    $('.shell').style.setProperty('--shell', customer.band);
    text('.avatar', customer.name.at(-1));
    $('.avatar').style.background = customer.band;
    text('.name', customer.name);
    $('.photo').classList.add(`star${r.stars}`);
    if (photo) {
      photo.setAttribute('role', 'img');
      photo.setAttribute('aria-label', `${customer.name}剪完刘海的自拍`);
      $('.photo').append(photo);
    } else {
      $('.photo').classList.add('missing');
      text('.photo', '照片加载失败');
    }

    $('.stars').setAttribute('aria-label', `${r.stars} 星`);
    $('.stars').innerHTML = [0, 1, 2].map((i) =>
      `<span class="${i < r.stars ? 'lit' : ''}" style="animation-delay:${0.15 + i * 0.13}s">★</span>`).join('');
    text('.score span', r.total);
    text('.caption span', post.caption);
    this.#syncTag();
    $('.ratio i').style.width = `${(post.likes / (post.likes + post.dislikes)) * 100}%`;
    $('.comments').append(...post.hotComments.map((c) => {
      const li = document.createElement('li');
      const user = document.createElement('b'), body = document.createElement('span'), likes = document.createElement('small');
      user.textContent = c.user;
      body.textContent = c.text;
      likes.textContent = `♥ ${c.likes.toLocaleString('zh-CN')}`;
      li.append(user, body, likes);
      return li;
    }));

    if (r.style) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = `✂ ${r.style.name}`;
      $('.photo').append(badge);
    }
    $('.numbers').append(...numbersOf(r));

    this.#countUp([
      [$('.like b'), post.likes], [$('.dislike b'), post.dislikes], [$('.views'), post.views], [$('.replies'), post.comments],
    ]);
    result.hidden = false;
  }

  /** 数字滚动只改文本，不影响任何按钮 */
  #countUp(items) {
    cancelAnimationFrame(this.countFrame);
    const show = (k) => { for (const [el, n] of items) el.textContent = Math.round(n * k).toLocaleString('zh-CN'); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { show(1); return; }
    const t0 = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / COUNT_UP_MS);
      show(1 - (1 - t) ** 3);
      if (t < 1) this.countFrame = requestAnimationFrame(step);
    };
    step();
  }

  dispose() {
    this.abort.abort();
    cancelAnimationFrame(this.countFrame);
    this.root.innerHTML = '';
  }
}
