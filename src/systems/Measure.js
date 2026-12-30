// 发梢轮廓的共用测量，纯函数。诊断与造型识别共用同一套容差与狗啃标准。

/** 弧段切口由二分求得，恰好压在阈值上时允许微小误差 */
export const EPS = 1e-3;
export const atLeast = (v, limit) => v >= limit - EPS;
export const atMost = (v, limit) => v <= limit + EPS;

export const median = (values) => {
  const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
export const rangeOf = (values) => (values.length ? Math.max(...values) - Math.min(...values) : 0);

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
