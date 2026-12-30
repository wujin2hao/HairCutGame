import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CUSTOMERS, GESTURE, HAIR, PHYSICS, SCISSOR, SCORING, SELFIE } from '../src/config.js';
import { STATE, StateMachine } from '../src/stateMachine.js';
import { GesturePlayer, buildGestureSequence } from '../src/systems/Gesture.js';
import {
  bezierAt, bladeRange, createStrands, cutStrand, deCasteljauLeft, findArcT, isCut, leftmostX, linkEdges, makeStrand, pointAtY, restoreStrand,
  strandPolyline, tipY, trimEdge,
} from '../src/systems/HairLogic.js';
import {
  ADVANCE, createScissorState, isPassComplete, pressScissor, queueAdvance, releaseScissor, stepFinish, stepScissor,
} from '../src/systems/Physics.js';
import { SoundFX } from '../src/systems/SoundFX.js';
import { REGISTRY, recognizeStyle } from '../src/systems/HairStyles.js';
import { KIND, STYLE_KIND, countReversals, diagnoseHaircut } from '../src/systems/SocialDiagnosis.js';
import { STYLED, audienceFor, buildPost, normalizeShopName } from '../src/systems/SocialPost.js';
import { lengthDeviation, scoreHaircut, starsFor } from '../src/systems/Scoring.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b} (±${eps})`);

function seeded(seed = 1) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const cutAll = (strands, y) => strands.forEach((s) => cutStrand(s, 0, 600, y));
const idle = { thrust: false, mode: ADVANCE.AUTO };

// ── 物理 ──────────────────────────────────────────────────
test('物理：单步与 v7 积分顺序逐项一致', () => {
  const sc = createScissorState();
  const dt = 1 / 60;
  stepScissor(sc, { ...idle, thrust: true }, dt);
  const vy = (1100 * dt - 2400 * dt) * Math.exp(-2 * dt);
  near(sc.vy, vy);
  near(sc.y, 230 + vy * dt);
  near(sc.x, 560 - 75 * dt);
});

test('物理：dt 上限 50ms', () => {
  const a = createScissorState(), b = createScissorState();
  stepScissor(a, idle, 3);
  stepScissor(b, idle, 0.05);
  assert.deepEqual(a, b);
});

test('物理：30/60/144fps 下落基本一致', () => {
  const fall = (fps) => {
    const sc = createScissorState();
    for (let i = 0; i < fps * 0.4; i++) stepScissor(sc, idle, 1 / fps);
    return sc.y;
  };
  near(fall(60), fall(30), 4);
  near(fall(60), fall(144), 4);
});

test('物理：撞边界只清同向速度，可立即离开', () => {
  const floor = { ...createScissorState(), y: 469, vy: 500 };
  stepScissor(floor, idle, 0.016);
  assert.equal(floor.y, PHYSICS.maxY);
  assert.equal(floor.vy, 0);
  stepScissor(floor, { ...idle, thrust: true }, 0.016);
  assert.ok(floor.y < PHYSICS.maxY);

  const ceiling = { ...createScissorState(), y: 91, vy: -500 };
  stepScissor(ceiling, { ...idle, thrust: true }, 0.016);
  assert.equal(ceiling.y, PHYSICS.minY);
  assert.equal(ceiling.vy, 0);
});

test('物理：B 版不剪不动，每剪推进固定距离', () => {
  const sc = createScissorState();
  const run = () => { for (let i = 0; i < 60; i++) stepScissor(sc, { thrust: false, mode: ADVANCE.PER_CUT }, 1 / 60); };
  run();
  assert.equal(sc.x, PHYSICS.startX);
  queueAdvance(sc, ADVANCE.PER_CUT);
  queueAdvance(sc, ADVANCE.PER_CUT);
  run();
  near(sc.x, PHYSICS.startX - 2 * PHYSICS.advancePerCut, 1e-6);
  queueAdvance(sc, ADVANCE.AUTO);
  assert.equal(sc.pendingAdvance, 0);
});

// ── 几何与切割 ────────────────────────────────────────────
test('发丝：58 主 + 8 边缘，21 个采样点，|theta| 降序', () => {
  const strands = createStrands(seeded());
  assert.equal(strands.filter((s) => !s.isEdge).length, 58);
  assert.equal(strands.filter((s) => s.isEdge).length, 8);
  assert.ok(strands.every((s) => s.samples.length === HAIR.ARC_SAMPLES + 1));
  for (let i = 1; i < strands.length; i++) {
    assert.ok(Math.abs(strands[i - 1].theta) >= Math.abs(strands[i].theta));
  }
});

test('De Casteljau：左半段与原曲线重合', () => {
  const { p0, p1, p2, arcEnd } = makeStrand(0.4, { jitter: false });
  const t = 0.37;
  const { q0, r0, s } = deCasteljauLeft(p0, p1, p2, arcEnd, t);
  for (const u of [0, 0.25, 0.5, 0.8, 1]) {
    const a = bezierAt(p0, q0, r0, s, u), b = bezierAt(p0, p1, p2, arcEnd, u * t);
    for (const k of ['x', 'y', 'z']) near(a[k], b[k], 1e-9);
  }
});

test('直线段切割：缩短 endY，断发首尾正确，原始几何不变', () => {
  const s = makeStrand(0.2, { jitter: false });
  const original = structuredClone({ p0: s.p0, arcEnd: s.arcEnd, fullEnd: s.fullEnd });
  const removed = cutStrand(s, 0, 600, 300);
  assert.equal(tipY(s), 300);
  assert.equal(s.cutInArc, false);
  assert.deepEqual(removed.map((p) => p.y), [300, HAIR.CYBT]);
  assert.deepEqual({ p0: s.p0, arcEnd: s.arcEnd, fullEnd: s.fullEnd }, original);
});

test('弧段切割：切点落在刀刃高度，断发从切口连到原发梢', () => {
  for (const pos of [-0.5, -0.3, 0, 0.15, 0.45]) {
    const s = makeStrand(pos, { jitter: false });
    const removed = cutStrand(s, 0, 600, 220);
    assert.equal(s.cutInArc, true);
    near(s.cutEnd.y, 220, 1e-3);
    near(removed[0].y, s.cutEnd.y, 1e-9);
    assert.equal(removed.at(-1).y, HAIR.CYBT);
    near(strandPolyline(s, 24).at(-1).y, s.cutEnd.y, 1e-9);
  }
});

test('重复切割只能更短；范围外、刀刃低于发梢、高于发根均不命中', () => {
  const s = makeStrand(0.1, { jitter: false });
  assert.equal(cutStrand(s, 0, 100, 300), null);
  assert.equal(cutStrand(s, 0, 600, 400), null);
  assert.equal(cutStrand(s, 0, 600, 100), null);
  assert.equal(isCut(s), false);
  assert.ok(cutStrand(s, 0, 600, 240));
  assert.equal(cutStrand(s, 0, 600, 300), null);
  const before = s.cutEnd.y;
  const second = cutStrand(s, 0, 600, 200);
  assert.ok(s.cutEnd.y < before);
  near(second.at(-1).y, before, 1e-9);
  restoreStrand(s);
  assert.equal(isCut(s), false);
  assert.equal(tipY(s), HAIR.CYBT);
});

test('刀刃区间为刀尖到螺丝', () => {
  assert.deepEqual(bladeRange({ x: 300, y: 250 }, 110), { x0: 245, x1: 300, y: 250 });
});

// ── 评分 ──────────────────────────────────────────────────
test('评分：完美切割 = 100 分 3 星', () => {
  const strands = createStrands(seeded());
  cutAll(strands, 285);
  const r = scoreHaircut({ targetY: 285, guideY: 285, strands });
  assert.equal(r.total, 100);
  assert.equal(r.stars, 3);
  assert.equal(r.cutCount, 58);
});

test('评分：同样偏差，剪短按 1.5× 惩罚', () => {
  assert.deepEqual(lengthDeviation(272, 280), { signed: -8, effective: 12 });
  assert.deepEqual(lengthDeviation(288, 280), { signed: 8, effective: 8 });
  const run = (y) => {
    const strands = createStrands(seeded());
    cutAll(strands, y);
    return scoreHaircut({ targetY: 290, guideY: 290, strands });
  };
  near(run(282).length, Math.exp(-1), 1e-9);
  near(run(298).length, Math.exp(-((8 / 12) ** 2)), 1e-9);
});

test('评分：虚线正确但完全不剪 = 0 分', () => {
  for (const targetY of [240, 310, 332]) {
    const r = scoreHaircut({ targetY, guideY: targetY, strands: createStrands(seeded()) });
    assert.equal(r.total, 0);
    assert.equal(r.stars, 0);
  }
});

test('评分：漏剪一半会拉大不平整度', () => {
  const strands = createStrands(seeded());
  strands.forEach((s) => cutStrand(s, 300, 600, 290));
  const r = scoreHaircut({ targetY: 290, guideY: 290, strands });
  assert.ok(r.unevenness > 40);
  assert.equal(r.stars, 0);
});

test('评分：锯齿切口按 GDD 公式扣直线分', () => {
  const strands = createStrands(seeded());
  strands.forEach((s, i) => cutStrand(s, 0, 600, i % 2 ? 285 : 295));
  const r = scoreHaircut({ targetY: 290, guideY: 290, strands });
  near(r.unevenness, 10, 1e-9);
  near(r.straight, Math.exp(-1), 1e-9);
});

test('评分：边缘填充发丝漏剪不影响分数', () => {
  const strands = createStrands(seeded());
  cutAll(strands.filter((s) => !s.isEdge), 290);
  assert.equal(scoreHaircut({ targetY: 290, guideY: 290, strands }).total, 100);
});

test('评分：记忆偏差与实剪偏差取较差者', () => {
  const strands = createStrands(seeded());
  cutAll(strands, 290);
  const r = scoreHaircut({ targetY: 290, guideY: 302, strands });
  near(r.memoryDiff, 12);
  near(r.actualDiff, 0, 1e-9);
  near(r.length, Math.exp(-((12 / SCORING.lengthTolerance) ** 2)), 1e-9);
});

test('评分：星级边界', () => {
  assert.deepEqual([100, 90, 89, 70, 69, 50, 49, 0].map(starsFor), [3, 3, 2, 2, 1, 1, 0, 0]);
});

// ── 比划与状态机 ──────────────────────────────────────────
test('比划：序列结构与停留时长符合 GDD', () => {
  const rng = seeded(7);
  for (let n = 0; n < 300; n++) {
    const targetY = 240 + rng() * 70;
    const steps = buildGestureSequence(targetY, rng);
    const real = steps.findIndex((s) => s.isReal);
    assert.equal(steps.filter((s) => s.isReal).length, 1);
    assert.equal(steps[real].y, targetY);
    assert.ok(real >= 1 && real <= 2 && steps.length - real - 1 <= 1);
    for (let i = 1; i < steps.length; i++) {
      assert.ok(Math.abs(steps[i].y - steps[i - 1].y) >= GESTURE.MIN_SEPARATION - 1e-9, '相邻停留点间距');
    }
    for (const s of steps) {
      const [lo, hi] = s.isReal ? GESTURE.REAL_STOP : GESTURE.FAKE_STOP;
      assert.ok(s.hold >= lo && s.hold <= hi);
      assert.ok(s.y >= GESTURE.TARGET_MIN && s.y <= GESTURE.TARGET_MAX);
      if (!s.isReal) assert.ok(Math.abs(s.y - targetY) >= GESTURE.MIN_SEPARATION - 1e-9);
    }
  }
});

test('比划：播放到结束，仅真目标期间点头', () => {
  const player = new GesturePlayer(buildGestureSequence(280, seeded(3)), { delay: 0.2 });
  let time = 0, nod = 0;
  while (!player.done && time < 20) {
    player.update(1 / 60);
    time += 1 / 60;
    if (player.nodding) {
      nod += 1 / 60;
      assert.ok(Math.abs(player.handY - 280) <= GESTURE.NOD_AMPLITUDE + 1e-9);
    }
  }
  assert.ok(player.done && !player.visible);
  assert.ok(nod >= 0.95 && nod <= 1.55, `点头时长 ${nod}`);
});

test('顾客：目标区间都在合法范围内', () => {
  for (const { target: [lo, hi] } of CUSTOMERS) {
    assert.ok(lo < hi && lo >= GESTURE.TARGET_MIN && hi <= GESTURE.TARGET_MAX);
  }
});

test('状态机：输入与更新只到达当前状态', () => {
  const log = [];
  const make = (name) => ({
    enter: () => log.push(`+${name}`), exit: () => log.push(`-${name}`),
    update: () => log.push(`u${name}`), handleInput: (e) => log.push(`${name}:${e}`),
  });
  const m = new StateMachine({ [STATE.GESTURING]: {}, [STATE.SETTING_GUIDE]: make('S'), [STATE.AIMING]: make('A') });
  m.transitionTo(STATE.GESTURING);
  m.handleInput('x');
  m.transitionTo(STATE.SETTING_GUIDE);
  m.handleInput('x');
  m.transitionTo(STATE.AIMING);
  m.update(0.1);
  assert.deepEqual(log, ['+S', 'S:x', '-S', '+A', 'uA']);
  assert.throws(() => m.transitionTo('NOPE'));
});

test('比划：随机数卡死在同一点时兜底仍保证间距', () => {
  for (const v of [0, 0.5, 0.999]) {
    for (const targetY of [240, 275, 310]) {
      const steps = buildGestureSequence(targetY, () => v);
      for (let i = 1; i < steps.length; i++) assert.ok(Math.abs(steps[i].y - steps[i - 1].y) >= GESTURE.MIN_SEPARATION);
    }
  }
});

// ── 弧段切割回归（Codex 审查 P0）──────────────────────────
test('弧段切割：按刀刃高度处的真实交点 X 判定，左右镜像一致', () => {
  for (const sign of [1, -1]) {
    // 逻辑坐标以 x = 300 为镜像轴
    const cut = (x0, x1, y) => {
      const s = makeStrand(sign * 0.5, { jitter: false });
      const range = sign > 0 ? [x0, x1] : [600 - x1, 600 - x0];
      return cutStrand(s, ...range, y);
    };
    assert.equal(cut(415, 470, 240), null, '只覆盖 arcEnd.x 不应命中');
    assert.ok(cut(357, 412, 240), '覆盖真实交点应命中');
    const probe = pointAtY(makeStrand(0.5, { jitter: false }), 180);
    assert.ok(probe.x < 375, `y=180 处交点 ${probe.x}`);
    assert.ok(cut(probe.x - 0.01, probe.x + 0.01, 180), '极窄区间命中');
    assert.equal(cut(probe.x + 0.01, 470, 180), null);
    assert.equal(cut(300, probe.x - 0.01, 180), null);
  }
});

test('弧段切割：区间端点为闭区间，未命中时状态不变', () => {
  for (const pos of [-0.5, -0.4, 0.1, 0.25, 0.4, 0.5]) {
    for (let y = 157; y < 332; y += 1.7) {
      const at = pointAtY(makeStrand(pos, { jitter: false }), y).x;
      assert.ok(cutStrand(makeStrand(pos, { jitter: false }), at, at + 55, y), `左端点 pos=${pos} y=${y}`);
      assert.ok(cutStrand(makeStrand(pos, { jitter: false }), at - 55, at, y), `右端点 pos=${pos} y=${y}`);
      assert.equal(cutStrand(makeStrand(pos, { jitter: false }), at + 1e-6, at + 55, y), null);
    }
  }
  const x = pointAtY(makeStrand(0.4, { jitter: false }), 230).x;
  const s = makeStrand(0.4, { jitter: false });
  const before = structuredClone(s);
  assert.equal(cutStrand(s, x + 0.001, x + 5, 230), null);
  assert.deepEqual(s, before);
});

test('弧段切割：同高 / 略低重剪不命中，发丝绝不变长', () => {
  for (const pos of [-0.5, -0.3, 0, 0.3, 0.48]) {
    const s = makeStrand(pos, { jitter: false });
    assert.ok(cutStrand(s, 0, 600, 240));
    near(s.cutEnd.y, 240, 1e-3);
    const tip = tipY(s);
    for (const y of [240, 240.01, 240.5, 260, 271, 300]) assert.equal(cutStrand(s, 0, 600, y), null, `y=${y}`);
    assert.equal(tipY(s), tip);
  }
});

test('弧段切割：连续剪短时 cutT 严格递减，断段高度严格递增且首尾相接', () => {
  const rng = seeded(11);
  for (let n = 0; n < 60; n++) {
    const s = makeStrand(rng() - 0.5, { rng });
    let t = Infinity, tip = tipY(s);
    for (let y = s.arcEnd.y + 5; y > 156; y -= 0.01 + rng() * 6) {
      const removed = cutStrand(s, 0, 600, y);
      assert.ok(removed, `更短的一剪不应漏剪：y=${y}`);
      near(tipY(s), y, 1e-3);
      assert.ok(tipY(s) < tip);
      if (s.cutInArc) assert.ok(s.cutT < t);
      near(removed.at(-1).y, tip, 1e-9);
      for (let i = 1; i < removed.length; i++) assert.ok(removed[i].y > removed[i - 1].y);
      if (s.cutInArc) t = s.cutT;
      tip = tipY(s);
    }
  }
});

test('发根高度不产生零长残段；弧直交界处无重合环', () => {
  const root = makeStrand(0.2, { jitter: false });
  for (const y of [HAIR.CY0, HAIR.CY0 - 1, HAIR.CY0 + 1e-9]) assert.equal(cutStrand(root, 0, 600, y), null);
  assert.equal(isCut(root), false);

  const joint = makeStrand(0.2, { jitter: false });
  assert.ok(cutStrand(joint, 0, 600, HAIR.CYB));
  const pts = strandPolyline(joint, 24);
  assert.equal(pts.length, 24);
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i].y > pts[i - 1].y);
  const removed = cutStrand(joint, 0, 600, 250);
  for (let i = 1; i < removed.length; i++) assert.ok(removed[i].y > removed[i - 1].y);
});

test('findArcT：反解误差远小于 0.001px', () => {
  const s = makeStrand(0.3, { jitter: false });
  for (let y = 156; y < 271; y += 3.7) near(bezierAt(s.p0, s.p1, s.p2, s.arcEnd, findArcT(s, y)).y, y, 1e-3);
});

// ── 评分补充 ──────────────────────────────────────────────
test('评分：虚线与实剪方向相反时，各自计惩罚再取较差', () => {
  const run = (guideY, cutY) => {
    const strands = createStrands(seeded());
    cutAll(strands, cutY);
    return scoreHaircut({ targetY: 290, guideY, strands });
  };
  const shortCut = run(300, 282);          // 虚线偏长 10，实剪偏短 8 → 12
  assert.equal(shortCut.lengthSource, 'actual');
  near(shortCut.length, Math.exp(-1), 1e-9);
  const longCut = run(284, 298);           // 虚线偏短 6 → 9，实剪偏长 8
  assert.equal(longCut.lengthSource, 'memory');
  near(longCut.length, Math.exp(-((9 / 12) ** 2)), 1e-9);
  assert.ok(longCut.memoryDiff < 0 && longCut.actualDiff > 0);
});

test('评分：仅剪一根得 0 星', () => {
  const strands = createStrands(seeded());
  cutStrand(strands.find((s) => !s.isEdge), 0, 600, 300);
  const r = scoreHaircut({ targetY: 300, guideY: 300, strands });
  assert.equal(r.cutCount, 1);
  assert.equal(r.stars, 0);
});

test('评分：平均高度正确的斜线仍被直线分惩罚', () => {
  const run = (slope) => {
    const strands = createStrands(seeded());
    strands.forEach((s) => cutStrand(s, 0, 600, 295 + (s.arcEnd.x - 300) * slope));
    return scoreHaircut({ targetY: 295, guideY: 295, strands });
  };
  const slight = run(0.01), steep = run(0.15);
  near(steep.actualDiff, 0, 0.5);
  assert.ok(slight.stars === 3 && steep.unevenness > 30 && steep.stars === 0);
});

// ── 剪刀动作与 B 版收尾 ───────────────────────────────────
test('剪刀：极短点按也会完全合拢并保持；按住不张开', () => {
  const sc = createScissorState();
  const dt = 1 / 120;
  pressScissor(sc);
  let closed = 0, reopened = false;
  for (let i = 0; i < 120; i++) {
    releaseScissor(sc, false, dt);
    stepScissor(sc, idle, dt);
    if (sc.openAmt <= SCISSOR.CLOSED_AMOUNT) closed += dt;
    reopened ||= sc.open;
  }
  assert.ok(closed >= 0.06, `合拢 ${closed}s`);
  assert.ok(reopened && sc.openAmt > 0.95);
  pressScissor(sc);
  for (let i = 0; i < 120; i++) { releaseScissor(sc, true, dt); stepScissor(sc, idle, dt); }
  assert.equal(sc.open, false);
});

test('B 版：第 32 剪越过最左发丝即结束，推进未完成前不结束', () => {
  const exitX = leftmostX(createStrands(seeded()));
  const sc = createScissorState();
  let presses = 0;
  while (!isPassComplete(sc, exitX)) {
    assert.ok(presses < 40);
    queueAdvance(sc, ADVANCE.PER_CUT);
    presses++;
    assert.equal(isPassComplete(sc, exitX), false);
    for (let i = 0; i < 12; i++) stepScissor(sc, { thrust: false, mode: ADVANCE.PER_CUT }, 1 / 60);
  }
  assert.equal(presses, 32);
});

test('B 版：快速连按的推进量逐次累积，不丢失', () => {
  const sc = createScissorState();
  for (let i = 0; i < 40; i++) queueAdvance(sc, ADVANCE.PER_CUT);
  for (let i = 0; i < 180; i++) stepScissor(sc, { thrust: false, mode: ADVANCE.PER_CUT }, 1 / 60);
  near(sc.x, PHYSICS.startX - 480, 1e-6);
  assert.equal(sc.pendingAdvance, 0);
});

// ── 音效降级 ──────────────────────────────────────────────
function fakeAudio({ failAt, closeThrows = false } = {}) {
  const log = { closed: 0, created: 0 };
  const param = () => new Proxy({}, { get: () => () => {}, set: () => true });
  const node = () => ({
    gain: param(), frequency: param(), Q: param(), connect: (n) => n, start() {}, stop() {},
  });
  class Ctx {
    constructor() { log.created++; if (failAt === 'constructor') throw new Error('no audio'); }
    state = 'running'; sampleRate = 100; currentTime = 0; destination = {};
    createGain() { return node(); }
    createBuffer() { return { getChannelData: () => new Float32Array(100) }; }
    createBufferSource() { return node(); }
    createBiquadFilter() { if (failAt === 'graph') throw new Error('graph'); return node(); }
    createOscillator() { if (failAt === 'play') throw new Error('play'); return node(); }
    close() { log.closed++; if (closeThrows) throw new Error('close'); return Promise.reject(new Error('close')); }
  }
  return { Ctx, log };
}
const playAll = (fx) => {
  fx.unlock(); fx.setLift(true); fx.snip(true); fx.tick(); fx.confirm(); fx.result(0); fx.result(3);
  fx.setMuted(true); fx.unlock(); fx.setLift(false); fx.dispose();
};

test('音效：正常环境可播放，不支持或任一环节抛错都降级静音', () => {
  const ok = fakeAudio();
  const fx = new SoundFX(ok.Ctx);
  playAll(fx);
  assert.equal(fx.failed, false);

  assert.doesNotThrow(() => playAll(new SoundFX(undefined)));
  for (const failAt of ['constructor', 'graph', 'play']) {
    for (const closeThrows of [false, true]) {
      const { Ctx, log } = fakeAudio({ failAt, closeThrows });
      const broken = new SoundFX(Ctx);
      assert.doesNotThrow(() => playAll(broken), failAt);
      assert.equal(broken.failed, true);
      assert.equal(broken.ctx, null);
      assert.equal(log.created, 1, '失败后不反复重建');
      assert.equal(log.closed, failAt === 'constructor' ? 0 : 1, '残余上下文已关闭');
    }
  }
});

// ── 第 2 轮复审回归 ───────────────────────────────────────
const mainCuts = (strands) => strands.filter((s) => !s.isEdge && isCut(s)).length;

test('弧尾附近的首剪不漏剪：完整发丝与先剪过直线段的发丝', () => {
  for (const pos of [-0.5, -0.3, 0, 0.2, 0.5]) {
    for (const gap of [0.002, 0.01, 0.1]) {
      for (const preCut of [null, 300, HAIR.CYB]) {
        const s = makeStrand(pos, { jitter: false });
        if (preCut) assert.ok(cutStrand(s, 0, 600, preCut));
        const y = s.arcEnd.y - gap;
        const removed = cutStrand(s, 0, 600, y);
        assert.ok(removed, `pos=${pos} gap=${gap} preCut=${preCut}`);
        assert.equal(s.cutInArc, true);
        near(tipY(s), y, 1e-3);
        near(removed.at(-1).y, preCut ?? HAIR.CYBT, 1e-9);
        for (let i = 1; i < removed.length; i++) assert.ok(removed[i].y > removed[i - 1].y);
        assert.equal(cutStrand(s, 0, 600, y), null, '同高重剪仍不命中');
      }
    }
  }
  assert.ok(cutStrand(makeStrand(0.5, { jitter: false }), 380, 435, 270.99));
});

test('弧直交界高度整排剪切：58/58 且满分', () => {
  for (const y of [270.98, 270.99, 270.999, 271]) {
    const strands = createStrands(() => 0.5);
    cutAll(strands, y);
    assert.equal(mainCuts(strands), 58, `y=${y}`);
    assert.equal(scoreHaircut({ targetY: y, guideY: y, strands }).total, 100);
  }
});

test('带抖动发丝在交界高度附近整排剪切不漏剪', () => {
  // Codex 复审给出的用例：LCG(1664525, 1013904223) seed = 1
  let state = 1;
  const lcg = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const strands = createStrands(lcg);
  cutAll(strands, 271.5160899695568);
  assert.equal(mainCuts(strands), 58);

  for (let seed = 1; seed <= 20; seed++) {
    for (const { arcEnd } of createStrands(seeded(seed))) {
      const row = createStrands(seeded(seed));
      cutAll(row, arcEnd.y - 0.002);
      assert.equal(mainCuts(row), 58, `seed=${seed} y=${arcEnd.y - 0.002}`);
    }
  }
});

test('收尾：A / B 版最后一剪都完整合拢并保持后才张开', () => {
  for (const mode of [ADVANCE.AUTO, ADVANCE.PER_CUT]) {
    for (const fps of [30, 60, 144]) {
      const dt = 1 / fps;
      const sc = createScissorState();
      const exitX = 184;
      // 停在差一步结束的位置下最后一剪
      sc.x = mode === ADVANCE.AUTO ? exitX + 0.1 : exitX + 4;
      pressScissor(sc);
      queueAdvance(sc, mode);
      while (!isPassComplete(sc, exitX)) {
        releaseScissor(sc, false, dt);
        stepScissor(sc, { thrust: false, mode }, dt);
      }
      let closed = 0;
      for (let t = 0; t < SCISSOR.FADE_OUT; t += dt) {
        const wasOpen = sc.open;
        stepFinish(sc, dt);
        if (!sc.open && sc.openAmt <= SCISSOR.CLOSED_AMOUNT) closed += dt;
        if (sc.open && !wasOpen) assert.ok(sc.closedTime >= SCISSOR.CLOSED_HOLD);
      }
      assert.ok(closed >= SCISSOR.CLOSED_HOLD - dt - 1e-9, `${mode} ${fps}fps 合拢 ${closed}s`);
      assert.ok(sc.open && sc.openAmt > 0.9, '淡出结束前重新张开');
    }
  }
});

test('自拍机位：用户确认的参数不得改动', () => {
  const { ORBIT, HEAD_TURN, FOV, DISTANCE, FOCUS } = SELFIE;
  assert.deepEqual({ ORBIT, HEAD_TURN, FOV, DISTANCE, FOCUS }, {
    ORBIT: { AZIMUTH: 0.69, ELEVATION: 0.47, ZOOM: 0.6, FOCUS: [41, 0, 17], TIME: 0.15 },
    HEAD_TURN: 0.07, FOV: 46, DISTANCE: 550, FOCUS: [-11, -35, 60],
  });
});

// ── 发型诊断与帖子 ────────────────────────────────────────
const TARGET = 285;
/** 按画面从左到右的序号逐根剪到 heightAt(i)；返回 null 表示不剪 */
function haircut(heightAt, { targetY = TARGET, guideY = targetY, seed = 1 } = {}) {
  const strands = createStrands(seeded(seed));
  strands.filter((s) => !s.isEdge).sort((a, b) => a.arcEnd.x - b.arcEnd.x).forEach((s, i) => {
    const y = heightAt(i);
    if (y !== null) cutStrand(s, 0, 600, y);
  });
  const score = scoreHaircut({ targetY, guideY, strands });
  return { score, ...diagnoseHaircut({ targetY, strands, score }) };
}

test('诊断：完美 = 3 星专用，无副诊断', () => {
  const r = haircut(() => TARGET);
  assert.equal(r.score.stars, 3);
  assert.deepEqual(r.primary, { kind: KIND.PERFECT });
  assert.equal(r.secondary, null);
});

test('诊断：没剪 / 剪一半', () => {
  assert.deepEqual(haircut(() => null).primary, { kind: KIND.BARELY_CUT, cutCount: 0, uncutCount: 58, half: false });
  assert.deepEqual(haircut((i) => (i >= 29 ? TARGET : null)).primary, { kind: KIND.BARELY_CUT, cutCount: 29, uncutCount: 29, half: true });
  const few = haircut((i) => (i > 54 ? TARGET : null));
  const post = buildPost(few.score, few, seeded(3));
  assert.match(post.caption, /剪了 3 根/);
  assert.doesNotMatch(post.caption, /一半/);
});

test('诊断：天线按照片方位计数，左右各自从外侧数', () => {
  const antenna = (...missed) => haircut((i) => (missed.includes(i) ? null : TARGET)).primary;
  assert.deepEqual(antenna(2), { kind: KIND.ANTENNA, strands: 1, neat: true, side: 'left', nth: 3 });
  assert.deepEqual(antenna(57), { kind: KIND.ANTENNA, strands: 1, neat: true, side: 'right', nth: 1 });
  assert.equal(antenna(28).side, 'middle');
  assert.equal(antenna(10, 30, 50).strands, 3);
  assert.notEqual(antenna(10, 20, 30, 50).kind, KIND.ANTENNA);
});

test('诊断：主体不齐时不说「就差一根」', () => {
  const r = haircut((i) => (i === 5 ? null : TARGET + (i >= 29 ? 12 : 0)));
  assert.equal(r.primary.kind, KIND.ANTENNA);
  assert.equal(r.primary.neat, false);
  assert.doesNotMatch(buildPost(r.score, r, seeded(1)).caption, /就差/);
});

test('诊断：恰好压在阈值上时，弧段二分误差不改变结论', () => {
  for (const eps of [-2e-5, 0, 2e-5]) {
    assert.equal(haircut(() => 250 + eps, { targetY: 265 }).primary.kind, KIND.TOO_SHORT, `${eps}`);
    assert.equal(haircut(() => 265 + eps, { targetY: 290 }).primary.aboveBrow, false, `${eps}`);
  }
});

test('边缘填充发丝：真实刀宽剪完满分后不留长须，且不越过相邻主发丝', () => {
  for (const rng of [() => 0.1, () => 0.9, seeded(1), seeded(2), seeded(3)]) {
    for (const y of [285, 272, 271.5, 271, 270.5, 270, 255]) {   // 含弧段与直线段交界
      const strands = createStrands(rng), links = linkEdges(strands);
      assert.equal(links.size, 8);
      for (let x = 415.5; x > 150; x -= 40) {
        strands.forEach((s) => cutStrand(s, x - 55, x, y));
        for (const [edge, neighbor] of links) trimEdge(edge, neighbor);
      }
      for (const [edge, neighbor] of links) {
        if (isCut(neighbor)) assert.ok(tipY(edge) <= tipY(neighbor) + 0.01, `${tipY(edge)} > ${tipY(neighbor)}`);
        else assert.equal(isCut(edge) && tipY(edge) > y + 1, false);
      }
    }
  }
  const strands = createStrands(() => 0.1), links = linkEdges(strands);
  for (const [edge, neighbor] of links) assert.equal(trimEdge(edge, neighbor), null, '相邻主发丝没剪时不动');
});

test('诊断：滑滑梯方向（Y 向下，右侧更低 = 右侧更长）', () => {
  assert.deepEqual(haircut((i) => 270 + i * 0.5).primary, { kind: KIND.SLOPE, longSide: 'right' });
  assert.deepEqual(haircut((i) => 300 - i * 0.5).primary, { kind: KIND.SLOPE, longSide: 'left' });
});

test('诊断：台阶状起伏判为狗啃，单次台阶不算', () => {
  assert.equal(haircut((i) => TARGET + (Math.floor(i / 12) % 2) * 14).primary.kind, KIND.CHOPPY);
  assert.notEqual(haircut((i) => TARGET + (i < 29 ? 0 : 14)).primary.kind, KIND.CHOPPY);
});

test('诊断：反转计数忽略小幅抖动与平台', () => {
  assert.equal(countReversals([0, 0, 5, 0, 5, 0], 6), 0);
  assert.equal(countReversals([0, 0, 8, 8, 16], 6), 0);
  assert.equal(countReversals([0, 8, 8, 0], 6), 1);
  assert.equal(countReversals([0, 10, 0, 10, 0], 6), 3);
  assert.equal(countReversals([10, 7, 4, 1, 4, 7, 10], 6), 1);
});

test('诊断：太短、眉上与整齐但长度不对', () => {
  assert.deepEqual(haircut(() => 268).primary, { kind: KIND.TOO_SHORT, aboveBrow: false });
  assert.deepEqual(haircut(() => 250).primary, { kind: KIND.TOO_SHORT, aboveBrow: true });
  assert.deepEqual(haircut(() => TARGET + 20).primary, { kind: KIND.WRONG_LENGTH, direction: 'long' });
  assert.deepEqual(haircut(() => TARGET - 9).primary, { kind: KIND.WRONG_LENGTH, direction: 'short' });
});

test('诊断：没听懂要求仅在虚线确实拉低星级、成品本身不错时出现', () => {
  const missed = haircut(() => TARGET, { guideY: TARGET + 20 });
  assert.equal(missed.score.stars, 0);
  assert.equal(missed.primary.kind, KIND.NOT_LISTENED);
  assert.equal(haircut(() => TARGET, { guideY: TARGET + 6 }).primary.kind, KIND.NOT_LISTENED);
  // 虚线也错，但成品自己就不行：说成品的问题
  assert.equal(haircut(() => TARGET + 20, { guideY: TARGET + 25 }).primary.kind, KIND.WRONG_LENGTH);
  // 低星但与虚线无关
  assert.notEqual(haircut((i) => 270 + i * 0.5).primary.kind, KIND.NOT_LISTENED);
});

test('诊断：各项都差一点时有兜底', () => {
  const r = haircut((i) => TARGET + 3 + (i === 20 ? 5 : 0) + (i === 40 ? -4 : 0));
  assert.ok(r.score.stars < 3);
  assert.equal(r.primary.kind, KIND.SO_SO);
});

test('诊断：右半区先剪，右稳左崩 = 先稳后崩', () => {
  const messy = (i) => TARGET + (Math.floor(i / 5) % 2) * 14;
  assert.equal(haircut((i) => (i >= 29 ? TARGET : messy(i))).secondary.kind, 'collapsed');
  assert.equal(haircut((i) => (i < 29 ? TARGET : messy(i))).secondary.kind, 'recovered');
  assert.equal(haircut((i) => (i === 5 ? null : TARGET)).secondary, null, '一根天线不算半边崩');
});

test('帖子：没听懂要求只吐槽沟通，不嘲外观', () => {
  for (const off of [20, 9]) {
    const r = haircut(() => TARGET, { guideY: TARGET + off });
    assert.equal(r.primary.kind, KIND.NOT_LISTENED);
    assert.ok(r.score.stars <= 1);
    for (let seed = 0; seed < 60; seed++) {
      const post = buildPost(r.score, r, seeded(seed));
      assert.ok(post.dislikes > post.likes);
      for (const { text } of post.hotComments) assert.match(text, /沟通|比划|耳朵|照片去|写在纸上/);
    }
  }
});

test('帖子：随机源取到边界值也不越界', () => {
  const r = haircut(() => TARGET);
  for (const v of [0, 1]) {
    for (const c of buildPost(r.score, r, () => v).hotComments) assert.ok(c.user && c.text && Number.isFinite(c.likes));
  }
});

test('帖子：任意剪法下星级与舆论一致，且诊断都有对应文案', () => {
  const rng = seeded(7), seen = new Set();
  for (let n = 0; n < 1500; n++) {
    const targetY = 240 + rng() * 70, amp = rng() ** 3 * 40, tilt = (rng() - 0.5) * rng() * 40;
    const off = (rng() - 0.5) * rng() * 50, miss = rng() < 0.3 ? rng() * 0.6 : 0, step = 3 + Math.floor(rng() * 15);
    const levels = Array.from({ length: 58 }, () => (rng() - 0.5) * amp);
    const r = haircut((i) => (rng() < miss ? null : targetY + off + levels[Math.floor(i / step)] + tilt * (i / 57 - 0.5)),
      { targetY, guideY: targetY + (rng() - 0.5) * rng() * 40, seed: n });
    const { stars, total } = r.score;
    const post = buildPost(r.score, r, rng);
    seen.add(`${Math.min(2, stars)}:${r.primary.kind}`);
    assert.ok(stars <= 1 ? post.dislikes > post.likes : post.likes > post.dislikes, `${total} 分 ${post.likes}/${post.dislikes}`);
    assert.equal(r.primary.kind === KIND.PERFECT, stars === 3);
    if (stars >= 2) assert.equal(r.secondary, null);
    for (const text of [post.caption, ...post.hotComments.map((c) => c.text)]) assert.doesNotMatch(text, /undefined|null|NaN/);
    assert.equal(new Set(post.hotComments.map((c) => c.text)).size, post.hotComments.length);
  }
  for (const kind of Object.values(KIND)) if (kind !== KIND.PERFECT) assert.ok(seen.has(`0:${kind}`), `0 星未覆盖 ${kind}`);
});

test('帖子：每个分数都满足赞踩约束，好评率随分数不降', () => {
  let last = -1;
  for (let total = 0; total <= 100; total++) {
    const stars = starsFor(total), a = audienceFor({ stars, total }, () => 0.5);
    assert.ok(stars <= 1 ? a.dislikes > a.likes : a.likes > a.dislikes, `${total}`);
    const rate = a.likes / (a.likes + a.dislikes);
    assert.ok(rate >= last - 0.01, `${total}: ${rate} < ${last}`);
    last = rate;
  }
  const heat = (total) => audienceFor({ stars: starsFor(total), total }, () => 0.5).views;
  assert.ok(heat(0) > heat(60) && heat(100) > heat(60), '神作与灾难都比平庸热闹');
});

test('店名：去 # 与空白、按字符限长、空名用默认', () => {
  assert.equal(normalizeShopName('  ##\uFF03 小剪刀  沙龙 '), '小剪刀 沙龙');
  assert.equal(normalizeShopName('   '), normalizeShopName(null));
  assert.equal(normalizeShopName('✂️😀'.repeat(20)), '✂️😀'.repeat(8));
  const family = '👨\u200D👩\u200D👧';
  assert.equal(normalizeShopName(family + '店'), family + '店');
  for (const blank of ['\u200B\u200D', '\uFE0F', '\u3164', '\u2800 ', 'e' + '\u0301'.repeat(500)]) {
    assert.equal(normalizeShopName(blank), normalizeShopName(''));
  }
  assert.equal(normalizeShopName('a\u0000\u202Eb'), 'ab');
});

// ── 特殊造型：公主切 ──────────────────────────────────────
/** cuts: [x0, x1, y] 按顺序下刀，用真实切割逻辑；同一剪法换多个种子以覆盖发丝参差 */
function styled(cuts, { targetY = TARGET, guideY = targetY, seed = 1 } = {}) {
  const strands = createStrands(seeded(seed));
  for (const [x0, x1, y] of cuts) for (const s of strands) cutStrand(s, x0, x1, y);
  const score = scoreHaircut({ targetY, guideY, strands });
  return { score, strands, ...diagnoseHaircut({ targetY, strands, score }) };
}
/** 居中的中间段，宽度为占全宽（232px）的比例 */
const middle = (ratio, y = 280) => [300 - 116 * ratio, 300 + 116 * ratio, y];
const eachSeed = (cuts, assertOn, opts) => { for (let seed = 1; seed <= 20; seed++) assertOn(styled(cuts, { ...opts, seed })); };
const isHime = ({ score }, min = 70) => {
  assert.equal(score.style?.id, 'hime');
  assert.equal(score.style.name, '公主切');
  assert.equal(score.total, score.style.total);
  assert.equal(score.stars, 2);
  assert.ok(score.total >= min && score.total <= 88, `${score.total}`);
};
/** 未识别：总分与星级都回到齐刘海原公式 */
const notHime = ({ score, primary }) => {
  assert.equal(score.style, null);
  assert.equal(score.total, score.straightTotal);
  assert.ok(score.total < 70, `${score.total}`);
  assert.notEqual(primary.kind, STYLE_KIND);
};

test('公主切：两侧不剪、中间 50%~75% 齐平 = 82~88 分、2 星', () => {
  for (const ratio of [0.5, 0.6, 0.75]) for (const y of [260, 280, 295]) eachSeed([middle(ratio, y)], (r) => isHime(r, 82));
  // 剪得越短，弧段上同样的刀宽会剪到更多根；宽度比例按根数计，因此略有扣分
  eachSeed([middle(0.6, 240)], (r) => isHime(r, 82));
  eachSeed([middle(0.75, 240)], (r) => isHime(r, 70));
});

test('公主切：两侧对称修短同样成立', () => {
  eachSeed([[0, 600, 320], middle(0.6, 270)], (r) => { isHime(r, 82); assert.equal(r.score.cutCount, 58); });
});

test('公主切：与目标长度、虚线高度无关，原字段保持齐刘海测量值', () => {
  for (const targetY of [240, 285, 310]) for (const guideY of [150, 285, 400]) {
    const { score, strands } = styled([middle(0.6)], { targetY, guideY });
    isHime({ score }, 88);
    near(score.memoryDiff, guideY - targetY);
    assert.ok(score.unevenness > 40 && score.straightTotal === 0);
    assert.deepEqual(recognizeStyle(strands), score.style);
  }
});

test('公主切：稍窄但整齐仍算，分数低于理想宽度', () => {
  eachSeed([middle(0.4)], (r) => { isHime(r, 71); assert.ok(r.score.total < 82, `${r.score.total}`); });
});

test('公主切：居中或偏心只剪一刀（55px）不触发', () => {
  for (const x of [240, 272.5, 300]) eachSeed([[x, x + 55, 280]], notHime);
});

test('公主切：每侧漏剪 1~3 根的天线不误判', () => {
  for (const count of [1, 2, 3]) for (const sides of ['left', 'right', 'both']) {
    for (let seed = 1; seed <= 20; seed++) {
      const r = haircut((i) => ((i < count && sides !== 'right') || (i > 57 - count && sides !== 'left') ? null : TARGET), { seed });
      notHime(r);
      if (sides !== 'both' || count === 1) assert.equal(r.primary.kind, KIND.ANTENNA);
    }
  }
});

test('公主切：中间过短（y < 230）或过长（y > 305）不算', () => {
  for (const y of [200, 227, 309]) eachSeed([middle(0.6, y)], (r) => { notHime(r); assert.equal(r.score.total, 0); });
});

test('公主切：阶梯不足 20px 不算', () => {
  for (const step of [12, 15, 18]) eachSeed([[0, 600, 300], middle(0.6, 300 - step)], notHime);
});

test('公主切：中间狗啃、两侧长短或宽窄明显不对称不算', () => {
  eachSeed([[230, 265, 280], [265, 300, 290], [300, 335, 278], [335, 370, 292]], notHime);
  eachSeed([[0, 300, 325], [300, 600, 300], middle(0.6, 265)], notHime);
  eachSeed([[260, 400, 280]], notHime);
});

test('公主切：3 星齐刘海不被覆盖', () => {
  for (const y of [240, 285, 305]) {
    eachSeed([[0, 600, y]], ({ score, primary }) => {
      assert.equal(score.style, null);
      assert.equal(score.stars, 3);
      assert.equal(primary.kind, KIND.PERFECT);
    }, { targetY: y });
  }
});

test('公主切帖子：专属文案，赞踩与热度完全复用 2 星档', () => {
  const r = styled([middle(0.6)]);
  assert.deepEqual({ primary: r.primary, secondary: r.secondary }, { primary: { kind: STYLE_KIND, style: 'hime' }, secondary: null });
  const texts = new Set();
  for (let seed = 0; seed < 60; seed++) {
    const post = buildPost(r.score, r, seeded(seed));
    assert.match(post.caption, /公主切/);
    assert.match(post.hotComments[0].text, /公主切/);
    assert.ok(post.likes > post.dislikes);
    const { likes, dislikes, views, comments } = post;
    assert.deepEqual({ likes, dislikes, views, comments }, audienceFor({ stars: 2, total: r.score.total }, seeded(seed)));
    assert.equal(new Set(post.hotComments.map((c) => c.text)).size, post.hotComments.length);
    for (const c of post.hotComments) { assert.doesNotMatch(c.text, /undefined|null|NaN/); texts.add(c.text); }
  }
  assert.ok(texts.size >= 6);
});

/** 按刀刃右端 x 依次下刀 */
const snips = (list) => list.map(([x, y]) => [x - 55, x, y]);

test('公主切：高弧段上发丝密集，单剪一刀仍不触发', () => {
  for (const x of [328.61, 328.7, 328.8]) {
    const r = styled(snips([[x, 230.1]]), { seed: 82 });
    assert.ok(r.score.cutCount >= 20, `${r.score.cutCount}`);
    notHime(r);
  }
  for (let y = 230; y <= 242; y += 2) for (let x = 285; x <= 370; x += 5) {
    for (let seed = 70; seed < 90; seed++) notHime(styled(snips([[x, y]]), { seed }));
  }
  // 先整排剪齐两侧再居中补一刀，同样不算
  for (let seed = 1; seed <= 20; seed++) notHime(styled([[0, 600, 300], ...snips([[328, 235]])], { seed }));
});

test('公主切：中间反复起伏达到狗啃标准不算，哪怕极差很小', () => {
  for (const seed of [1, 2, 3, 4, 5, 82]) {
    notHime(styled(snips([[380, 286.5], [355, 280], [305, 286.5], [275, 280]]), { seed }));
  }
  // 对照：同样的刀位，起伏不足 6px
  for (const seed of [1, 2, 3, 4, 5, 82]) isHime(styled(snips([[380, 283], [355, 280], [305, 283], [275, 280]]), { seed }));
});

test('公主切：恰好压在高度与落差门槛上，不受弧段二分误差影响', () => {
  const at = (y) => snips([[368, y], [340, y], [312, y], [287, y]]);
  for (let seed = 1; seed <= 100; seed++) {
    isHime(styled(at(230), { seed }));
    notHime(styled(at(229.5), { seed }));
  }
  eachSeed([[0, 600, 335], ...at(305)], (r) => assert.equal(r.score.style?.id, 'hime'));
  eachSeed(at(305.5), notHime);
});

test('造型：每个注册造型都有文案；缺文案或跨星级时退回该星级的通用口吻', () => {
  const texts = (post) => [post.caption, ...post.hotComments.map((c) => c.text)];
  for (const { id, name, evaluate } of REGISTRY) {
    assert.ok(id && name && typeof evaluate === 'function');
    const copies = Object.values(STYLED[id] ?? {});
    assert.ok(copies.length, `${id} 没有文案`);
    for (const { caption, comments } of copies) {
      assert.ok(caption && comments.length >= 3 && comments.every(Boolean));
      assert.equal(new Set(comments).size, comments.length);
    }
  }
  for (const id of [...REGISTRY.map((s) => s.id), '未配文案']) for (const total of [0, 60, 80, 95]) {
    const stars = starsFor(total), post = buildPost({ stars, total }, { primary: { kind: STYLE_KIND, style: id }, secondary: null }, seeded(1));
    for (const text of texts(post)) assert.ok(text && !/undefined|null|NaN/.test(text));
    assert.ok(stars <= 1 ? post.dislikes > post.likes : post.likes > post.dislikes);
    assert.equal(/公主切/.test(post.caption), id === 'hime' && stars === 2);
  }
});

test('造型：退化输入跳过识别，不抛错也不产生 NaN', () => {
  const simple = Array.from({ length: 58 }, () => ({ isEdge: false, cutInArc: false, endY: 285, fullEnd: { y: 333 } }));
  assert.equal(recognizeStyle(simple), null);
  assert.equal(scoreHaircut({ targetY: 285, guideY: 285, strands: simple }).total, 100);
  const few = createStrands(seeded(1)).filter((s) => !s.isEdge).slice(0, 8);
  assert.equal(recognizeStyle(few), null);
  const empty = scoreHaircut({ targetY: 285, guideY: 285, strands: [] });
  assert.equal(empty.total, 0);
  assert.equal(empty.style, null);
  for (const [key, v] of Object.entries(empty)) if (typeof v === 'number') assert.ok(Number.isFinite(v), `${key} = ${v}`);
  assert.equal(diagnoseHaircut({ targetY: 285, strands: [], score: empty }).primary.kind, KIND.BARELY_CUT);
});
