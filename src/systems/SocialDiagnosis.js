// 发型诊断：只回答「差在哪」，好坏由 Scoring.js 的 stars / total 唯一裁定。无渲染依赖。
// 索引 0 = 照片画面最左；剪刀自右向左推进，所以右半区是「前半段」、左半区是「后半段」。
import { DIAGNOSIS } from '../config.js';
import { tipY } from './HairLogic.js';
import { lengthDeviation, lengthScore, starsFor } from './Scoring.js';

export const KIND = Object.freeze({
  PERFECT: 'perfect',
  BARELY_CUT: 'barelyCut',
  NOT_LISTENED: 'notListened',
  ANTENNA: 'antenna',
  CHOPPY: 'choppy',
  SLOPE: 'slope',
  TOO_SHORT: 'tooShort',
  WRONG_LENGTH: 'wrongLength',
  SO_SO: 'soSo',
});

/** 只有这些诊断有 2★ 的「小瑕疵」口吻，其余一律退回 SO_SO */
const MILD_KINDS = new Set([KIND.NOT_LISTENED, KIND.SLOPE, KIND.WRONG_LENGTH]);

/** 弧段切口由二分求得，恰好压在阈值上时允许微小误差 */
const EPS = 1e-3;
const atLeast = (v, limit) => v >= limit - EPS;
const atMost = (v, limit) => v <= limit + EPS;

const median = (values) => {
  const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const rangeOf = (values) => (values.length ? Math.max(...values) - Math.min(...values) : 0);

/** Theil–Sen 斜率：少数漏剪的长须不会把整条线带歪（最小二乘会） */
function robustSlope(xs, ys) {
  const slopes = [];
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) slopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]));
  }
  return median(slopes);
}

/** 升降反转次数。幅度不足 amplitude 的起伏视为同一平台，不改变方向 */
export function countReversals(ys, amplitude) {
  let lo = ys[0], hi = ys[0], dir = 0, count = 0;
  for (const y of ys) {
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
    const falling = dir >= 0 && atLeast(hi - y, amplitude), rising = dir <= 0 && atLeast(y - lo, amplitude);
    if (!falling && !rising) continue;
    if (dir !== 0) count++;
    dir = falling ? -1 : 1;
    lo = hi = y;   // 从新的极值点重新累计
  }
  return count;
}

export function hairFeatures(strands, cfg = DIAGNOSIS) {
  const main = strands.filter((s) => !s.isEdge).sort((a, b) => a.arcEnd.x - b.arcEnd.x);
  const xs = main.map((s) => s.arcEnd.x), ys = main.map(tipY);
  const slope = robustSlope(xs, ys);
  const base = median(ys.map((y, i) => y - slope * xs[i]));
  const residual = ys.map((y, i) => y - slope * xs[i] - base);

  const long = residual.flatMap((r, i) => (r > cfg.antennaPx + EPS ? [i] : []));
  const rest = ys.filter((_, i) => !long.includes(i));
  const isAntenna = long.length >= 1 && long.length <= cfg.antennaMax
    && atMost(rangeOf(rest), cfg.antennaBodyRange)
    && atLeast(Math.min(...long.map((i) => ys[i])) - Math.max(...rest), cfg.antennaGap);

  const half = ys.length / 2;
  const keep = (_, i) => !isAntenna || !long.includes(i);
  const left = ys.filter((y, i) => i < half && keep(y, i));
  const right = ys.filter((y, i) => i >= half && keep(y, i));
  return {
    count: ys.length,
    medianY: median(ys),
    range: rangeOf(ys),
    drop: slope * (xs.at(-1) - xs[0]),   // > 0：画面右侧更长
    antennas: isAntenna ? long.sort((a, b) => ys[b] - ys[a]) : [],
    bodyRange: rangeOf(rest),            // 除长须外的起伏
    reversals: countReversals(ys, cfg.choppyAmplitude),
    leftRange: rangeOf(left),
    rightRange: rangeOf(right),
  };
}

/** 照片上的方位：靠哪边、从那一边数第几根 */
export function placeOf(index, count, cfg = DIAGNOSIS) {
  if (Math.abs(index - (count - 1) / 2) <= cfg.middleSpan) return { side: 'middle', nth: null };
  return index < count / 2 ? { side: 'left', nth: index + 1 } : { side: 'right', nth: count - index };
}

function pickPrimary(f, { targetY, score }, cfg) {
  const { stars, cutCount, strandCount } = score;
  if (cutCount <= strandCount * cfg.barelyCutRatio) {
    return { kind: KIND.BARELY_CUT, cutCount, uncutCount: strandCount - cutCount, half: cutCount > strandCount * cfg.hardlyCutRatio };
  }

  // 只看成品本可拿到更高星，星级确实是被虚线拉低的：照片好看，只能怪没听进去
  const visible = lengthScore(lengthDeviation(score.averageY, targetY).effective) * score.straight;
  const visibleStars = starsFor(Math.round(visible * 100));
  if (score.lengthSource === 'memory' && visibleStars >= 2 && visibleStars > stars) return { kind: KIND.NOT_LISTENED };

  if (f.antennas.length) {
    return { kind: KIND.ANTENNA, strands: f.antennas.length, neat: atMost(f.bodyRange, cfg.neatRange), ...placeOf(f.antennas[0], f.count, cfg) };
  }
  if (f.reversals >= cfg.choppyReversals) return { kind: KIND.CHOPPY, reversals: f.reversals };
  if (atLeast(Math.abs(f.drop), cfg.slopeDrop) && atLeast(Math.abs(f.drop), f.range * cfg.slopeShare)) {
    return { kind: KIND.SLOPE, longSide: f.drop > 0 ? 'right' : 'left' };
  }
  const off = f.medianY - targetY;
  if (atMost(off, -cfg.tooShortPx)) return { kind: KIND.TOO_SHORT, aboveBrow: f.medianY < cfg.browY - EPS };
  if (atMost(f.range, cfg.neatRange) && atLeast(Math.abs(off), cfg.wrongLengthPx)) {
    return { kind: KIND.WRONG_LENGTH, direction: off < 0 ? 'short' : 'long' };
  }
  return { kind: KIND.SO_SO };
}

function pickSecondary(f, primary, cfg) {
  if (primary.kind === KIND.BARELY_CUT) return null;
  const [neat, messy] = [Math.min(f.leftRange, f.rightRange), Math.max(f.leftRange, f.rightRange)];
  if (!atMost(neat, cfg.halfNeatRange) || !atLeast(messy - neat, cfg.halfGap)) return null;
  return { kind: f.rightRange < f.leftRange ? 'collapsed' : 'recovered' };   // 先稳后崩 / 先崩后稳
}

/** score 为 scoreHaircut() 的结果。返回 { primary, secondary }，不含任何好坏判断 */
export function diagnoseHaircut({ targetY, strands, score }, cfg = DIAGNOSIS) {
  if (score.stars === 3) return { primary: { kind: KIND.PERFECT }, secondary: null };
  const f = hairFeatures(strands, cfg);
  const primary = pickPrimary(f, { targetY, score }, cfg);
  if (score.stars === 2) {
    return { primary: MILD_KINDS.has(primary.kind) ? primary : { kind: KIND.SO_SO }, secondary: null };
  }
  return { primary, secondary: pickSecondary(f, primary, cfg) };
}
