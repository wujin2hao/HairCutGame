// 全部玩法数值使用 v7 的「逻辑坐标」：600×520、Y 轴向下、单位 px。
// 渲染层只通过 toWorldX / toWorldY 换算，1 世界单位 = 1 逻辑 px。

export const HAIR = {
  R: 116,
  EXTRA: 62,
  CX: 300,
  CY0: 155,
  CYB: 271,          // CY0 + R
  CYBT: 333,         // CYB + EXTRA
  N: 58,
  ARC_SAMPLES: 20,
  EDGE_THETAS_DEG: [78, 82, 86, 90],
  LEFT_X: 184,
  RIGHT_X: 416,
};

/** 切割平面：刘海垂落段、比划手、虚线、刀刃共用的逻辑深度 */
export const CUT_PLANE_Z = 112;
/** 发根深度，以及最外侧发丝向脸侧后收的深度 */
export const HAIR_ROOT_Z = -10;
export const HAIR_SIDE_WRAP_Z = 55;

export const PHYSICS = {
  gravity: 1100,
  thrustForce: 2400,
  linearDrag: 2.0,
  autoAdvanceSpeed: 75,   // A 版 px/s
  advancePerCut: 12,      // B 版 px/次
  advanceSlideSpeed: 240, // B 版推进时的滑动速度 px/s
  openInterpRate: 20,
  maxDt: 0.05,
  startX: 560,
  startY: 230,
  minY: 90,
  maxY: 470,
};

export const SCISSOR = {
  LEN: 110,
  MAX_OPEN_ANGLE: 0.42,
  FADE_IN: 0.5,
  FADE_OUT: 0.5,
  CLOSED_HOLD: 0.07,      // 刀刃完全合拢后至少保持的时间，快速点按也能看清
  CLOSED_AMOUNT: 0.12,    // openAmt 低于此值视为已合拢
  REPRESS_OPEN: 0.6,      // 合拢状态下再次按下时先弹开的幅度，保证每剪都有动作
};

export const GESTURE = {
  BASE_X: 165,
  OFFSCREEN_Y: 690,
  TRANSITION: 0.4,
  PAUSE_AFTER: 0.5,
  FAKE_STOP: [0.3, 0.8],
  REAL_STOP: [1.0, 1.5],
  TARGET_MIN: 240,
  TARGET_MAX: 310,
  MIN_SEPARATION: 12,     // 相邻停留点的最小间距，避免看不出换了位置
  NOD_AMPLITUDE: 4,
  NOD_FREQUENCY: 4,
};

export const GUIDE = {
  DEFAULT_Y: 260,
  MIN_Y: 175,             // CY0 + 20
  MAX_Y: 333,             // CYBT
  HIT_VERT: 12,
  X_PADDING: 34,          // 含右端把手
  HANDLE_X: 438,
  LOCKED_ALPHA: 0.3,
};

export const SCORING = {
  lengthTolerance: 12,
  straightTolerance: 10,
  overCutPenalty: 1.5,
};

export const VIEW = {
  WIDTH: 620,
  HEIGHT: 520,
  CENTER_X: 300,
  CENTER_Y: 330,
  TILT_AZIMUTH: 0.56,
  TILT_ELEVATION: 0.24,
};

export const CUSTOMERS = [
  { name: '小紫', hue: 265, band: '#7391b8', cloth: '#fbfaf2', blush: '#ffd0bf', target: [262, 300] },
  { name: '阿栗', hue: 338, band: '#e8788a', cloth: '#fff4ec', blush: '#ffc2b8', target: [240, 272] },
  { name: '青青', hue: 215, band: '#5fae95', cloth: '#f3faf4', blush: '#ffd0bf', target: [280, 310] },
  { name: '可可', hue: 18,  band: '#e0a43c', cloth: '#fdf7e6', blush: '#ffc9ae', target: [250, 290] },
];

export const toWorldX = (x) => x - 300;
export const toWorldY = (y) => 260 - y;
export const fromWorldX = (x) => x + 300;
export const fromWorldY = (y) => 260 - y;
