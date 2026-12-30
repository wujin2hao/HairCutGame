// 发丝几何与切割。无渲染依赖，坐标为逻辑坐标（Y 向下）+ z 深度。
import { CUT_PLANE_Z, HAIR, HAIR_ROOT_Z, HAIR_SIDE_WRAP_Z } from '../config.js';

export const lerp3 = (a, b, t) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
});

export function bezierAt(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
    z: a * p0.z + b * p1.z + c * p2.z + d * p3.z,
  };
}

/** De Casteljau 左半段：新曲线为 (p0, q0, r0, s) */
export function deCasteljauLeft(p0, p1, p2, p3, t) {
  const q0 = lerp3(p0, p1, t), q1 = lerp3(p1, p2, t), q2 = lerp3(p2, p3, t);
  const r0 = lerp3(q0, q1, t), r1 = lerp3(q1, q2, t);
  return { q0, r0, s: lerp3(r0, r1, t) };
}

export function makeStrand(pos, { jitter = true, rng = Math.random, ...visual } = {}) {
  const { R, CX, CY0, CYB, CYBT, ARC_SAMPLES } = HAIR;
  const j = (range) => (jitter ? (rng() - 0.5) * range : 0);
  const theta = Math.sign(pos) * Math.asin(Math.min(0.9999, Math.abs(pos) * 2));
  const sin = Math.sin(theta), cos = Math.cos(theta);
  const cpLen = (4 / 3) * R * Math.tan(Math.abs(theta) / 4);
  const jx = j(2.5), jy = j(2);
  // 垂落段位于切割平面；仅最外侧几根向脸侧后收，±2 的层次避免 z-fighting
  const endZ = CUT_PLANE_Z - HAIR_SIDE_WRAP_Z * sin ** 6 + j(4);

  const p0 = { x: CX + j(3), y: CY0, z: HAIR_ROOT_Z };
  const arcEnd = { x: CX + sin * R + jx, y: CYB + jy, z: endZ };
  const p1 = { x: p0.x + sin * cpLen, y: p0.y + cos * cpLen, z: HAIR_ROOT_Z + (endZ - HAIR_ROOT_Z) * 0.66 };
  const p2 = { x: arcEnd.x, y: arcEnd.y - cpLen, z: endZ };
  const fullEnd = { x: arcEnd.x, y: CYBT + jy, z: endZ };

  const samples = Array.from({ length: ARC_SAMPLES + 1 }, (_, i) => {
    const t = i / ARC_SAMPLES;
    return { ...bezierAt(p0, p1, p2, arcEnd, t), t };
  });

  return restoreStrand({ p0, p1, p2, arcEnd, fullEnd, theta, samples, ...visual });
}

/** 清除派生的切割状态，原始几何从不被修改 */
export function restoreStrand(s) {
  return Object.assign(s, {
    endY: s.fullEnd.y, cutInArc: false, cutT: 1, cutP1: null, cutP2: null, cutEnd: null,
  });
}

/** 58 根主发丝 + 两侧各 4 根边缘填充发丝；按 |theta| 降序，中分在最上层 */
export function createStrands(rng = Math.random) {
  const strands = [];
  for (let i = 0; i < HAIR.N; i++) {
    strands.push(makeStrand(i / (HAIR.N - 1) - 0.5, {
      rng, isEdge: false,
      w: 5 + rng() * 2.5,
      hueShift: (rng() - 0.5) * 16,
      ltop: 28 + (rng() - 0.5) * 5,
      lbot: 6 + (rng() - 0.5) * 3,
    }));
  }
  for (const deg of HAIR.EDGE_THETAS_DEG) {
    for (const sign of [-1, 1]) {
      strands.push(makeStrand(sign * Math.sin(deg * Math.PI / 180) / 2, {
        jitter: false, isEdge: true, w: 6.5, hueShift: 0, ltop: 28, lbot: 6,
      }));
    }
  }
  return strands.sort((a, b) => Math.abs(b.theta) - Math.abs(a.theta));
}

export const tipY = (s) => (s.cutInArc ? s.cutEnd.y : s.endY);
export const tipX = (s) => (s.cutInArc ? s.cutEnd.x : s.arcEnd.x);
export const isCut = (s) => s.cutInArc || s.endY < s.fullEnd.y;

const EPS_Y = 1e-3;   // 等高重剪视为未命中
const EPS_T = 1e-4;   // 发根保护：更小的 t 只剩零长残段
const EPS_X = 1e-9;   // 闭区间端点的浮点容差
const REFINE_STEPS = 16;

const bezierY = (s, t) => {
  const u = 1 - t;
  return u * u * u * s.p0.y + 3 * u * u * t * s.p1.y + 3 * u * t * t * s.p2.y + t * t * t * s.arcEnd.y;
};

/** 用预采样点夹出区间，再在原曲线 y(t) 上二分精化；不在弧段高度内返回 null */
export function findArcT(s, y) {
  const { samples } = s;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i], b = samples[i + 1];
    if (a.y > y || b.y < y || a.y === b.y) continue;
    let lo = a.t, hi = b.t;
    for (let k = 0; k < REFINE_STEPS; k++) {
      const mid = (lo + hi) / 2;
      if (bezierY(s, mid) < y) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }
  return null;
}

/**
 * 切一根发丝。未命中返回 null；命中则更新派生状态，
 * 并返回被剪下部分的折线点（切口 → 原发梢）。
 * 命中与否看发丝在刀刃高度处的真实 X：直线段即 arcEnd.x，弧段为曲线交点。
 */
export function cutStrand(s, bladeX0, bladeX1, bladeY) {
  if (bladeY >= tipY(s) - EPS_Y || bladeY <= s.p0.y) return null;
  const inBlade = (x) => x >= bladeX0 - EPS_X && x <= bladeX1 + EPS_X;

  if (bladeY >= s.arcEnd.y) {
    if (!inBlade(s.arcEnd.x)) return null;
    const removed = [{ ...s.arcEnd, y: bladeY }, { ...s.arcEnd, y: s.endY }];
    s.endY = bladeY;
    return removed;
  }

  const t = findArcT(s, bladeY);
  if (t === null || t < EPS_T) return null;
  // 已切入弧段时 t 必须严格减小，保证只会越剪越短；首次从直线段切入不受此限
  if (s.cutInArc && t >= s.cutT) return null;
  const { q0, r0, s: point } = deCasteljauLeft(s.p0, s.p1, s.p2, s.arcEnd, t);
  if (!inBlade(point.x)) return null;

  const removed = [];
  for (let i = 0; i <= 8; i++) {
    removed.push(bezierAt(s.p0, s.p1, s.p2, s.arcEnd, t + (s.cutT - t) * (i / 8)));
  }
  if (!s.cutInArc && hasStraight(s)) removed.push({ ...s.arcEnd, y: s.endY });
  Object.assign(s, { cutInArc: true, cutT: t, cutP1: q0, cutP2: r0, cutEnd: point });
  return removed;
}

/** 每根边缘填充发丝对应的相邻（X 最近）主发丝 */
export function linkEdges(strands) {
  const main = strands.filter((s) => !s.isEdge);
  const gap = (a, b) => Math.abs(a.arcEnd.x - b.arcEnd.x);
  return new Map(strands.filter((s) => s.isEdge)
    .map((edge) => [edge, main.reduce((best, s) => (gap(s, edge) < gap(best, edge) ? s : best))]));
}

/** 边缘填充发丝不计分，刀刃差一点没碰到时也不应留成长须：剪齐到相邻主发丝。返回值同 cutStrand */
export const trimEdge = (edge, neighbor) =>
  (isCut(neighbor) ? cutStrand(edge, -Infinity, Infinity, tipY(neighbor)) : null);

const hasStraight = (s) => s.endY - s.arcEnd.y > EPS_Y;

/** 最左侧可剪发丝的 X；螺丝越过它之后就不可能再剪到任何头发 */
export const leftmostX = (strands) => Math.min(...strands.map((s) => s.arcEnd.x));

/** 未切割前的发丝曲线在高度 y 处的点（用于内衬层） */
export function pointAtY(s, y) {
  if (y >= s.arcEnd.y) return { ...s.arcEnd, y };
  if (y <= s.p0.y) return s.p0;
  return bezierAt(s.p0, s.p1, s.p2, s.arcEnd, findArcT(s, y));
}

/** 刀刃区间：刀尖 → 中心螺丝 */
export const bladeRange = (sc, len) => ({ x0: sc.x - len / 2, x1: sc.x, y: sc.y });

/** 留存发丝的折线，点数恒为 count（便于原地更新固定拓扑的网格） */
export function strandPolyline(s, count) {
  const pts = [];
  if (s.cutInArc) {
    for (let i = 0; i < count; i++) {
      pts.push(bezierAt(s.p0, s.cutP1, s.cutP2, s.cutEnd, i / (count - 1)));
    }
    return pts;
  }
  // 恰好剪在弧直交界处时没有直线段，全部截面留给弧段，避免重合环
  const straight = hasStraight(s) ? Math.floor(count / 4) : 0;
  const arc = count - straight;
  for (let i = 0; i < arc; i++) pts.push(bezierAt(s.p0, s.p1, s.p2, s.arcEnd, i / (arc - 1)));
  for (let i = 1; i <= straight; i++) {
    pts.push({ ...s.arcEnd, y: s.arcEnd.y + (s.endY - s.arcEnd.y) * (i / straight) });
  }
  return pts;
}
