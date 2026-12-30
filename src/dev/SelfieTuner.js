// 开发期工具：实时调自拍机位。仅由 main.js 在 DEV 下加载，不进入生产构建。
// 直接改写 config.js 的 SELFIE，场景每帧读取，因此立即生效。
import './tuner.css';
import { SELFIE } from '../config.js';

const STORAGE_KEY = 'haircut.dev.selfie';
const REPLAY_PAUSE = 0.35;

/** [路径, 名称, 最小, 最大, 步长, 是否角度] */
const MAIN = [
  ['ORBIT.AZIMUTH', '水平角（右 +）', -1.2, 1.2, 0.01, true],
  ['ORBIT.ELEVATION', '仰角（上 +）', -0.6, 0.8, 0.01, true],
  ['ORBIT.ZOOM', '缩放（大 = 近）', 0.6, 1.6, 0.01],
  ['ORBIT.FOCUS.0', '焦点 X', -120, 120, 1],
  ['ORBIT.FOCUS.1', '焦点 Y', -160, 120, 1],
  ['ORBIT.FOCUS.2', '焦点 Z', -100, 200, 1],
  ['ORBIT.TIME', '转动时长（秒）', 0.15, 2, 0.05],
];
const EXTRA = [
  ['HEAD_TURN', '转头（手机侧 −）', -0.5, 0.5, 0.01, true],
  ['FOV', '照片视角（度）', 20, 70, 1],
  ['DISTANCE', '照片距离', 300, 900, 5],
  ['FOCUS.0', '照片焦点 X', -120, 120, 1],
  ['FOCUS.1', '照片焦点 Y', -160, 120, 1],
  ['FOCUS.2', '照片焦点 Z', -100, 200, 1],
];
const ALL = [...MAIN, ...EXTRA];
/** 影响帖子照片的参数；拍照时头会摆正，所以不含转头 */
const PHOTO_PATHS = new Set(EXTRA.map(([path]) => path).filter((path) => path !== 'HEAD_TURN'));

const parent = (path) => {
  const keys = path.split('.'), last = keys.pop();
  return [keys.reduce((o, k) => o[k], SELFIE), last];
};
const read = (path) => { const [o, k] = parent(path); return o[k]; };
const write = (path, value) => { const [o, k] = parent(path); o[k] = value; };

const row = ([path, label, min, max, step, angle]) => `
  <label data-path="${path}"><span>${label}</span>
    <input type="range" min="${min}" max="${max}" step="${step}" aria-label="${label}">
    <input type="number" min="${min}" max="${max}" step="${step}" aria-label="${label}数值">
    <output>${angle ? '0°' : ''}</output></label>`;

const PANEL = `
  <div class="tuner-head"><b>📷 自拍机位</b><button type="button" class="btn" data-do="close">关闭</button></div>
  <div class="tuner-row">
    <button type="button" class="btn" data-do="hold" aria-pressed="false">定格自拍画面</button>
    <button type="button" class="btn" data-do="replay">▶ 重播过渡</button>
  </div>
  ${MAIN.map(row).join('')}
  <p class="tuner-note" hidden>转动时长超过 ${SELFIE.SHUTTER_AT} 秒：按快门时镜头还没转到位</p>
  <details><summary>转头与帖子照片</summary>${EXTRA.map(row).join('')}
    <div class="tuner-photo" role="status"></div></details>
  <div class="tuner-row tuner-foot">
    <button type="button" class="btn primary" data-do="copy">复制参数</button>
    <button type="button" class="btn" data-do="defaults">恢复默认</button>
  </div>
  <textarea readonly rows="6" aria-label="参数" hidden></textarea>`;

export class SelfieTuner {
  constructor(game, root) {
    this.game = game;
    this.initial = new Map(ALL.map(([path]) => [path, read(path)]));
    this.holding = false;
    this.phase = null;      // 重播 / 收回：null | 'in' | 'out' | 'closing'
    this.abort = new AbortController();
    const { signal } = this.abort;

    this.toggle = document.createElement('button');
    this.toggle.className = 'btn tuner-toggle';
    this.toggle.textContent = '📷 调自拍机位';
    this.toggle.setAttribute('aria-pressed', 'false');
    root.querySelector('.toolbar').append(this.toggle);

    this.panel = document.createElement('section');
    this.panel.className = 'tuner';
    this.panel.hidden = true;
    this.panel.innerHTML = PANEL;
    root.querySelector('.stage').append(this.panel);
    this.$ = (sel) => this.panel.querySelector(sel);

    this.toggle.addEventListener('click', () => { this.toggle.blur(); this.#open(this.panel.hidden); }, { signal });
    this.panel.addEventListener('keydown', (e) => e.stopPropagation(), { signal });   // 不触发游戏快捷键
    // 画布会阻止默认的失焦行为；点回画布后快捷键应恢复
    game.stage.canvas.addEventListener('pointerdown', () => {
      if (this.panel.contains(document.activeElement)) document.activeElement.blur();
    }, { signal });
    this.panel.addEventListener('input', (e) => {
      const path = e.target.closest('[data-path]')?.dataset.path;
      if (!path || e.target.value === '') return;
      this.#set(path, Number(e.target.value), e.target);
      if (!this.holding && (this.phase === null || this.phase === 'closing')) this.hold();
      this.#save();
    }, { signal });
    this.panel.addEventListener('change', () => this.#syncInputs(), { signal });
    this.panel.addEventListener('click', (e) => {
      const button = e.target.closest('[data-do]');
      if (!button) return;
      if (e.detail > 0) button.blur();   // 鼠标点击后不留焦点，否则按空格会再触发一次
      this[button.dataset.do]();
    }, { signal });
    // 窄屏时面板占据下方，让镜头把脸移到剩余的空白里
    this.resizeObserver = new ResizeObserver(() => this.#avoidPanel());
    this.resizeObserver.observe(this.panel);
    this.resizeObserver.observe(game.stage.container);
    game.onPreviewEnd = () => { this.holding = false; this.phase = null; this.#syncButtons(); };

    this.#load();
    this.#syncInputs();
  }

  // ── 预览 ────────────────────────────────────────────────

  hold() {
    if (this.holding) { this.#release(); return; }
    cancelAnimationFrame(this.frame);
    this.holding = true;
    this.phase = null;
    this.game.beginPreview();
    this.game.poseSelfie(true);
    this.#avoidPanel();
    this.#syncButtons();
    this.#queuePhoto();
  }

  /** 正面 → 举机环绕 → 按正式节奏停留 → 回正；原本定格的话播完回到定格 */
  replay() {
    const { game } = this;
    game.beginPreview();
    game.resetSelfiePose();
    this.#avoidPanel();
    this.phase = 'in';
    this.clock = -REPLAY_PAUSE;
    this.#run();
  }

  #release() {
    this.holding = false;
    this.phase = 'closing';
    this.game.settlePreview();
    this.#syncButtons();
    this.#run();
  }

  #run() {
    cancelAnimationFrame(this.frame);
    let last = performance.now();
    const step = () => {
      if (!this.phase) return;
      const now = performance.now(), before = this.clock;
      this.clock += Math.min(0.05, (now - last) / 1000);
      last = now;
      const { game } = this;
      if (this.phase === 'in') {
        if (before < 0 && this.clock >= 0) game.poseSelfie(true);
        if (this.clock >= SELFIE.DURATION) { this.phase = 'out'; game.poseSelfie(false); }
      } else if (this.phase === 'closing') {
        if (game.previewSettled) { game.endPreview(); return; }
      } else if (!game.selfiePoseAtRest) {
        this.clock = 0;
      } else if (this.clock >= REPLAY_PAUSE) {   // 重播回正后稍停，看清落点
        if (this.holding) { this.phase = null; game.poseSelfie(true); return; }
        this.phase = 'closing';
        game.settlePreview();
      }
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  close() { this.#open(false); }

  #open(on) {
    this.panel.hidden = !on;
    this.toggle.setAttribute('aria-pressed', on);
    if (on && !this.holding) this.hold();
    if (!on && this.game.previewing) this.#release();
  }

  #avoidPanel() {
    if (!this.game.previewing) return;
    const rect = this.panel.getBoundingClientRect(), { clientWidth } = this.game.stage.container;
    this.game.stage.setObstacle(!this.panel.hidden && rect.width > clientWidth * 0.8 ? rect : null);
  }

  #syncButtons() { this.$('[data-do=hold]').setAttribute('aria-pressed', this.holding); }

  // ── 参数 ────────────────────────────────────────────────

  #set(path, value, source) {
    const [, , min, max, step] = ALL.find(([p]) => p === path);
    if (!Number.isFinite(value)) return;
    // 对齐到滑块步进：滑块、数字框、存档与复制结果始终是同一个值
    const snapped = min + Math.round((Math.min(max, Math.max(min, value)) - min) / step) * step;
    write(path, Number(snapped.toFixed(step < 1 ? 2 : 0)));
    this.#syncInputs(source);
    if (this.holding && !this.phase) this.game.poseSelfie(true);   // 转头角度需重新下发
    if (PHOTO_PATHS.has(path)) this.#queuePhoto();
  }

  /** source 为正在编辑的控件，不回写，避免打断输入 */
  #syncInputs(source) {
    for (const [path, , , , , angle] of ALL) {
      const el = this.$(`[data-path="${path}"]`), value = read(path);
      for (const input of el.querySelectorAll('input')) if (input !== source) input.value = value;
      if (angle) el.querySelector('output').textContent = `${Math.round(value * 180 / Math.PI)}°`;
    }
    this.$('.tuner-note').hidden = SELFIE.ORBIT.TIME <= SELFIE.SHUTTER_AT;
    this.$('textarea').hidden = true;
  }

  /** 定格时同步刷新帖子照片的缩略图，每帧最多一次 */
  #queuePhoto() {
    if (!this.holding || this.photoFrame) return;
    this.photoFrame = requestAnimationFrame(() => {
      this.photoFrame = 0;
      if (!this.holding || !this.$('details').open) return;
      let photo = '缩略图生成失败';
      try {
        photo = this.game.shootSelfie();
      } catch (e) {
        console.warn('缩略图生成失败', e);
      }
      this.$('.tuner-photo').replaceChildren(photo);
    });
  }

  #save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(ALL.map(([path]) => [path, read(path)]))));
    } catch { /* 仅本次有效 */ }
  }

  #load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
      for (const [path] of ALL) if (typeof saved[path] === 'number') this.#set(path, saved[path]);
    } catch { /* 存档损坏则用默认值 */ }
    this.$('details').addEventListener('toggle', () => this.#queuePhoto(), { signal: this.abort.signal });
  }

  defaults() {
    for (const [path, value] of this.initial) this.#set(path, value);
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* 无存档可清 */ }
  }

  /** 可直接对照写回 config.js 的 SELFIE */
  get text() {
    const { ORBIT, HEAD_TURN, FOV, DISTANCE, FOCUS } = SELFIE;
    const lines = [
      `  "ORBIT": { "AZIMUTH": ${ORBIT.AZIMUTH}, "ELEVATION": ${ORBIT.ELEVATION}, "ZOOM": ${ORBIT.ZOOM}, "FOCUS": [${ORBIT.FOCUS.join(', ')}], "TIME": ${ORBIT.TIME} }`,
      `  "HEAD_TURN": ${HEAD_TURN}`, `  "FOV": ${FOV}`, `  "DISTANCE": ${DISTANCE}`, `  "FOCUS": [${FOCUS.join(', ')}]`,
    ];
    return `{\n${lines.join(',\n')}\n}`;
  }

  async copy() {
    const button = this.$('[data-do=copy]'), box = this.$('textarea');
    let label = '✓ 已复制';
    try {
      await navigator.clipboard.writeText(this.text);
    } catch {
      box.hidden = false;
      box.value = this.text;
      box.focus();
      box.select();
      label = '请按 Ctrl+C';
    }
    button.textContent = label;
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => { button.textContent = '复制参数'; }, 1800);
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.photoFrame);
    clearTimeout(this.copyTimer);
    this.phase = null;
    this.abort.abort();
    this.resizeObserver.disconnect();
    this.game.onPreviewEnd = null;
    this.toggle.remove();
    this.panel.remove();
    for (const [path, value] of this.initial) write(path, value);
  }
}
