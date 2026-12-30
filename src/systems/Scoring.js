import { SCORING } from '../config.js';
import { isCut, tipY } from './HairLogic.js';
import { recognizeStyle } from './HairStyles.js';
import { rangeOf } from './Measure.js';

const gauss = (v, tolerance) => Math.exp(-((v / tolerance) ** 2));

/** signed > 0 偏长，< 0 偏短（Y 向下）；effective 为计入 1.5× 惩罚后的偏差 */
export function lengthDeviation(y, targetY, cfg = SCORING) {
  const signed = y - targetY;
  return { signed, effective: Math.abs(signed) * (signed < 0 ? cfg.overCutPenalty : 1) };
}

export const lengthScore = (effective, cfg = SCORING) => gauss(effective, cfg.lengthTolerance);
export const straightScore = (unevenness, cfg = SCORING) => gauss(unevenness, cfg.straightTolerance);

export function starsFor(total) {
  if (total >= 90) return 3;
  if (total >= 70) return 2;
  if (total >= 50) return 1;
  return 0;
}

/**
 * 长度分取「记忆偏差（虚线 vs 目标）」与「实剪偏差（平均发梢 vs 目标）」中较差的一个：
 * 只设对虚线却不剪、或虚线设错靠乱剪蒙对，都拿不到高分。
 * 只统计主发丝，边缘填充发丝不参与；一根都没剪直接 0 分。
 * 若成品是特殊造型且造型分更高，总分改取造型分；其余字段仍是齐刘海的测量值，straightTotal 为原得分。
 */
export function scoreHaircut({ targetY, guideY, strands }, cfg = SCORING) {
  const main = strands.filter((s) => !s.isEdge);
  const tips = main.map(tipY);
  const cutCount = main.filter(isCut).length;
  const averageY = tips.length ? tips.reduce((a, b) => a + b, 0) / tips.length : targetY;
  const unevenness = rangeOf(tips);

  const memory = lengthDeviation(guideY, targetY, cfg);
  const actual = lengthDeviation(averageY, targetY, cfg);
  const length = lengthScore(Math.max(memory.effective, actual.effective), cfg);
  const straight = straightScore(unevenness, cfg);
  // 先取整再映射星级，保证显示的分数与星级区间一致
  const straightTotal = cutCount === 0 ? 0 : Math.round(length * straight * 100);
  const found = recognizeStyle(strands);
  const style = found && found.total > straightTotal ? found : null;
  const total = style ? style.total : straightTotal;

  return {
    total, stars: starsFor(total), length, straight, unevenness, averageY,
    memoryDiff: memory.signed, actualDiff: actual.signed,
    lengthSource: memory.effective > actual.effective ? 'memory' : 'actual',
    cutCount, strandCount: main.length,
    straightTotal, style,   // style: { id, name, total, maxTotal, parts }；普通齐刘海为 null
  };
}
