// 特殊造型识别：与顾客要求（targetY / guideY）无关，只看成品本身。无渲染依赖。
// 新增造型：写一个 evaluate(tips) 并加入 REGISTRY，再到 SocialPost 的 STYLED 补文案，评分主链路无需改动。
import { DIAGNOSIS, STYLES } from '../config.js';
import { tipX, tipY } from './HairLogic.js';
import { atLeast, atMost, countReversals, median, rangeOf } from './Measure.js';

/** 偏差在 slack 以内不扣分（发丝自带约 ±1px 的参差），超出后按高斯衰减 */
const falloff = (v, tolerance, slack = 0) => Math.exp(-((Math.max(0, v - slack) / tolerance) ** 2));

/** 对一种三段划分打分：[0, a) 左鬓角、[a, b) 中间刘海、[b, n) 右鬓角。不满足硬门槛返回 null */
function rateHime({ xs, ys }, a, b, cfg) {
  const left = ys.slice(0, a), middle = ys.slice(a, b), right = ys.slice(b);
  const midY = median(middle), leftY = median(left), rightY = median(right);
  if (!atLeast(midY, cfg.MIDDLE_Y[0]) || !atMost(midY, cfg.MIDDLE_Y[1])) return null;
  // 弧段越高发丝越密，一刀也能剪到很多根，因此另看切口的真实宽度
  if (rangeOf(xs.slice(a, b)) < cfg.MIN_SPAN) return null;
  if (countReversals(middle, DIAGNOSIS.choppyAmplitude) >= DIAGNOSIS.choppyReversals) return null;
  const step = Math.min(leftY, rightY) - midY;   // Y 向下：两侧更长 = 更大
  if (!atLeast(step, cfg.MIN_STEP)) return null;

  const width = middle.length / ys.length, [narrow, wide] = cfg.IDEAL_WIDTH;
  const parts = [
    { label: '中间平齐', value: falloff(rangeOf(middle), cfg.MIDDLE_FLAT, cfg.JITTER) },
    { label: '两侧平齐', value: falloff(Math.max(rangeOf(left), rangeOf(right)), cfg.SIDE_FLAT, cfg.JITTER) },
    { label: '长度对称', value: falloff(Math.abs(leftY - rightY), cfg.LENGTH_SYMMETRY, cfg.JITTER) },
    { label: '宽度对称', value: falloff(Math.abs(left.length - right.length), cfg.WIDTH_SYMMETRY, 1) },
    { label: '宽度比例', value: width < narrow ? falloff(narrow - width, cfg.NARROW_FALLOFF) : falloff(width - wide, cfg.WIDE_FALLOFF) },
    { label: '阶梯清晰', value: falloff(cfg.CLEAR_STEP - step, cfg.STEP_FALLOFF) },
  ];
  return { maxTotal: cfg.MAX_TOTAL, total: Math.round(cfg.MAX_TOTAL * parts.reduce((p, { value }) => p * value, 1)), parts };
}

/** 公主切：中间短而齐，两侧鬓角对称留长，交界处有明显阶梯 */
function evaluateHime(tips, cfg = STYLES.HIME) {
  const { ys } = tips, n = ys.length, starts = [], ends = [];
  for (let i = cfg.MIN_SIDE; i <= n - cfg.MIN_SIDE; i++) {
    if (atLeast(ys[i - 1] - ys[i], cfg.EDGE_JUMP)) starts.push(i);   // 由长变短
    if (atLeast(ys[i] - ys[i - 1], cfg.EDGE_JUMP)) ends.push(i);     // 由短变长
  }
  let best = null;
  for (const a of starts) {
    for (const b of ends) {
      const rated = b > a ? rateHime(tips, a, b, cfg) : null;
      if (rated && (!best || rated.total > best.total)) best = rated;
    }
  }
  return best;
}

/** evaluate({ xs, ys })：从左到右每根主发丝切口的真实位置 → { total, maxTotal, parts } 或 null */
export const REGISTRY = [
  { id: 'hime', name: '公主切', evaluate: evaluateHime },
];

/** 识别得分最高且达到门槛的造型：{ id, name, total, maxTotal, parts }；都不够格或缺少几何数据则为 null */
export function recognizeStyle(strands) {
  const main = strands.filter((s) => !s.isEdge);
  if (!main.every((s) => Number.isFinite(s.arcEnd?.x))) return null;
  main.sort((a, b) => a.arcEnd.x - b.arcEnd.x);
  const tips = { xs: main.map(tipX), ys: main.map(tipY) };
  let best = null;
  for (const { id, name, evaluate } of REGISTRY) {
    const rated = evaluate(tips);
    if (rated && rated.total >= STYLES.MIN_TOTAL && (!best || rated.total > best.total)) best = { id, name, ...rated };
  }
  return best;
}
