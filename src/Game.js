import { CUSTOMERS, GUIDE, SCISSOR, SELFIE } from './config.js';
import { STATE, StateMachine } from './stateMachine.js';
import { CustomerRig, EXPRESSION_BY_STARS } from './scene/CustomerRig.js';
import { DebugOverlay } from './scene/DebugOverlay.js';
import { GestureHand } from './scene/GestureHand.js';
import { GuideLine } from './scene/GuideLine.js';
import { HairSystem } from './scene/HairSystem.js';
import { ScissorRig } from './scene/ScissorRig.js';
import { SelfieRig } from './scene/SelfieRig.js';
import { StageScene } from './scene/StageScene.js';
import { GesturePlayer, buildGestureSequence } from './systems/Gesture.js';
import { bladeRange, leftmostX } from './systems/HairLogic.js';
import {
  ADVANCE, clampDt, createScissorState, isPassComplete, pressScissor, queueAdvance, releaseScissor, stepFinish, stepScissor,
} from './systems/Physics.js';
import { scoreHaircut } from './systems/Scoring.js';
import { diagnoseHaircut } from './systems/SocialDiagnosis.js';
import { buildPost } from './systems/SocialPost.js';
import { SoundFX } from './systems/SoundFX.js';
import { OverlayUI } from './ui/OverlayUI.js';

const INTRO_TIME = 0.6;
const INTRO_OFFSET = -760;
const TICK_SPACING = 5;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const prefersReducedMotion = () => reducedMotion.matches;
const NON_SKIP_KEY = /^(Tab|Shift|Control|Alt|AltGraph|Meta|CapsLock|F\d+)$/;
const TILTED_AIM_HINT = '3D 视角有投影差：以绿色参考线为准，或切回正面视角';

export class Game {
  constructor(root) {
    this.sound = new SoundFX();
    this.ui = new OverlayUI(root, this.#actions());
    this.stage = new StageScene(this.ui.view);
    this.customer = new CustomerRig();
    this.hair = new HairSystem(this.stage.scene);
    this.customer.hairAnchor.add(this.hair.group);
    this.scissor = new ScissorRig();
    this.hand = new GestureHand();
    this.guide = new GuideLine();
    this.debug = new DebugOverlay();
    this.selfieRig = new SelfieRig();
    this.stage.scene.add(this.customer.root, this.scissor.root, this.scissor.flashRoot, this.hand.root, this.guide.root, this.debug.root, this.selfieRig.root, this.selfieRig.light);

    this.options = { tilted: false, mode: ADVANCE.AUTO, debug: false, muted: false };
    /** 正按住的输入来源（key / canvas:id / touch:id），互不影响 */
    this.held = { lift: new Set(), snip: new Set() };
    this.sc = createScissorState();
    this.scissorAlpha = 0;
    this.ending = false;
    this.intro = 0;
    this.targetSeen = false;   // 本目标是否已被调试模式暴露
    this.skipped = false;
    this.targetY = null;
    this.playerGuideY = null;
    this.drag = null;          // { id, offset, tickY }
    this.result = null;
    this.previewing = false;   // 开发期机位预览：流程暂停，只摆自拍姿势
    this.onPreviewEnd = null;
    this.selfie = null;        // { time, taken, photo }；拍照失败时 photo 为 null

    this.machine = new StateMachine(this.#states(), (s) => { this.ui.setState(s); this.#syncDebugVisibility(); });
    this.#listen();
    this.ui.setToggles(this.options);
    this.#startCustomer(0);

    this.stage.warmUp();
    this.lastTime = null;
    this.stage.renderer.setAnimationLoop((ts) => this.#frame(ts));
  }

  get state() { return this.machine.current; }

  // ── 流程 ────────────────────────────────────────────────

  #startCustomer(index) {
    this.customerIndex = index;
    const c = CUSTOMERS[index % CUSTOMERS.length];
    this.customer.setCustomer(c);
    this.selfieRig.setCustomer(c);
    this.hair.regenerate(c.hue);
    this.#rollTarget();
    this.intro = INTRO_TIME;
    this.ui.setCustomer(c.name, index + 1);
    this.#beginRound();
  }

  #rollTarget() {
    const [lo, hi] = CUSTOMERS[this.customerIndex % CUSTOMERS.length].target;
    this.targetY = lo + Math.random() * (hi - lo);
    this.targetSeen = this.options.debug;
  }

  #beginRound() {
    this.playerGuideY = null;
    this.result = null;
    this.selfie = null;
    this.skipped = false;
    this.machine.transitionTo(STATE.GESTURING);
  }

  #actions() {
    const toggle = (key, apply) => () => {
      this.endPreview();
      this.options[key] = !this.options[key];
      apply(this.options[key]);
      this.ui.setToggles(this.options);
    };
    // 会推进流程的操作先结束机位预览，并让镜头与手机立即归位
    const flow = (fn) => () => {
      if (this.previewing) { this.endPreview(); this.resetSelfiePose(); }
      fn();
    };
    return {
      confirm: flow(() => this.machine.handleInput({ type: 'confirm' })),
      reset: flow(() => { this.hair.restore(); this.#rollTarget(); this.#beginRound(); }),
      retry: flow(() => { this.hair.restore(); this.#beginRound(); }),   // 同一顾客、同一目标
      next: flow(() => this.#startCustomer(this.customerIndex + 1)),
      skip: flow(() => this.#skip()),
      tilt: () => { this.endPreview(); this.#setTilted(!this.options.tilted); },
      editShop: () => this.endPreview(),
      debug: toggle('debug', (on) => { this.#syncDebugVisibility(); this.targetSeen ||= on; }),
      mute: toggle('muted', (on) => this.sound.setMuted(on)),
      mode: () => {
        this.endPreview();
        this.options.mode = this.options.mode === ADVANCE.AUTO ? ADVANCE.PER_CUT : ADVANCE.AUTO;
        this.sc.pendingAdvance = 0;
        this.ui.setToggles(this.options);
      },
      lift: (on, source) => this.#send({ type: 'lift', on, source }),
      snip: (on, source) => this.#send({ type: 'snip', on, source }),
    };
  }

  #setTilted(on) {
    this.options.tilted = on;
    this.stage.setTilted(on);
    this.ui.setToggles(this.options);
    this.ui.setHint(this.state, on && this.state === STATE.AIMING ? TILTED_AIM_HINT : undefined);
  }

  /** 自拍期间不论开关都不显示调试层，离开后按最新开关恢复 */
  #syncDebugVisibility() {
    const on = this.options.debug && this.state !== STATE.SELFIE && !this.previewing;
    this.debug.root.visible = on;
    this.ui.setDebugVisible(on);
  }

  #send(input) { if (!this.previewing) this.machine.handleInput(input); }

  // ── 自拍姿势与开发期预览 ────────────────────────────────

  /** 镜头环绕、举手机、转头；均从当前位置平滑过渡 */
  poseSelfie(on) {
    // 减少动态效果时镜头留在正面；机位预览是为了调镜头，不受此限
    const orbit = this.previewing || !prefersReducedMotion();
    this.stage.setOrbit(on && orbit);
    this.customer.turnTarget = on ? SELFIE.HEAD_TURN : 0;
    if (on) this.selfieRig.raise(orbit ? 0 : SELFIE.STILL_SHIFT); else this.selfieRig.lower();
  }

  /** 立即回到正面、手机收起的起点 */
  resetSelfiePose() {
    this.poseSelfie(false);
    this.stage.orbit = 0;
    this.selfieRig.hide();
    this.customer.faceFront();
  }

  /** 预览收尾：平滑退回进入预览时的姿态（真实自拍中途则是当时的进度） */
  settlePreview() {
    const { orbit, amount, turn, shift } = this.beforePreview;
    this.stage.orbitTarget = orbit;
    this.selfieRig.target = amount;
    this.selfieRig.shiftTarget = shift;
    this.customer.turnTarget = turn;
  }

  get previewSettled() {
    const { orbit, amount, shift } = this.beforePreview, { selfieRig } = this;
    return this.stage.orbit === orbit && selfieRig.amount === amount && selfieRig.shift === shift;
  }

  get selfiePoseAtRest() { return this.stage.orbit === 0 && this.selfieRig.amount === 0; }

  /** 用后台相机拍一张正面照 */
  shootSelfie(stars = this.result?.stars ?? 2) {
    return this.stage.captureSelfie(SELFIE.POSES[stars], {
      hidden: [this.guide, this.scissor, this.hand, this.debug, this.selfieRig].map((part) => part.root).concat(this.scissor.flashRoot),
      neutralize: () => {
        const restores = [this.customer.neutralize(), this.selfieRig.dim()];
        return () => restores.forEach((restore) => restore());
      },
    });
  }

  beginPreview() {
    if (this.previewing) return;
    this.previewing = true;
    this.#releaseKeys();
    this.#endDrag();
    const { stage, selfieRig, customer } = this;
    this.beforePreview = {
      guide: this.guide.root.visible, hand: this.hand.root.visible, upright: customer.upright,
      orbit: stage.orbit, orbitTarget: stage.orbitTarget,
      amount: selfieRig.amount, target: selfieRig.target,
      shift: selfieRig.shift, shiftTarget: selfieRig.shiftTarget, shaking: selfieRig.shaking,
      turn: customer.turn, turnTarget: customer.turnTarget,
    };
    this.guide.root.visible = this.hand.root.visible = false;
    this.customer.upright = true;
    selfieRig.shaking = false;   // 调机位时手机保持稳定
    this.stage.setObstacle(null);
    this.ui.setPreview(true);
    this.#syncDebugVisibility();
  }

  /** 立即恢复到预览前的那一刻（含镜头、手机、转头的进度与目标），流程继续 */
  endPreview() {
    if (!this.previewing) return;
    this.previewing = false;
    const { guide, hand, upright, orbit, orbitTarget, amount, target, shift, shiftTarget, shaking, turn, turnTarget } = this.beforePreview;
    this.guide.root.visible = guide;
    this.hand.root.visible = hand;
    Object.assign(this.customer, { upright, turn, turnTarget });
    Object.assign(this.stage, { orbit, orbitTarget });
    Object.assign(this.selfieRig, { amount, target, shift, shiftTarget, shaking });
    if (this.state === STATE.SELFIE) this.poseSelfie(true);   // 预览期间系统的动态效果偏好可能已改变
    this.stage.setObstacle(null);
    this.ui.setPreview(false);
    this.#syncDebugVisibility();
    this.onPreviewEnd?.();
  }

  #skip() {
    if (this.state !== STATE.GESTURING && this.state !== STATE.SETTING_GUIDE) return;
    this.playerGuideY = this.guide.y;
    this.skipped = true;
    this.machine.transitionTo(STATE.AIMING);
  }

  // ── 状态 ────────────────────────────────────────────────

  #states() {
    return {
      [STATE.GESTURING]: {
        enter: () => {
          this.customer.setExpression('idle');
          this.customer.still = false;
          this.customer.faceFront();
          this.selfieRig.hide();
          this.guide.setMode('hidden');
          this.guide.setY(GUIDE.DEFAULT_Y);
          this.gesture = new GesturePlayer(buildGestureSequence(this.targetY), { delay: this.intro + 0.3 });
        },
        update: (dt) => {
          this.gesture.update(dt);
          this.hand.sync(this.gesture);
          this.customer.nodding = this.gesture.nodding;
          if (this.gesture.done) this.machine.transitionTo(STATE.SETTING_GUIDE);
        },
        exit: () => { this.hand.hide(); this.customer.nodding = false; },
      },

      [STATE.SETTING_GUIDE]: {
        enter: () => { this.customer.still = true; this.guide.setMode('editing'); },
        exit: () => this.#endDrag(),
        handleInput: (e) => this.#guideInput(e),
      },

      [STATE.AIMING]: {
        enter: () => {
          this.customer.still = true;
          this.intro = 0;
          this.resetSelfiePose();   // 上一局的回正可能还没播完，切割必须零视差
          this.guide.setMode('locked');
          this.sc = createScissorState();
          this.scissorAlpha = 0;
          this.ending = false;
          this.exitX = leftmostX(this.hair.strands);
          this.#releaseKeys();
          this.#setTilted(false);   // 自动回到零视差的正面视角
        },
        update: (dt) => this.#updateAiming(dt),
        exit: () => { this.#releaseKeys(); this.scissorAlpha = 0; },
        handleInput: (e) => this.#aimingInput(e),
      },

      [STATE.SELFIE]: {
        enter: () => {
          // 进入时即锁定星级与诊断，之后的一切表现都由它们决定
          const { targetY, hair: { strands } } = this;
          const score = scoreHaircut({ targetY, guideY: this.playerGuideY, strands });
          this.result = { ...score, practice: this.skipped || this.targetSeen, diagnosis: diagnoseHaircut({ targetY, strands, score }) };
          this.selfie = { time: 0, taken: false, photo: null };
          this.hair.clearPieces();
          this.customer.still = false;
          this.customer.setExpression(EXPRESSION_BY_STARS[score.stars]);
          this.customer.upright = score.stars <= 1;
          this.guide.setMode('hidden');
          this.selfieRig.shaking = score.stars <= 1;
          this.poseSelfie(true);
        },
        update: (dt) => {
          this.selfie.time += dt;
          if (this.selfie.time >= SELFIE.SHUTTER_AT) this.#takeSelfie();
          if (this.selfie.time >= SELFIE.DURATION) this.machine.transitionTo(STATE.RESULT);
        },
        handleInput: (e) => {
          if (e.type !== 'skip' && e.type !== 'pointerdown') return;
          if (this.selfie.time < SELFIE.SKIP_GUARD) return;
          this.#takeSelfie({ flash: false });   // 跳过：只拍照，不闪光
          this.machine.transitionTo(STATE.RESULT);
        },
        exit: () => {
          // 镜头、手机与转头都从当前位置平滑收回，跳过时也不会跳变
          this.poseSelfie(false);
          this.selfieRig.stopFlash();
          this.ui.clearFlash();
          this.customer.upright = false;
        },
      },

      [STATE.RESULT]: {
        enter: () => {
          this.guide.setMode('locked');
          this.ui.showResult(this.result, {
            customer: CUSTOMERS[this.customerIndex % CUSTOMERS.length],
            post: buildPost(this.result, this.result.diagnosis),
            photo: this.selfie.photo,
          });
          this.sound.result(this.result.stars);
        },
        // 每帧读取面板实际位置，窗口缩放时随之重新取景
        update: () => this.stage.setObstacle(this.ui.resultRect),
        exit: () => this.stage.setObstacle(null),
      },
    };
  }

  /** 按下快门，只尝试一次；失败则无图进入结算，不阻断流程 */
  #takeSelfie({ flash = true } = {}) {
    if (this.selfie.taken) return;
    this.selfie.taken = true;
    this.hair.settle();
    try {
      this.selfie.photo = this.shootSelfie();
    } catch (e) {
      console.warn('自拍失败，改为无图发帖', e);
    }
    if (flash) {
      this.selfieRig.flash(!prefersReducedMotion());
      this.ui.flash();
    }
    this.sound.shutter();
  }

  #guideInput(e) {
    if (e.type === 'confirm') {
      this.playerGuideY = this.guide.y;
      this.sound.confirm();
      this.machine.transitionTo(STATE.AIMING);
      return;
    }
    if (this.drag && e.id !== this.drag.id) return;   // 拖动期间忽略其他手指
    if (e.type === 'pointerdown' && e.point && this.guide.hitTest(e.point)) {
      this.drag = { id: e.id, offset: this.guide.y - e.point.y, tickY: this.guide.y };
      this.guide.setActive(true);
      this.ui.setCursor('grabbing');
    } else if (e.type === 'pointermove' && e.point) {
      if (!this.drag) {
        this.ui.setCursor(this.guide.hitTest(e.point) ? 'grab' : '');
        return;
      }
      this.guide.setY(e.point.y + this.drag.offset);
      if (Math.abs(this.guide.y - this.drag.tickY) >= TICK_SPACING) {
        this.drag.tickY = this.guide.y;
        this.sound.tick();
      }
    } else if (e.type === 'pointerup') {
      this.#endDrag();
    }
  }

  #endDrag() {
    this.drag = null;
    this.guide.setActive(false);
    this.ui.setCursor('');
  }

  #aimingInput(e) {
    if (this.ending) return;
    const { lift, snip } = this.held;
    const set = (sources, on, source) => (on ? sources.add(source) : sources.delete(source));
    switch (e.type) {
      case 'lift':
        set(lift, e.on, e.source);
        this.sound.setLift(lift.size > 0);
        break;
      case 'snip':
        if (e.on) this.#snip();
        set(snip, e.on, e.source);
        break;
      case 'pointerdown':
        this.#snip();
        snip.add(`canvas:${e.id}`);
        break;
      case 'pointerup':
        snip.delete(`canvas:${e.id}`);
        break;
    }
  }

  /** 一次按下 = 一次闭合剪切；松开后刀刃自动张开 */
  #snip() {
    pressScissor(this.sc);
    const hits = this.hair.cut(bladeRange(this.sc, SCISSOR.LEN));
    queueAdvance(this.sc, this.options.mode);
    this.scissor.flash(this.sc);
    this.sound.snip(hits > 0);
  }

  #releaseKeys() {
    this.held.lift.clear();
    this.held.snip.clear();
    this.sound.setLift(false);
  }

  #updateAiming(dt) {
    if (this.ending) {
      // 收尾：剪刀滑行淡出后结算
      stepFinish(this.sc, dt);
      this.scissorAlpha = Math.max(0, this.scissorAlpha - dt / SCISSOR.FADE_OUT);
      if (this.scissorAlpha === 0) this.machine.transitionTo(STATE.SELFIE);
      return;
    }
    this.scissorAlpha = Math.min(1, this.scissorAlpha + dt / SCISSOR.FADE_IN);
    releaseScissor(this.sc, this.held.snip.size > 0, dt);
    stepScissor(this.sc, { thrust: this.held.lift.size > 0, mode: this.options.mode }, dt);
    if (isPassComplete(this.sc, this.exitX)) {
      this.ending = true;
      this.#releaseKeys();
    }
  }

  // ── 输入 ────────────────────────────────────────────────

  #listen() {
    this.abort = new AbortController();
    const opts = { signal: this.abort.signal };
    const { canvas } = this.stage;
    const send = (input) => this.#send(input);

    window.addEventListener('keydown', (e) => {
      this.sound.unlock();
      if (e.target.closest?.('input')) return;   // 正在改店名
      if (this.state === STATE.SELFIE) {
        // 按住不放、浏览器快捷键、激活已聚焦的按钮都不算跳过
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || NON_SKIP_KEY.test(e.key)) return;
        if ((e.code === 'Space' || e.key === 'Enter') && e.target.closest?.('button')) return;
        e.preventDefault();
        send({ type: 'skip' });
        return;
      }
      if (this.previewing) return;
      if (e.code === 'KeyK' && !e.repeat) this.#skip();
      if (e.code === 'KeyJ' && !e.repeat) send({ type: 'snip', on: true, source: 'key' });
      if (e.code === 'Space') {
        if (this.state === STATE.AIMING) e.preventDefault();
        send({ type: 'lift', on: true, source: 'key' });
      }
    }, opts);
    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyJ') send({ type: 'snip', on: false, source: 'key' });
      if (e.code === 'Space') {
        if (this.state === STATE.AIMING) e.preventDefault();
        send({ type: 'lift', on: false, source: 'key' });
      }
    }, opts);
    window.addEventListener('pointerdown', () => this.sound.unlock(), { ...opts, capture: true });
    reducedMotion.addEventListener('change', () => {
      if (reducedMotion.matches) this.selfieRig.flashLit = false;
      if (this.state === STATE.SELFIE && !this.previewing) this.poseSelfie(true);
    }, opts);
    window.addEventListener('blur', () => { this.#releaseKeys(); this.#endDrag(); }, opts);

    const pointer = (type) => (e) => send({ type, id: e.pointerId, point: this.stage.pickCutPlane(e.clientX, e.clientY) });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.ui.endShopEdit();   // preventDefault 会让输入框保留焦点
      canvas.setPointerCapture(e.pointerId);
      pointer('pointerdown')(e);
    }, opts);
    canvas.addEventListener('pointermove', pointer('pointermove'), opts);
    canvas.addEventListener('pointerup', pointer('pointerup'), opts);
    canvas.addEventListener('pointercancel', pointer('pointerup'), opts);
    canvas.addEventListener('lostpointercapture', pointer('pointerup'), opts);
  }

  // ── 主循环 ──────────────────────────────────────────────

  #frame(ts) {
    const dt = clampDt((ts - (this.lastTime ?? ts)) / 1000);
    this.lastTime = ts;

    if (!this.previewing) this.machine.update(dt);

    this.intro = Math.max(0, this.intro - dt);
    this.customer.root.position.x = INTRO_OFFSET * (this.intro / INTRO_TIME) ** 3;
    this.customer.update(dt);
    this.selfieRig.update(dt, this.stage.camera.quaternion);
    this.hair.update(dt);
    this.scissor.sync(this.sc, this.previewing ? 0 : this.scissorAlpha, dt, this.stage.tilt > 0.01);
    this.ui.setKeys(this.held.lift.size > 0, this.sc.open);
    this.stage.update(dt);
    if (this.options.debug) this.#syncDebug();
    this.stage.render();
  }

  #syncDebug() {
    const { sc, hair } = this;
    this.debug.sync({ targetY: this.targetY, sc, showBlade: this.state === STATE.AIMING, strands: hair.strands });
    const { memory } = this.stage.renderer.info;
    this.ui.setDebug([
      `state    ${this.state}`,
      `targetY  ${this.targetY.toFixed(1)}`,
      `guideY   ${this.guide.y.toFixed(1)}`,
      `x / y    ${sc.x.toFixed(0)} / ${sc.y.toFixed(0)}`,
      `vy       ${sc.vy.toFixed(0)} px/s`,
      `cut      ${hair.cutCount}/58`,
      `falling  ${hair.fallingPieces.length}`,
      `geo/tex  ${memory.geometries}/${memory.textures}`,
    ]);
  }

  dispose() {
    this.stage.renderer.setAnimationLoop(null);
    this.abort.abort();
    this.hair.dispose();
    for (const part of [this.customer, this.scissor, this.hand, this.guide, this.debug, this.selfieRig]) part.dispose();
    this.stage.dispose();
    this.ui.dispose();
    this.sound.dispose();
  }
}
