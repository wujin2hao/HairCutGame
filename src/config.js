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

/** 特殊造型：只看成品，不看顾客要求。达到 MIN_TOTAL 且高于齐刘海得分才认定 */
export const STYLES = {
  MIN_TOTAL: 70,
  HIME: {
    MAX_TOTAL: 88,            // 封顶 2★，3★ 留给按要求剪出的齐刘海
    MIN_SIDE: 4,              // 每侧鬓角最少根数，漏剪 1~3 根的天线不算
    MIN_SPAN: SCISSOR.LEN / 2 + 5,   // 中间段切口的真实宽度（px）须超过一刀所及
    MIDDLE_Y: [230, 305],     // 中间刘海的合理高度（眉上 ~ 眼下）
    MIN_STEP: 20,             // 两侧至少比中间长这么多
    CLEAR_STEP: 32,           // 达到此落差阶梯分满分
    STEP_FALLOFF: 20,
    EDGE_JUMP: 10,            // 相邻两根高度差达到此值才可能是分界
    JITTER: 2,                // 发丝自带的参差，不扣分
    MIDDLE_FLAT: 10,
    SIDE_FLAT: 16,
    LENGTH_SYMMETRY: 14,
    WIDTH_SYMMETRY: 12,       // 单位：根
    IDEAL_WIDTH: [0.5, 0.75], // 中间段占全宽的比例
    NARROW_FALLOFF: 0.3,      // 单剪一刀约 24%，必然不及格
    WIDE_FALLOFF: 0.2,
  },
};

/** 发型诊断阈值（px 为逻辑坐标）。均为设计初值，待试玩校准 */
export const DIAGNOSIS = {
  barelyCutRatio: 0.6,    // 剪到的主发丝不超过此比例 = 没剪 / 剪一半
  hardlyCutRatio: 0.2,    // 不超过此比例 = 几乎没动剪刀，否则算剪到一半
  antennaPx: 12,          // 比整体趋势长出这么多才算漏网长须
  antennaMax: 3,
  antennaGap: 8,          // 最短的长须也要比其余发丝长出这么多
  antennaBodyRange: 24,   // 其余发丝太乱时，长须不再是重点
  middleSpan: 2,          // 距正中不超过几根时称「正中间」
  choppyAmplitude: 6,     // 小于此幅度的起伏视为同一平台
  choppyReversals: 2,
  slopeDrop: 5,           // 左右两端的总落差
  slopeShare: 0.6,        // 落差须占总起伏的比例，否则不是「斜」而是「乱」
  tooShortPx: 15,
  browY: 265,             // 眉毛所在高度
  neatRange: 8,
  wrongLengthPx: 5,
  halfNeatRange: 6,
  halfGap: 10,
};

export const SELFIE = {
  SHUTTER_AT: 1.25,       // 晚于发梢回弹
  DURATION: 1.65,
  SKIP_GUARD: 0.4,        // 剪到最后一刻的连按不应误跳过
  /** 观众看到的第三人称镜头：绕女生头部中心转到她的右上方。角度为弧度，坐标为世界坐标，ZOOM 越大越近 */
  ORBIT: { AZIMUTH: 0.69, ELEVATION: 0.47, ZOOM: 0.6, FOCUS: [41, 0, 17], TIME: 0.15 },
  RAISE_TIME: 0.55,
  /** 手机：放在她的左前方画面外侧；YAW 比真实朝向更偏观众，避免只看到一条窄边 */
  PHONE: { POSITION: [-150, -20, 260], YAW: -0.2, ROLL: 0.08, DROP: 380 },
  /** 快门闪光：LIGHT 为点光源强度，SHAKE 为低星时手机发抖的幅度 */
  FLASH: { TIME: 0.35, STAR_TIME: 0.25, LIGHT: 2.6, RANGE: 620 },
  SHAKE: 3.5,
  STILL_SHIFT: -80,       // 减少动态效果时镜头不转，手机外移以免挡脸
  HEAD_TURN: 0.07,        // 微转头，正值朝观众镜头一侧
  // 以下为后台拍照用的透视相机
  SIZE: 640,
  FOV: 46,
  DISTANCE: 550,
  FOCUS: [-11, -35, 60],    // 世界坐标
  /** 按星级的机位：offset 为相机相对正前方的偏移，roll 为歪头角度，ghost 为手抖重影。低星不歪头，否则会抵消刘海本身的倾斜 */
  POSES: [
    { offset: [25, -45], roll: 0, ghost: 4 },
    { offset: [15, -25], roll: 0, ghost: 0 },
    { offset: [0, 20], roll: 0, ghost: 0 },
    { offset: [-70, 80], roll: 0.06, ghost: 0 },
  ],
};

export const SHOP = { DEFAULT_NAME: 'Tony物理理发店', MAX_LENGTH: 16, MAX_UNITS: 180, STORAGE_KEY: 'haircut.shopName' };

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
