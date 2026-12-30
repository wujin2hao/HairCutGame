# 技术实现文档 · 头发与剪刀

> 配套实现：
> - [`Scene/hair-strand-demo-v5.html`](../Scene/hair-strand-demo-v5.html) — Step 1 剪刀手感
> - [`Scene/hair-strand-demo-v6.html`](../Scene/hair-strand-demo-v6.html) — Step 2 头发切割
> - [`Scene/hair-strand-demo-v7.html`](../Scene/hair-strand-demo-v7.html) — Step 4+5 状态机 + NPC 比划 + 设定虚线
>
> 关联设计：[`Docs/GDD-剪刘海.md`](GDD-剪刘海.md)

本文档前九章记录 2D 原型（v5~v7）的核心技术点：**头发几何与渲染**、**剪刀图像旋转与开合动画**、**剪刀物理积分**、**头发切割（v6）**、**状态机与游戏流程（v7）**；第十章补充 Three.js 3D 正式版（`src/`）中**结算迭代（3D 实拍自拍 + 发型诊断 + 类 Ins 社交媒体评分）**的技术实现方案。

---

## 一、坐标系与画布

```
画布：600 × 520 px
  ┌─────────────────────────┐
  │                         │  y=0
  │      头顶 CY0=155       │
  │       ↓                 │
  │   ◯ 头部圆 R=116        │
  │       ↓                 │
  │   ─── CYB=271（弧终点） │
  │       ↓ EXTRA=62        │
  │   ─── CYBT=333（发梢）  │
  │                         │
  │   脸 / 脖子 / 肩         │
  └─────────────────────────┘
```

| 常量 | 值 | 含义 |
|------|----|------|
| `CX` | 300 | 头部水平中心 |
| `CY0` | 155 | 头顶（发根所在） |
| `R` | 116 | 头形半径 |
| `CYB` | `CY0 + R = 271` | 圆弧终止 Y（发丝沿头形结束的位置） |
| `EXTRA` | 62 | 圆弧之后的直线下垂段长度 |
| `CYBT` | `CYB + EXTRA = 333` | 发梢最终 Y |
| `N` | 58 | 发丝总根数 |

> **关键设计**：每根发丝由两段构成 —— **沿头形包裹的弧段** + **顺势下垂的直线段**。这是后续做长度评估的基础（直线段是被剪的对象）。

---

## 二、发丝几何：弧段的三次 Bezier 近似

### 2.1 输入参数
`makeStrand(pos, jitter)` 接收一个归一化的横向位置 `pos ∈ [-0.5, +0.5]`，左半为负、右半为正、中分为 0。

### 2.2 角度映射
```javascript
theta = sign(pos) · arcsin( min(0.9999, |pos| · 2) )
```
- `pos = 0`  → `theta = 0`（正中分发，垂直向下）
- `pos = ±0.5` → `theta = ±π/2`（贴头侧到最宽处）
- `arcsin` 的非线性映射让发丝在头顶密集、两侧稀疏，符合真实头发分布。

### 2.3 三次 Bezier 控制点（弧段）
弧的两个端点：
- 起点 `p0 = (CX, CY0)`（头顶）
- 终点 `arcEnd = (CX + sin(theta)·R, CYB)`（沿头形圆弧）

控制点距离公式（圆弧的标准三次 Bezier 近似）：
```
cpLen = (4/3) · R · tan(theta / 4)
```
这是计算机图形学中将圆弧近似为三次 Bezier 的经典公式，**当 |theta| < π/2 时误差 < 0.03%**，肉眼无法察觉。

控制点几何：
- `p1 = p0 + (sin(theta), cos(theta)) · cpLen` —— 沿发根切线方向（向下偏向 theta 一侧）
- `p2 = arcEnd - (0, cpLen)` —— 沿弧终点的切线方向（向上）

### 2.4 直线下垂段
```
fullEnd = (arcEnd.x, CYBT)
```
弧结束后直接垂直向下到 `CYBT`。这一段是后续切割逻辑要操作的"可剪区域"。

### 2.5 抖动（jitter）
为打破完美对称，每根发丝在 `p0`、`arcEnd`、`fullEnd` 处加入小幅随机偏移（±2~3px）。在生成头发底色时关闭 jitter 以保证轮廓规整。

---

## 三、头发渲染管线

绘制顺序至关重要，决定层次感。每帧按如下顺序：

### 3.1 头部底层（drawHead）
椭圆脸 + 矩形脖颈 + 椭圆耳朵 + 五官。固定形状，不参与动态。

### 3.2 头发底色（drawBase）

**v5**：取 `pos = -0.5` 与 `pos = +0.5` 两根**无抖动**的"边界发丝"作为左右轮廓，加 `CYBT` 横线封底，构成块状区域填充暗紫渐变：
```
0%   #3e2153
35%  #200f30
100% #09060f
```
这层是"头发体积"的视觉基础，避免发丝缝隙露出脸部底色。

**v6 改动（路线 A）**：`drawBase()` 函数保留但**不再调用**。原因：底色块的下边界永远在 `CYBT`，发丝被切短后底色仍在，肉眼看不到切割效果。改为**纯发丝渲染**，靠下面 §3.6 的边缘填充发丝补齐侧边密度。

### 3.3 单根发丝（drawStrand）
每根发丝绘制三件事：
1. **路径**：从 `p0` → 通过 `bezierCurveTo(p1, p2, arcEnd)` → `lineTo(fullEnd)`
2. **颜色**：每根独立的 HSL 渐变（hue 抖动 ±8°，亮度顶端 ~28% / 末梢 ~6%）
3. **描边**：`lineWidth = 5~7.5`、`lineCap = 'round'`

### 3.4 排序技巧（z-order）
```javascript
strands.sort((a, b) => abs(b.theta) - abs(a.theta))
```
**绝对角度大的先画**（即两侧的发丝在底层），中分的发丝在最上层。这样头发中心区域不会被两侧的发丝压住，看起来更自然。

### 3.5 裁剪
绘制头发前 `ctx.rect(0, 0, W, CYBT + 4); ctx.clip()`，避免发丝因 jitter 溢出到肩膀以下。

### 3.6 边缘填充发丝（v6 新增）

去掉 `drawBase` 后，主体 N=58 根发丝按 `pos = (i/(N-1)) - 0.5` 均匀排布，会在两侧出现**曲率断层**导致的视觉缝隙。

**断层成因**：`theta = arcsin(2·|pos|)` 这个映射让 X 在 pos 上线性（发梢横向均匀），但 theta 在 pos 上非线性 —— `d(theta)/d(pos)` 在 |pos|→0.5 时趋向无穷。具体表现：

| pos | theta | cpLen | arcEnd.x |
|-----|-------|-------|----------|
| 0.5    | 90°   | ≈64 | 416 |
| 0.4825 | 75°   | ≈50 | 412 |
| 0.4649 | 68.4° | ≈45 | 408 |

主体最外两根（i=0 / i=57）X 只差 4px，但 cpLen 从 64 掉到 50，**最外那根弯得贴轮廓，紧邻的内侧那根曲率明显变浅**，看起来"突然变直"。

**解法**：在 `theta = 78° / 82° / 86° / 90°` 各补一根**无 jitter** 发丝（每侧 4 根，总 8 根），bridge 主体最外的 75° 到轮廓的 90°，每档曲率差 ~3.5°，肉眼平滑。反推 pos：

```javascript
const EDGE_THETAS_DEG = [78, 82, 86, 90];
EDGE_THETAS_DEG.forEach(deg => {
  const theta = deg * Math.PI / 180;
  [-1, +1].forEach(sign => {
    const pos = sign * Math.sin(theta) / 2;   // pos = sin(theta)/2
    const s = makeStrand(pos, false);          // 无 jitter
    strands.push(_buildStrandState(s, { w: 6.5, hue: 265, ltop: 28, lbot: 6 }));
  });
});
```

边缘发丝宽度 6.5px（略粗），固定 hue 265 不抖动，z-order 靠 `sort by |theta|` 自动落在最底层（|theta|=π/2 最大），主体发丝盖在上面，看起来像主体的延伸而非新元素。

---

## 四、剪刀渲染：旋转 + Clip 开合

### 4.1 资源
- 图源：`Assets/jiandao.png`，130×173 RGBA
- 原图朝向：握把在顶（rows 0~60），刀尖在底（rows 110~173）

### 4.2 旋转策略
Demo 中剪刀从右向左推进，刀尖必须朝左。对原图执行 `ctx.rotate(+π/2)`（顺时针 90°）：
- 原图顶（握把）→ 屏幕右侧
- 原图底（刀尖）→ 屏幕左侧 ✓

旋转后的显示尺寸：
```
SC_LEN   = 110         // 旋转后的水平长度（握把→刀尖）
SC_THICK = 130/173 · SC_LEN ≈ 83  // 旋转后的垂直厚度（保持原图比例）
```

### 4.3 旋转坐标系约定
执行 `ctx.rotate(+π/2)` 后，旋转坐标系 `(rx, ry)` 与世界坐标 `(X, Y)` 的关系：

| 旋转系轴 | 世界方向 |
|---------|---------|
| `+rx`   | 世界 +Y（向下） |
| `-rx`   | 世界 -Y（向上） |
| `+ry`   | 世界 -X（向左） |
| `-ry`   | 世界 +X（向右） |

绘制时：
- `drawImage` 的宽度参数 `DW = SC_THICK` → rx 方向（世界上下）
- `drawImage` 的高度参数 `DH = SC_LEN` → ry 方向（世界左右）

### 4.4 开合动画 —— 双 Clip 偏移法
合拢与张开走两条不同的渲染路径。

**合拢（openAmt < 0.5%）**：
```javascript
ctx.drawImage(scissorImg, -DW/2, -DH/2, DW, DH);
```
直接整张绘制。

**张开**：将图片在旋转系内**沿 rx 中线一分为二**，左半（rx<0）当作上叶片，右半（rx>0）当作下叶片，向各自外侧偏移 `openPx = openAmt · MAX_OPEN_PX`（`MAX_OPEN_PX = 14`）。

```javascript
// 上叶片：clip 限定在左半区，整图向 -rx 方向位移
ctx.save();
ctx.beginPath();
ctx.rect(-DW/2 - 2, -DH/2 - 4, DW/2 + 4, DH + 8);  // 左半 clip 框
ctx.clip();
ctx.drawImage(scissorImg, -DW/2 - openPx, -DH/2, DW, DH);
ctx.restore();

// 下叶片：clip 限定在右半区，整图向 +rx 方向位移
ctx.save();
ctx.beginPath();
ctx.rect(-2, -DH/2 - 4, DW/2 + 4, DH + 8);  // 右半 clip 框
ctx.clip();
ctx.drawImage(scissorImg, -DW/2 + openPx, -DH/2, DW, DH);
ctx.restore();
```

**为什么 clip 框比 DW/2 多 2~4 像素**：避免抗锯齿在分界线产生缝隙。

**世界方向核对**：上叶片在旋转系向 `-rx` 偏移 → 世界 `-Y` → 屏幕向上 ✓；下叶片向 `+rx` → 世界 `+Y` → 向下 ✓。

### 4.5 开合插值
按键时 `sc.open` 在 `false ↔ true` 间切换；每帧 `openAmt` 向目标值线性逼近：
```javascript
sc.openAmt += (target - sc.openAmt) · min(1, dt · 20)
```
速率 `20/s` 让一次开合在约 50ms 内完成，比击键反馈节奏快一档。

### 4.6 向量降级
图片加载失败时调用 `_drawFallback`，用两个梯形 + 椭圆握把 + 中心螺丝绘制。逻辑只在旋转系内做 `±ang` 旋转（最大 0.30 rad ≈ 17°），保证图片缺失也能继续测试物理手感。

---

## 五、物理积分

### 五个力 / 项，按固定顺序施加
每帧 `updatePhysics(dt)`：

```javascript
// 1. 重力（每帧累加）
sc.vy += CONFIG.gravity * dt;            // gravity = 1100

// 2. 抬升推力（按住空格时）
if (keys.space) sc.vy -= CONFIG.thrustForce * dt;  // thrust = 2400

// 3. 线性阻尼（指数衰减）
sc.vy *= Math.exp(-CONFIG.linearDrag * dt);        // drag = 2.0

// 4. 水平推进（恒定向左）
sc.x -= CONFIG.autoAdvanceSpeed * dt;              // 75 px/s

// 5. 位置积分
sc.y += sc.vy * dt;
```

### 5.1 为什么阻尼用 `exp(-k·dt)` 而不是 `vy *= 0.98`
- **帧率无关**：`exp(-k·dt)` 在不同 dt 下衰减一致，hi-fps 与 lo-fps 手感相同。
- **物理直观**：等效于连续时间下 $\dot v = -kv$ 的精确解。
- **参数语义清晰**：`k = 2.0` 即"约 0.35s 速度减半"（`ln 2 / 2 ≈ 0.347`）。

### 5.2 重力 / 推力 / 阻尼的设计配比
- `thrustForce / gravity = 2400 / 1100 ≈ 2.18`：按住时净加速度向上 1300 px/s²。
- 阻尼系数 2.0：单次 100ms 点按产生的 vy 增量在约 0.35s 内衰减一半 → 玩家无法靠"长按"飞起，只能"啵啵啵"维持悬停。
- **这一组比例是手感的核心**，调整任意一个都会显著改变难度。GDD 第九章给出的起手值与本 demo 实测略有差异，以 demo 为准。

### 5.3 边界处理
```javascript
if (sc.y < CONFIG.minY) { sc.y = minY; sc.vy = max(0, sc.vy); }
if (sc.y > CONFIG.maxY) { sc.y = maxY; sc.vy = min(0, sc.vy); }
```
**关键**：撞墙时**只清掉与墙同向的速度分量**，保留反向速度。这避免了"贴墙后无法离开"的 bug。

### 5.4 飞出左侧自动重置
```javascript
if (sc.x < -SC_LEN) resetScissor();
```
demo 阶段没有切割结束逻辑，剪刀飞出画面后回到右侧重新开始，方便反复测试手感。

### 5.5 dt 上限
```javascript
const dt = Math.min((ts - lastTime) / 1000, 0.05);
```
单帧最长 50ms。窗口失焦再切回时，dt 会很大，不限会导致剪刀瞬间穿地或飞出画面。

---

## 六、输入

| 输入 | 事件 | v5 行为 | v6 行为 |
|------|------|---------|---------|
| Space 按下 | `keydown` | `keys.space = true` | 同 v5 |
| Space 抬起 | `keyup`   | `keys.space = false` | 同 v5 |
| J 按下     | `keydown` | toggle `sc.open` | toggle `sc.open` **+ 调用 `performCut()`** |
| 鼠标左键   | `mousedown` | toggle `sc.open` | toggle `sc.open` **+ 调用 `performCut()`**（debug） |

> v6 的 J `keydown` 监听加了 `!e.repeat` 守卫，长按只触发一次切割，避免连发。

**v7 改动**：所有事件先到全局 dispatcher，再 route 到 `states[currentState].handleInput(e)`。AIMING 之外的状态会忽略 Space/J/canvas 鼠标点击。详见 §8.5。

---

## 七、头发切割（v6 新增）

v6 在 v5 物理基础上加入"剪刀闭合瞬间切断刀刃覆盖范围内发丝"的机制。无切割动画，瞬切。

### 7.1 刀刃范围

每根发丝被命中的判定基于刀刃区间，取自剪刀的几何：

| 量 | 取值 | 含义 |
|---|---|---|
| `bladeY`  | `sc.y` | 剪刀中心 Y（旋转后刀刃恰在中线） |
| `bladeX0` | `sc.x - SC_LEN/2` | 刀尖（剪刀左端） |
| `bladeX1` | `sc.x` | 中心螺丝（左半段为刀刃，右半为握把不切） |

### 7.2 数据结构改动（`makeStrand` + `initStrands`）

每根发丝在生成时**预采样**弧段成 21 个点（`t = 0/20 ~ 20/20`），运行时切割只查表，不再算 Bezier。

```javascript
// makeStrand 返回值新增字段：
samples: [{ x, y, t }; 21]   // 弧段的均匀 t 采样

// initStrands 每根 strand 新增切割状态：
endY:     fullEnd.y,   // 直线段切：发梢 Y 缩到这里
cutInArc: false,
cutP1:    null,        // 弧段切后新 bezier 的 cp1
cutP2:    null,        // 弧段切后新 bezier 的 cp2
cutEnd:   null,        // 弧段切后曲线上的实际切点
```

> 保留原始 `p0/p1/p2/arcEnd/fullEnd` 不动，"切"只在派生状态上发生，便于 reset 复原与潜在的二次切割比较。

### 7.3 切割判定（`performCut`）

对每根发丝按以下顺序判：

1. **X 范围**：`arcEnd.x` 不在 `[bladeX0, bladeX1]` → 跳过
2. **已比刀刃高**：当前发梢 Y（`cutInArc ? cutEnd.y : endY`）≤ `bladeY` → 跳过
3. **直线段切**（`bladeY ≥ arcEnd.y`）：直接 `endY = bladeY`
4. **弧段切**（`bladeY < arcEnd.y`）：走 §7.4

### 7.4 弧段切：20 采样找 t + De Casteljau 子分

> 用户约束：用数值采样近似找参数，不解析求交；但渲染必须保持 bezier 平滑。

**Step 1 · 采样找参数 t**

扫 `samples` 找首个跨过 `bladeY` 的相邻对 `(a, b)`，线性插值：

```javascript
u    = (bladeY - a.y) / (b.y - a.y)
tCut = a.t + (b.t - a.t) · u
```

**Step 2 · De Casteljau 在 tCut 处子分**

对原四点 `(p0, p1, p2, arcEnd)` 做一次 De Casteljau，截出"左半段"的新三次 Bezier：

```javascript
Q0 = lerp(p0,    p1,     t)
Q1 = lerp(p1,    p2,     t)
Q2 = lerp(p2,    arcEnd, t)
R0 = lerp(Q0,    Q1,     t)
R1 = lerp(Q1,    Q2,     t)
S  = lerp(R0,    R1,     t)   ← 曲线上的实际切点

cutP1 = Q0,  cutP2 = R0,  cutEnd = S
```

新的 `(p0, Q0, R0, S)` 仍是合法的三次 Bezier，绘制时保持平滑。

### 7.5 渲染分支（`drawStrand`）

```javascript
ctx.moveTo(p0);
if (cutInArc) {
  // 截短 bezier，无直线段
  bezierCurveTo(cutP1, cutP2, cutEnd);
} else {
  // 完整 bezier + 缩短的直线段
  bezierCurveTo(p1, p2, arcEnd);
  lineTo(arcEnd.x, endY);
}
```

渐变终点用实际终点（`cutEnd` 或 `(arcEnd.x, endY)`），保证根→梢明暗过渡正确。

### 7.6 重复切割（再切更短）

每次 `performCut` 已用 "新发梢 Y 必须更小" 作前置判断；进入弧段分支后，若已 `cutInArc`，再判 `bladeY < cutEnd.y` 才生效。注意：弧段切后无直线段，所以"已 cutInArc → 直线段重新切"这条路径不可能发生（bladeY 只会更小）。

### 7.7 调试可视化

调试模式（`btnDbg`）下额外显示：

- 每根发丝的 21 个采样点（蓝色 1.6px 圆点）
- 已发生弧段切的发丝在 `cutEnd` 处显示红色高亮
- 剪刀刀刃区间在 `(bladeX0, bladeY) ~ (bladeX1, bladeY)` 显示绿色虚线
- HUD 右上角添加 `cut = 已切数 / N`

---

## 八、状态机与游戏流程（v7 新增）

v7 引入显式状态机，把 v5/v6 的"剪刀世界"包成 `AIMING` 状态，前面接两个新状态：

```
GESTURING（NPC 比划，玩家观看）
   ↓ 自动衔接（手退场 + 0.5s 暂停）
SETTING_GUIDE（玩家拖动虚线）
   ↓ 点击「确认」按钮
AIMING（玩家操作剪刀切割，沿用 v6）
```

### 8.1 状态机骨架

每个状态是一个对象，含可选的 `enter / update / exit / handleInput`：

```javascript
const STATE = { GESTURING, SETTING_GUIDE, AIMING };
const states = { [STATE.GESTURING]: stateGesturing, ... };

function transitionTo(next) {
  if (currentState && states[currentState].exit) states[currentState].exit();
  currentState = next;
  if (states[next].enter) states[next].enter();
}
```

主循环只调当前状态的 `update(dt)`，事件分发只调 `handleInput(e)`，这样物理积分 / 输入响应自动按状态隔离。

### 8.2 GESTURING：NPC 比划

**生成阶段**（`buildGestureSequence`，在 `enter` 时调用一次）：

| 段 | 数量 | 停留时长 | 标记 |
|----|------|----------|------|
| 干扰停留 | 1~2 个 | 0.3~0.8s | `isReal=false` |
| **真目标** | 1 个 | **1.0~1.5s** | `isReal=true` |
| 干扰停留 | 0~1 个 | 0.3~0.8s | `isReal=false` |

每段以 `{ fromY, toY, holdDuration, isReal }` 记录，所有 Y 都从 `[HAIR_TARGET_Y_MIN, HAIR_TARGET_Y_MAX] = [240, 310]` 范围随机抽。生成时把 `realY` 写入 `game.targetY`（Step 6 评分会用）。

**运行阶段**（`update(dt)`）— 状态机内的子状态机：

| `gesture.phase` | 行为 |
|-----------------|------|
| `transition` | `handY = lerp(fromY, toY, easeInOut(t))`，`t = phaseTime / HAND_TRANSITION_TIME (0.4s)` |
| `hold`       | 保持 `toY`；若 `isReal`，叠加 `sin(2π·NOD_FREQ·t) · NOD_AMPLITUDE` 做点头 |
| `exiting`    | 序列走完，从最后位置回退到 `H+80`（屏幕外） |
| `paused`     | `HAND_PAUSE_AFTER (0.5s)` 后自动 `transitionTo(SETTING_GUIDE)` |

手图：`Assets/finger.png`，按 `HAND_BASE_X = 165` 居中绘制（脸的左侧，方便手调）。

### 8.3 SETTING_GUIDE：拖动虚线 + 确认按钮

**虚线状态**：
```javascript
const guide = { y: GUIDE_DEFAULT_Y, dragging: false };
```

**拖动判定**（`mousedown`）：
- 命中按钮（`CONFIRM_BTN` 矩形）→ `game.playerGuideY = guide.y; transitionTo(AIMING)`
- 命中虚线：`|y - guide.y| ≤ GUIDE_HIT_VERT (12)` **且** `x ∈ [HAIR_LEFT_X-20, HAIR_RIGHT_X+20]` → 进入拖动

**拖动**（`mousemove` 时若 `guide.dragging`）：
- `guide.y = clamp(mouseY, CY0+20, CYBT+20)` —— 限制在刘海可见范围

**渲染**：
- 红虚线（`#d04545`，`setLineDash([8, 6])`），横跨 `[HAIR_LEFT_X-10, HAIR_RIGHT_X+10]`
- 右端一个实心圆点把手暗示可拖
- 确认按钮 canvas 内绘制：白底 + 黑边 + 阴影 + "✓ 确认"，位置 `(W/2-60, 470, 120×36)`

### 8.4 AIMING：沿用 v5 物理 + v6 切割

`enter()` 调 `resetScissor()` 并将 `scissorFadeIn` 置 0；`update` 推进 `scissorFadeIn` 在 0.5s 内涨到 1，作为 `drawScissor` 的 `globalAlpha`。其余等同 v6。

进入 AIMING 后 `guide.y` 转存为 `game.playerGuideY`，虚线以 30% alpha 继续显示作为视觉参考。

剪刀飞出左侧（`sc.x < -SC_LEN`）触发 `resetGame()`：重置发丝、剪刀、`game.targetY/playerGuideY/guide.y`，回到 `GESTURING` 重新走流程。

### 8.5 输入屏蔽

| 状态 | Space | J | 鼠标 down/move/up |
|------|-------|---|-------------------|
| GESTURING     | 无效 | 无效 | 无效 |
| SETTING_GUIDE | 无效 | 无效 | 仅响应虚线拖动 + 按钮点击 |
| AIMING        | 抬升 | 切割 | 切割（debug） |

实现方式：`stateGesturing.handleInput` 是空函数；`stateSettingGuide.handleInput` 只匹配 `mousedown/move/up`；`stateAiming.handleInput` 处理键盘 + 鼠标的切割。

### 8.6 调试跳过

- **K 键**（在 `GESTURING` 或 `SETTING_GUIDE` 时）：直接跳到 `AIMING`，自动补未生成的 `targetY` / `playerGuideY`
- **`⏭ 直接进切割` 按钮**：同 K 键
- **🔵 调试**：HUD 右上角额外显示 `targetY / playerGuideY / guide.y`，GESTURING 阶段画出 `targetY` 横线（橙色虚线）

### 8.7 状态相关全局变量

```javascript
const game = {
  targetY:      null,   // NPC 真目标 Y（Step 6 评分用）
  playerGuideY: null,   // 玩家确认的虚线 Y（Step 6 评分用）
};
```

未来 Step 6 评分模块直接读这两个值，不需要再去状态机内部翻数据。

---

## 九、待实现部分（v7 之后 — 已在 Three.js 3D 版 `src/` 完成）

GDD 第十章开发优先级里的基础闭环（评分 `src/systems/Scoring.js`、顾客 3D 反应 `src/scene/CustomerRig.js`、断发掉落 `src/scene/HairSystem.js`、多顾客队列 `src/config.js`）均已在 3D 完整版实现。下表保留为历史记录：

| 项 | 关键技术点 | 对应模块（3D 版） |
|---|----------|---------|
| 评分 | 长度分（指数衰减 + 不对称惩罚）、直线分（max-min Y），用 `targetY` / `playerGuideY` / 主发丝发梢计算 | `src/systems/Scoring.js` + `STATE.RESULT` |
| 顾客反应 | 切割完成后切 `RESULT` 状态，根据星级切换 3D 表情与动效 | `src/scene/CustomerRig.js` |
| 掉落动画 | 切下来的发丝段加速度、旋转与重力，独立 `update`，落出画面释放几何体 | `src/scene/HairSystem.js` |
| 关卡 / 多顾客 | 每位顾客配色与比划目标区间不同，切下一位重新生成发丝 | `src/config.js` + `src/Game.js` |

---

## 十、结算迭代技术方案：3D 实拍自拍与社交媒体诊断系统

> 对应设计：[`Docs/GDD-剪刘海.md` §7.6](GDD-剪刘海.md#76-反馈呈现迭代升级3d-实拍自拍--类-ins-社交媒体评分)。
> *状态：已实现（`SocialDiagnosis.js` / `SocialPost.js` / `StageScene.captureSelfie()` / `OverlayUI.showResult()`）。诊断阈值见 `src/config.js` 的 `DIAGNOSIS`，机位与时长见 `SELFIE`，赞踩区间见 `SocialPost.js` 的 `TIERS`；均为初值，待真人试玩校准。*

### 10.1 状态机扩展

在现有 [`src/stateMachine.js`](../src/stateMachine.js) 的 4 状态之间插入 `SELFIE`：

```
GESTURING → SETTING_GUIDE → AIMING → SELFIE → RESULT
```

| 状态 | 进入动作 | 更新 / 交互 | 退出动作 |
|------|---------|------------|---------|
| `SELFIE` | ① 先执行 `scoreHaircut()` 与 `diagnoseHaircut()` 锁定星级与诊断<br>② 按星级切顾客表情与自拍滤镜/姿势<br>③ 隐藏虚线、剪刀、调试层并清掉残留断发<br>④ `poseSelfie(true)`：镜头环绕、举手机、微转头 | 1.25s 同帧截取 1:1 实拍照并闪光（晚于 0.7s 的发梢回弹）→ 1.65s 自动转 `RESULT`；重新按键/点击立即抓拍并进入 `RESULT`（前 0.4s、长按重复、浏览器快捷键不算）；抓拍只试一次，失败则无图进入 `RESULT` | `poseSelfie(false)`：镜头、手机、转头从当前位置平滑收回，不阻塞 `RESULT` |
| `RESULT` | 在 DOM 实体手机（机壳色取 `customer.band`）中渲染类 Ins 帖子（自拍图、文案、`#店名`、赞/踩、真实数据热评、星级、折叠 px 明细、练习局标记），播放结算音效 | 数字跳动不阻塞按钮；继续更新 `stage.setObstacle(ui.resultRect)` 保证 3D 脸部取景避让。外层 `.result` 必须静止，入场动画与滚动只放在内层 `.shell` / `.screen`，否则避让矩形会随动画跳动。`.actions` 与 `.shell` 并列且不参与位移，首帧即在最终位置（窄屏下随手机弹入会被舞台裁掉） | 清理遮挡矩形 |

### 10.2 3D 实拍自拍抓拍管线

- **两套相机**：画面始终由主镜头（正交）渲染；`PerspectiveCamera` 只在 `captureSelfie()` 内部用于拍帖子照片，按星级微调机位（`SELFIE.POSES`）。
- **主镜头环绕**（`SELFIE.ORBIT`，用户实调确认）：方位角 0.69、仰角 0.47 rad，缩放 0.6，焦点 (41, 0, 17)，0.15s 转到位。`StageScene.orbit` 是独立混合系数，叠加在 `tilt` 上；焦点从 `pivot` 平滑过渡，`pivot` 本身不变。进入 `AIMING` 时强制归零，保证切割零视差。
- **照片相机**（用户实调确认）：FOV 46、距离 550、焦点 (-11, -35, 60)；`HEAD_TURN` 0.07。
- **拍照时摆正**：同一 tick 内归零颈部旋转、角色居中、关闪光灯、隐藏手机与星芒，渲染并拷贝后在 `finally` 复原，再用主镜头重画。
- **`SelfieRig`**：手机、手、短袖手臂均不投影（主光会把影子投到脸上）；举起 / 收回由独立过渡值驱动，可随时反向。
- **闪光**：`PointLight` 常驻场景、平时强度 0、`decay = 0`。增减灯或切换其可见性会让全部材质重新编译。启动时 `warmUp()` 预编译手机与星芒材质，避免首次快门卡顿。快门前跳过只拍照不闪光；离开 `SELFIE` 时灯、星芒与白闪一律归零。
- **广角补景**：俯拍会露出下半身与地面，因此补了围布、腿脚、椅座、扶手、底座与地板；正面游戏视角基本看不到。
- **减少动态效果**：镜头不转（手机外移以免挡脸）、不打强光、不闪白。
- **开发期调参面板**：`src/dev/SelfieTuner.js`，仅 DEV 加载，不进入生产构建。
- **不做镜像翻转**：相机直接正对渲染，避免自拍左右镜像导致评论中「左边第 N 根」方位颠倒。
- **防空图导出**：WebGL 默认 `preserveDrawingBuffer: false`，需渲染到独立 1:1 离屏 `WebGLRenderTarget`（或同帧 `renderer.render(scene, selfieCamera)` 后立刻在同步 tick 内导出裁剪后的 1:1 DataURL / Canvas），导出完立刻切回主相机渲染，避免闪屏或读出空白图。
- **拍照前场景清理**：
  1. 隐藏 `guide.root`、`scissor.root`、`scissor.flashRoot`、`debug.root`；
  2. 调用 `hair.clearPieces()` 清除飞落断发；
  3. 等发丝回弹（`SWAY_TIME = 0.7s`）自然结束或在跳过时将其快进归零，确保截图中刘海静止清晰。
- **近景实测检查项**：
  1. 透视近景下 `toon.js` 背面挤出描边粗细与场景雾（`THREE.Fog`）的视觉表现需实机确认；
  2. 两侧共 8 根不计分的边缘填充发丝（`isEdge: true`）会出现在照片中，刀刃可能差零点几像素碰不到最外侧几根，因此每次下刀后由 `trimEdge()` 把它们剪齐到相邻主发丝；不影响计分。

### 10.3 发型诊断模块（`diagnoseHaircut`）

新增纯逻辑模块（如 `src/systems/SocialDiagnosis.js`，无 Three.js / DOM 依赖，便于单测），该迭代**不改动 [`src/systems/Scoring.js`](../src/systems/Scoring.js)**（之后的特殊造型见 10.7）。

#### 10.3.1 输入与零背离约定
- 输入：`{ targetY, strands, score }`（`score` 即 `scoreHaircut()` 的结果，下文记作 `scoreResult`）。
- **唯一裁判约束**：`scoreResult.stars` 与 `scoreResult.total` 决定情绪极性与赞踩区间，诊断仅负责挑选主/副标签及具体数据参数，**不得覆盖星级好坏**。

#### 10.3.2 稳健统计特征（仅基于按 `x` 升序排列的 58 根主发丝 `!s.isEdge`）
设排序后的主发丝发梢高度为 `y[0..57]`（逻辑坐标 Y 向下，索引 `0` 对应画面最左）：

1. **整体长短**：取 `y` 的中位数 `medianY` 与 `targetY` 的有符号差（抗个别离群长须干扰）。
2. **未剪/少剪检测**：基于 `scoreResult.cutCount` 与 `strandCount` 占比（触发「剪了个寂寞」）。
3. **强迫症天线（离群长须）**：统计显著低于中位数（即更长，`y[i] - medianY > OUTLIER_PX`）的少数发丝（如 1~3 根），记录其在画面上的位置索引（如「左边第 N 根 / 右边第 N 根」）。
4. **滑滑梯（整体倾斜）**：对 `(x[i], y[i])` 取 Theil–Sen 斜率 `slope`（两两斜率的中位数，不会像最小二乘那样被漏剪长须带歪）及总落差，同时记录高/低方向。
5. **狗啃 / 城墙垛口（台阶起伏）**：
   - **物理成因**：刀刃有效宽度 `SCISSOR.LEN / 2 = 55px` 覆盖整片刘海（宽约 232px）的近四分之一，且发丝只会越剪越短（每根最终停在切过它的最高一刀），因此实际轮廓呈**等高平台与台阶**，而非平滑正弦波。
   - **推荐算法**：先将相邻高度差小于平台容差（如 `2px`）的发丝合并为等高平台，再统计超过最小显著幅度（初值如 `6px`，待实测校准）的**升降方向反转次数**；反转达到阈值（如 2~3 次）即判定为狗啃/城墙垛口。
6. **没听懂要求**：只看实剪重算一次星级，当 `lengthSource === 'memory'`、重算结果 ≥ 2★ 且高于正式星级时命中，文案只吐槽「没听进去比划多长」，不与好看的自拍照片冲突。
7. **副诊断：右 → 左心态变化**：剪刀从右侧（高索引）推进到左侧（低索引）；分别计算右半区（前半段操作）与左半区（后半段操作）的局部平整度差异，差异显著时附加副诊断文案。**文案方位严格统一**：「左 / 右」指照片画面左右，「前半段 / 后半段」指操作先后。

#### 10.3.3 主/副诊断选取优先级（第一期）
- `stars === 3` → 固定主诊断「完美神作」（不附加负面吐槽）。
- `stars <= 2` → 按喜剧辨识度优先级选取 **1 个主诊断**（剪了个寂寞 → 没听懂要求 → 强迫症天线 → 狗啃/城墙垛口 → 滑滑梯 → 眉上事故 → 整齐但长度不对 → 说不上哪里怪兜底）；0~1★ 再视情况附 **至多 1 个副诊断**（右→左心态变化）。2★ 只用温和「小瑕疵」语气，且不附副诊断。

### 10.4 社交媒体帖子生成与 UI 安全

- **赞 / 踩与热评生成**：纯函数根据 `(stars, total, diagnosis, customer)` 确定性或带轻度随机生成：
  - `likes` / `dislikes` 指向 `#<店名>` 本次理发评分；硬约束：`stars <= 1` 时 `dislikes > likes`（灾难局 `dislikes >> likes`），`stars >= 2` 时 `likes > dislikes`。
  - 浏览数 / 评论数 / 单条热评点赞作为独立「话题热度」展示，呈现「神作与灾难都热闹、平庸局冷清」。
  - 评论模板接收诊断结构化参数（`side`, `indexFromEdge`, `count`, `firstHalfVsSecondHalf` 等）。
- **店名与防 XSS**：
  - 默认店名（如 `#Tony物理理发店` 或用户指定名）存储在前端状态/可选 `localStorage`，在顶部栏或帖子标签处提供内联编辑（限制最大字符数如 16 字，去首尾空白与 `#` 重复前缀）。
  - 现有 [`OverlayUI.js`](../src/ui/OverlayUI.js) 的 `showResult()` 使用 `innerHTML` 拼接面板；店名及任何用户输入字段**必须通过 `textContent` 写入 DOM**（或统一改为安全 DOM 构建），禁止拼入 `innerHTML`。
- **交互不阻塞与折叠明细**：
  - 赞/踩数字滚动动画与「重试本位 / 下一位顾客」按钮解耦，进入 `RESULT` 首帧即可点击；
  - 原有 `memoryDiff / actualDiff / unevenness / cutCount / length × straight` 明细放入 `<details>` 折叠块保留。

### 10.5 测试与验收计划

- **单元测试（`tests/gameLogic.test.mjs`）**：
  - 保持现有 `Scoring.js` 全部测试零修改通过；
  - 新增 `diagnoseHaircut()` 单测，覆盖 6 类问题 + 完美 + 没听懂要求兜底 + 副诊断右→左变化 + 平台合并升降反转边界用例；
  - 新增舆论映射单测，断言所有 0~1★ 用例均满足 `dislikes > likes`，且诊断永不推翻星级好坏。
- **构建与实机验收**：本地通过 `npm test` 与 `npm run build`（不推送 `main`，避免自动触发线上 GitHub Pages 部署），浏览器实机验证自拍构图、透视描边、8 根边缘发丝观感、跳过节奏与店名 XSS 防护。

### 10.6 工程、测试与协作复盘（避坑指南与验收基线）

> 沉淀自「3D 实拍自拍 + 社交媒体评分」多轮实现、实机调参与独立审查过程中的真实踩坑，供后续迭代直接对照防复发。

#### 10.6.1 3D 渲染与场景避坑
- **常驻灯光与首拍预编译**：闪光 `PointLight` 必须常驻场景、默认 `intensity = 0` 且 `decay = 0`（世界单位 = 逻辑像素），禁止运行时增减灯或切换灯光可见性引发全材质着色器重编译；同时在启动阶段通过 `warmUp()` 预编译隐藏道具/特效（如星芒）材质，避免首次按快门时卡顿。
- **开放参数先验极值穿帮**：给调参面板开放视角/缩放滑块时，必须先检查滑块各极值下的画面边界（例如 `ZOOM = 0.6` 会露出下半身、椅子底座与地面），同步补齐场景建模后再交付。
- **排查视觉效果的全部驱动源**：同一视觉表现可能来自多个源头（例如低星斜刘海可同时被相机 `roll` 与角色颈部 `rz` 抵消），加约束或修 Bug 时必须检查全部来源。

#### 10.6.2 状态管理、UI 布局与开发工具体验
- **预览快照一次列全字段**：进入临时覆盖态（如 `SelfieTuner` 预览）前，应把该模式可能改动的全部状态字段统一建表快照（`orbit / amount / target / turn / shift / shiftTarget / shaking`），退出或被工具栏操作打断时完整还原，避免同类遗漏反复出现。
- **静止外框与首帧可点按钮分离**：结算外层 `.result` 保持静止以保证 `StageScene.setObstacle(ui.resultRect)` 避让稳定；底部 `.actions` 按钮同样不得放进做位移动画的内层 `.shell`，必须独立固定在最终命中位（机壳内以 `.dock` 留位），防止窄屏动画第 0 帧触点被 `.stage { overflow: hidden }` 裁切。
- **状态退出彻底清理副作用**：离开 `SELFIE`（含跳过、重置、重试、下一位）必须同步清零 3D 点光源、星芒与 CSS 白闪动画（`.flash.on`）；收机归零后清理低星 `shaking` 标志。
- **开发工具符合直觉心智**：调参面板应「打开或拖滑块即刻生效（自动定格）」，并与「3D 视角预览」做好互斥切换，避免用户调参看不到画面变化；同时注意开发期浏览器 `localStorage` 存档会覆盖代码默认值，验收新配置前需先点「恢复默认」。

#### 10.6.3 测试与冒烟铁律
- **禁止测试替产品遮丑**：测试准备步骤绝不能做玩家实际做不到的事（此前冒烟脚本手动补剪边缘发丝，直接掩盖了满分局留长须的真实 Bug）。
- **断言读取真实几何与覆盖边界值**：涉及弧段切割的发梢检测必须读取真实发梢（`cutEnd` 而非仅 `endY`）；带随机目标的用例应固定种子或单独列出边界高度，避免偶发漏测。
- **前置边界验收清单**：自动化全绿不等于真人体验无问题。后续涉及演出/UI 改动时，开工前即纳入以下固定验收项：
  1. `420×820`、`360×640` 窄屏与宽屏下，结算动画第 0 帧及全过程按钮均在舞台内且 `elementFromPoint` 命中自身；
  2. `prefers-reduced-motion` 开启及运行中切换的行为，以及预览打断后的状态完整还原；
  3. 快门前跳过、闪光途中跳过/重置/重开后，灯光、星芒、CSS 动画与显存 `dispose` 全部回到基线；
  4. `Scoring.js` 零非预期改动，生产包 `dist/` 无开发工具残留。

#### 10.6.4 多人 / 多 Agent 协作与交付规范
- **严守单一写入权**：同一时间仅由一方修改代码文件，即便是小修也须先明确移交写入权再落盘，防止并发覆盖。
- **先看构图原型 + 独立只读审查**：视觉向改动先出最小构图原型给真人试玩再做精修；审查方保持只读，按 P0/P1/P2 给出文件行号与复现路径，显著提升排错效率。
- **拆分提交与谨慎推送**：改动跨度大时按功能拆分为清晰提交（如「诊断与帖子」「3D 自拍与实体手机」「调参面板与测试文档」）便于回退；推送 `main` 会自动触发 GitHub Pages 部署，必须由项目负责人明确确认后执行。

#### 10.6.5 当前已知限制
- **跨端兼容未覆盖**：目前仅在桌面 Chrome（DPR 1）完成浏览器冒烟验证；Safari、Firefox、真手机触控、中文输入法组合态及低端机启动预编译耗时均待后续实测。
- **极窄屏与脚本耗时**：`360×640` 下帖子评论需滚动查看；冒烟脚本现含 9 个场景，全量跑完需约 1~2 分钟，日常开发建议按单场景执行，提交前跑全量与 `smoke:dist`。

### 10.7 特殊造型识别（`HairStyles.js`）

#### 10.7.1 结构
- [`src/systems/HairStyles.js`](../src/systems/HairStyles.js) 为纯逻辑模块。`REGISTRY` 是造型注册表，每项为 `{ id, name, evaluate({ xs, ys }) }`；`xs / ys` 是 58 根主发丝从左到右的切口真实位置（`tipX / tipY`）。新增造型时加一项注册，再在 `SocialPost.js` 的 `STYLED` 里按 `id` 和星级补文案即可，评分主链路不用改。缺文案时退回该星级的通用文案，不会抛错；单测会遍历 `REGISTRY` 检查文案。
- `recognizeStyle(strands)` 返回达到 `STYLES.MIN_TOTAL`（70）的最高分造型 `{ id, name, total, maxTotal, parts }`，没有则为 `null`。发丝缺少 `arcEnd.x` 时同样返回 `null`。
- `scoreHaircut()` 先按原公式算出 `straightTotal`；造型分更高时 `total` 改取造型分并带上 `style`，否则 `style` 为 `null`。`length / straight / unevenness / memoryDiff` 等原字段始终是齐刘海的测量值。
- `diagnoseHaircut()` 遇到 `score.style` 直接返回 `{ kind: STYLE_KIND, style: id }`。`STYLE_KIND` 不列入 `KIND`，因为后者只收翻车类型与完美。
- [`src/systems/Measure.js`](../src/systems/Measure.js) 放诊断与造型共用的 `EPS / atLeast / atMost / median / rangeOf / countReversals`，两边容差和狗啃标准一致，也避免循环依赖。

#### 10.7.2 公主切算法
1. 相邻两根高度差 ≥ `EDGE_JUMP`（10px）的位置才可能是分界，据此枚举「左 / 中 / 右」三段划分，取得分最高者。
2. 硬门槛：每侧 ≥ 4 根；中间中位数在 `[230, 305]`；落差（较短一侧的中位数 − 中间中位数）≥ 20px；中间段切口的真实 X 跨度 ≥ `MIN_SPAN`（刀宽 55 + 余量 5 = 60px）；中间段升降反转少于 `DIAGNOSIS.choppyReversals`（2）次，幅度标准同为 `choppyAmplitude`（6px）。
   高度、落差与 `EDGE_JUMP` 的比较都带 `EPS = 1e-3` 容差，因为弧段切口由二分求得，恰好剪在 230 时会有约 1e-6 的误差。
3. 六个分项都用高斯衰减后相乘，再乘 88。参数见 `src/config.js` 的 `STYLES.HIME`：

| 分项 | 偏差量 | 不扣分范围 | 容差 |
|------|--------|-----------|------|
| 中间平齐 | 中间段 max − min | 2px | 10px |
| 两侧平齐 | 两侧 max − min 的较大者 | 2px | 16px |
| 长度对称 | 两侧中位数之差 | 2px | 14px |
| 宽度对称 | 两侧根数之差 | 1 根 | 12 根 |
| 宽度比例 | 中间根数占比偏离 50%~75% | 0 | 偏窄 0.3 / 偏宽 0.2 |
| 阶梯清晰 | 落差不足 32px 的部分 | 0 | 20px |

#### 10.7.3 边界
- **单剪一刀**：垂落段约 14 根（24%），宽度比例就不够；但在高弧段（`y ≈ 230`）发丝向头顶收拢，一刀可剪到 21 根（36%），只看根数会误判。因此另查真实 X 跨度，一刀永远达不到 60px。
- **狗啃**：`280 / 286.5` 交替的中段极差只有 6.5px，平齐分扣得不多，须靠反转次数拒绝。
- **落差**：20px 只是必要条件。其余全满时，20~22px 仍不足 70 分，约 23px 起才认定。
- **天线**：每侧漏剪 1~3 根达不到 4 根的下限，仍按天线诊断。
- **宽度按根数计**：在弧段上剪得越短，同样的刀宽会剪到更多根。例如 `y = 240` 时剪 75% 宽实际约占 83% 的根数，得分约 76；`y ≥ 260` 时剪 50%~75% 宽都是满分。能稳定认定的刀宽范围：`y = 280` 约 38%~84%，`y = 260` 约 36%~82%，`y = 250` 约 34%~80%，`y = 240` 约 30%~75%。

#### 10.7.4 界面与测试
- 徽章 `.badge` 绝对定位在 `.photo` 内，不参与排版；「详细数据」全部用 `textContent` 构建。
- 单测覆盖理想 / 修短两侧 / 偏窄、单剪、天线、过短过长、落差不足、狗啃、不对称、3★ 不被覆盖，帖子复用 2★ 档，以及高弧段单刀扫描、门槛容差、注册表文案与退化输入。
- 冒烟场景 `hime` 全程用按键驱动真实剪刀，不改发丝状态，在三种尺寸、减少动态效果与拍照失败时检查徽章、首帧按钮、详细数据和资源基线，并附高弧段单剪一刀的反例（同时断言确实只下了一刀且剪到了头发）。
- 资源基线要等窄屏取景渲染过之后再记：窄屏会首次露出置物架等部件，几何体计数随之增加，并非泄漏。

---

## 附录 A · 关键常量速查

```javascript
// 头发
R=116, EXTRA=62, CX=300, CY0=155, CYB=271, CYBT=333, N=58

// 物理
gravity=1100, thrust=2400, drag=2.0, autoAdvance=75
startX=560, startY=230, minY=90, maxY=470

// 剪刀图
SC_LEN=110, SC_THICK≈83, MAX_OPEN_PX=14

// 开合插值速率
openInterpRate = 20  // 1/s

// v6 切割
ARC_SAMPLES = 20         // 弧段采样段数（生成 21 个 {x,y,t} 点）
bladeY      = sc.y       // 刀刃 Y
bladeX0     = sc.x - SC_LEN/2   // 刀尖
bladeX1     = sc.x              // 螺丝（刀刃右端）

// v6 边缘填充发丝
EDGE_THETAS_DEG = [78, 82, 86, 90]   // 每侧 4 根，无 jitter，宽 6.5px

// v7 NPC 比划
HAND_BASE_X            = 165         // 手的水平位置（脸左侧）
HAND_SIZE              = 72
HAND_TRANSITION_TIME   = 0.4         // 位置间过渡（秒）
HAND_PAUSE_AFTER       = 0.5         // 比划结束 → 进 SETTING_GUIDE 的暂停
FAKE_STOP_RANGE        = [0.3, 0.8]
REAL_STOP_RANGE        = [1.0, 1.5]
HAIR_TARGET_Y_MIN/MAX  = 240 / 310   // 真目标 Y 抽样区间
NOD_AMPLITUDE          = 4           // 真目标点头幅度（px）
NOD_FREQUENCY          = 4           // Hz

// v7 虚线 + 按钮
GUIDE_HIT_VERT     = 12              // 拖动判定纵向半径
GUIDE_X_PADDING    = 20              // 拖动判定横向扩展
GUIDE_DEFAULT_Y    = H/2             // 进入 SETTING_GUIDE 时虚线初始 Y
HAIR_LEFT_X        = 184             // 虚线左端 ≈ CX - R
HAIR_RIGHT_X       = 416             // 虚线右端 ≈ CX + R
CONFIRM_BTN        = (W/2-60, 470, 120, 36)
SCISSOR_FADE_IN    = 0.5             // AIMING 进入时剪刀淡入时长
```

## 附录 B · 关于 Bezier-Arc 近似公式

`cpLen = (4/3) · R · tan(theta/4)` 的来源：
对单位圆上从 `(1,0)` 到 `(cos θ, sin θ)` 的弧，要找一组三次 Bezier 控制点 `(1, t)` 与 `(cos θ + t sin θ, sin θ - t cos θ)`，使曲线在端点处与圆相切且经过弧中点。解得 `t = (4/3) tan(θ/4)`。把单位圆缩放回半径 R 即得本式。
