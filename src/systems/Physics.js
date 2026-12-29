import { PHYSICS, SCISSOR } from '../config.js';

export const ADVANCE = Object.freeze({ AUTO: 'A', PER_CUT: 'B' });

export function createScissorState(cfg = PHYSICS) {
  return { x: cfg.startX, y: cfg.startY, vy: 0, open: true, openAmt: 1, closedTime: 0, pendingAdvance: 0 };
}

export const clampDt = (dt, cfg = PHYSICS) => Math.min(Math.max(dt, 0), cfg.maxDt);

/** 积分顺序与 v5/v7 一致：重力 → 推力 → 阻尼 → 水平 → 位置 → 边界 → 开合 */
export function stepScissor(sc, { thrust, mode }, rawDt, cfg = PHYSICS) {
  const dt = clampDt(rawDt, cfg);

  sc.vy += cfg.gravity * dt;
  if (thrust) sc.vy -= cfg.thrustForce * dt;
  sc.vy *= Math.exp(-cfg.linearDrag * dt);

  if (mode === ADVANCE.PER_CUT) {
    const step = Math.min(sc.pendingAdvance, cfg.advanceSlideSpeed * dt);
    sc.pendingAdvance -= step;
    sc.x -= step;
  } else {
    sc.x -= cfg.autoAdvanceSpeed * dt;
  }
  sc.y += sc.vy * dt;

  // 只清掉朝向墙面的速度分量，避免粘墙
  if (sc.y < cfg.minY) { sc.y = cfg.minY; sc.vy = Math.max(0, sc.vy); }
  if (sc.y > cfg.maxY) { sc.y = cfg.maxY; sc.vy = Math.min(0, sc.vy); }

  stepOpening(sc, dt, cfg);
  return sc;
}

export function stepOpening(sc, dt, cfg = PHYSICS) {
  sc.openAmt += ((sc.open ? 1 : 0) - sc.openAmt) * Math.min(1, dt * cfg.openInterpRate);
}

/** 按下：开始一次闭合 */
export function pressScissor(sc) {
  sc.open = false;
  sc.closedTime = 0;
  sc.openAmt = Math.max(sc.openAmt, SCISSOR.REPRESS_OPEN);
}

/** 未按住时，刀刃合拢并保持 CLOSED_HOLD 之后才张开 */
export function releaseScissor(sc, held, dt) {
  if (sc.open) return;
  if (sc.openAmt <= SCISSOR.CLOSED_AMOUNT) sc.closedTime += dt;
  if (!held && sc.closedTime >= SCISSOR.CLOSED_HOLD) sc.open = true;
}

/** 收尾滑行：不再受力和响应输入，但最后一剪仍会完整合拢、保持、再张开 */
export function stepFinish(sc, rawDt, cfg = PHYSICS) {
  const dt = clampDt(rawDt, cfg);
  releaseScissor(sc, false, dt);
  stepOpening(sc, dt, cfg);
  sc.x -= cfg.autoAdvanceSpeed * dt;
}

/** 螺丝（刀刃右端）越过最左发丝且推进动作完成，即不可能再剪到头发 */
export const isPassComplete = (sc, leftX) => sc.x < leftX && sc.pendingAdvance === 0;

/** B 版：每次闭合累积一段固定推进距离 */
export function queueAdvance(sc, mode, cfg = PHYSICS) {
  if (mode === ADVANCE.PER_CUT) sc.pendingAdvance += cfg.advancePerCut;
}
