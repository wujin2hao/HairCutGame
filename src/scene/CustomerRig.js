import * as THREE from 'three';
import { toWorldY } from '../config.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { INK, capsuleCurve, disposeTree, ellipsoid, flat, inkMesh, toon } from './toon.js';

const HEAD = { x: 300, y: 300, rx: 108, ry: 136, rz: 95 };
const NECK_PIVOT_Y = 440;
const SKIN = '#fff3dc';
const SKIN_SHADE = '#f6c3ab';

/** 头部椭球在局部 (x, y) 处的前表面深度 */
const surfaceZ = (x, y) =>
  HEAD.rz * Math.sqrt(Math.max(0.02, 1 - (x / HEAD.rx) ** 2 - (y / HEAD.ry) ** 2));
const onFace = (x, y, lift = 1.5) => new THREE.Vector3(x, y, surfaceZ(x, y) + lift);

/** 贴合脸部曲面的色块；contour 为关于自身质心的星形闭合轮廓 */
function facePatch(contour, color, lift, material = flat(color)) {
  const RINGS = 8, n = contour.length;
  const cx = contour.reduce((s, p) => s + p[0], 0) / n;
  const cy = contour.reduce((s, p) => s + p[1], 0) / n;
  const pos = [], index = [];
  for (let r = 0; r <= RINGS; r++) {
    for (const [x, y] of contour) {
      const k = r / RINGS, px = cx + (x - cx) * k, py = cy + (y - cy) * k;
      pos.push(px, py, surfaceZ(px, py) + lift);
    }
  }
  for (let r = 0; r < RINGS; r++) {
    for (let i = 0; i < n; i++) {
      const a = r * n + i, b = r * n + ((i + 1) % n);
      index.push(a, a + n, b, b, a + n, b + n);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  material.side = THREE.DoubleSide;
  return new THREE.Mesh(g, material);
}

const smoothContour = (points, n = 56) =>
  new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, 0)), true, 'centripetal')
    .getPoints(n).slice(0, n).map((p) => [p.x, p.y]);

const ellipseContour = (cx, cy, rx, ry, n = 40) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
  });

const stroke = (points, radius = 2.6, lift = 1.5) =>
  capsuleCurve(points.map(([x, y]) => onFace(x, y, lift)), radius, flat(INK), { segments: 24 });

const mirror = (points) => points.map(([x, y]) => [-x, y]);

function groupOf(...children) {
  const g = new THREE.Group();
  g.add(...children);
  return g;
}

function openMouth(outline, teeth, tongue) {
  const contour = smoothContour(outline);
  return groupOf(
    facePatch(contour, '#5a3338', 2),
    facePatch(smoothContour(tongue), '#c9283d', 3),
    facePatch(smoothContour(teeth), '#ffffff', 3.6),
    capsuleCurve(contour.map(([x, y]) => onFace(x, y, 3)), 2.4, flat(INK), { closed: true, segments: 72 }),
  );
}

const EXPRESSIONS = ['idle', 'happy', 'smile', 'sad', 'cry'];
export const EXPRESSION_BY_STARS = ['cry', 'sad', 'smile', 'happy'];

export class CustomerRig {
  constructor() {
    this.root = new THREE.Group();           // 整体滑入 / 滑出
    this.neck = new THREE.Group();           // 头 + 头发绕颈部转动
    this.neck.position.y = toWorldY(NECK_PIVOT_Y);
    this.head = new THREE.Group();
    this.head.position.y = toWorldY(HEAD.y) - toWorldY(NECK_PIVOT_Y);
    /** 刘海使用世界坐标建模，此容器抵消颈部枢轴的偏移 */
    this.hairAnchor = new THREE.Group();
    this.hairAnchor.position.y = -toWorldY(NECK_PIVOT_Y);
    this.neck.add(this.head, this.hairAnchor);
    this.body = new THREE.Group();
    this.root.add(this.body, this.neck);

    this.time = 0;
    this.blinkIn = 2;
    this.expression = 'idle';
    this.reactTime = 0;
    this.nodAmount = 0;
    this.swayAmount = 0;
    this.nodding = false;
    this.upright = false;    // 自拍时不歪头，避免抵消刘海本身的倾斜
    this.turnTarget = 0;     // 自拍时朝手机转头
    this.turn = 0;
    this.still = false;      // 切割相关阶段头部保持静止，保证与逻辑平面零偏差

    this.#buildHead();
    this.#buildBackHair();
    this.#buildBody();
    this.#buildLap();
    this.setExpression('idle');
  }

  #buildHead() {
    this.head.add(inkMesh(ellipsoid(HEAD.rx, HEAD.ry, HEAD.rz, 64), toon(SKIN), { ink: 4 }));

    for (const side of [-1, 1]) {
      const ear = inkMesh(ellipsoid(30, 33, 13), toon(SKIN), { ink: 4 });
      ear.position.set(side * 122, -30, 6);
      ear.rotation.y = side * 0.25;
      const inner = capsuleCurve(
        [[-14, 6], [-2, 4], [4, -2]].map(([x, y]) => new THREE.Vector3(side * (x + 4), y, 13)), 2.4, flat(SKIN_SHADE));
      ear.add(inner);
      this.head.add(ear);
    }

    this.blush = flat('#ffd0bf');
    for (const side of [-1, 1]) {
      this.head.add(facePatch(ellipseContour(side * 66, -52, 25, 25), null, 0.8, this.blush));
    }

    const nose = new THREE.Mesh(ellipsoid(5.5, 4.5, 4, 16), flat(INK));
    nose.position.copy(onFace(0, -38, 1));
    this.head.add(nose);

    // 睁眼（可眨）：idle / smile / sad 共用
    this.openEyes = new THREE.Group();
    for (const side of [-1, 1]) {
      const eye = new THREE.Group();
      eye.position.copy(onFace(side * 45, -20, -1));
      eye.rotation.y = side * 0.4;
      eye.add(new THREE.Mesh(ellipsoid(16.5, 25, 5, 28), flat(INK)));
      const shine = new THREE.Mesh(ellipsoid(4, 5.5, 2, 14), flat('#ffffff'));
      shine.position.set(-5, 10, 4.5);
      eye.add(shine);
      eye.add(capsuleCurve([new THREE.Vector3(side * 12, 16, 2), new THREE.Vector3(side * 21, 23, 0)], 2.4, flat(INK), { segments: 4 }));
      this.openEyes.add(eye);
    }
    this.head.add(this.openEyes);

    const pair = (points) => [stroke(points), stroke(mirror(points))];
    const lid = [[31, -6], [45, 8], [59, -6]];
    const smileMouth = [[-15, -62], [-9, -71], [0, -74], [9, -71], [15, -62]];
    const softBrow = [[33, 27], [45, 33], [58, 27]];
    const sadBrow = [[31, 32], [44, 23], [59, 22]];

    this.parts = {
      idle: groupOf(...pair(softBrow), stroke(smileMouth)),
      smile: groupOf(...pair([[32, 31], [45, 38], [58, 31]]),
        stroke([[-21, -60], [-12, -71], [0, -75], [12, -71], [21, -60]])),
      sad: groupOf(...pair(sadBrow),
        stroke([[-21, -76], [-12, -68], [0, -73], [12, -68], [21, -76]])),
      happy: groupOf(...pair([[32, 32], [45, 40], [58, 32]]),
        ...pair([[29, -26], [45, -14], [61, -26]]),
        facePatch(ellipseContour(45, 2, 13, 17), SKIN_SHADE, 0.7), facePatch(ellipseContour(-45, 2, 13, 17), SKIN_SHADE, 0.7),
        openMouth(
          [[-32, -53], [0, -58], [32, -53], [33, -82], [19, -108], [0, -114], [-19, -108], [-33, -82]],
          [[-27, -56], [0, -60], [27, -56], [22, -70], [0, -74], [-22, -70]],
          [[-24, -96], [0, -85], [24, -96], [15, -107], [0, -111], [-15, -107]])),
      cry: groupOf(...pair([[28, 14], [42, 20], [54, 28]]),
        ...pair([[29, -30], [44, -24], [62, -17]]), ...pair([[31, -31], [45, -35], [60, -31]]),
        facePatch(ellipseContour(44, -2, 14, 16), SKIN_SHADE, 0.7), facePatch(ellipseContour(-44, -2, 14, 16), SKIN_SHADE, 0.7),
        openMouth(
          [[-28, -54], [0, -58], [28, -54], [46, -76], [54, -106], [28, -119], [0, -123], [-28, -119], [-54, -106], [-46, -76]],
          [[-27, -57], [0, -63], [27, -57], [33, -70], [0, -78], [-33, -70]],
          [[-40, -109], [-22, -97], [0, -93], [22, -97], [40, -109], [24, -117], [0, -120], [-24, -117]])),
    };
    this.head.add(...Object.values(this.parts));

    // 眼泪：沿脸颊循环滑落
    this.tears = [];
    const tearMat = toon('#8fd0f2');
    for (let i = 0; i < 4; i++) {
      const tear = inkMesh(ellipsoid(5.5, 8, 4, 16), tearMat, { ink: 1.6, cast: false });
      tear.userData = { side: i % 2 ? 1 : -1, offset: i * 0.25 };
      this.tears.push(tear);
      this.head.add(tear);
    }
  }

  /** 后发包壳：前半浅、后半深的椭圆截面，沿高度放样 */
  #buildBackHair() {
    const SEG = 56, ROWS = 48;
    const top = 146, dome = 300, bottom = 596;
    const pos = [], index = [];
    for (let r = 0; r <= ROWS; r++) {
      const u = r / ROWS;
      const y = u < 0.5 ? top + (dome - top) * (1 - Math.cos(u * Math.PI)) : dome + (bottom - dome) * (u - 0.5) * 2;
      const half = y < dome
        ? 178 * Math.sqrt(Math.max(0, 1 - ((dome - y) / (dome - top)) ** 2))
        : 178 + 8 * Math.sin(((y - dome) / (bottom - dome)) * Math.PI) - 16 * ((y - dome) / (bottom - dome)) ** 2;
      const shrink = Math.min(1, half / 178);
      for (let i = 0; i < SEG; i++) {
        const a = (i / SEG) * Math.PI * 2, s = Math.sin(a);
        pos.push(Math.cos(a) * half, toWorldY(y) - toWorldY(HEAD.y), -22 + s * (s > 0 ? 16 : 105) * shrink);
      }
    }
    for (let r = 0; r < ROWS; r++) {
      for (let i = 0; i < SEG; i++) {
        const a = r * SEG + i, b = r * SEG + ((i + 1) % SEG);
        index.push(a, b, a + SEG, b, b + SEG, a + SEG);
      }
    }
    const last = ROWS * SEG;
    for (let i = 1; i < SEG - 1; i++) index.push(last, last + i, last + i + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
    g.setIndex(index);
    g.computeVertexNormals();
    this.backHair = new THREE.Mesh(g, toon('#ffffff', { vertexColors: true, side: THREE.DoubleSide }));
    this.backHair.castShadow = true;
    this.backHair.receiveShadow = true;
    this.head.add(this.backHair);

    // 贴头皮的一层：3/4 视角下补住刘海与后发之间的鬓角
    const cap = ellipsoid(HEAD.rx + 3, HEAD.ry + 3, HEAD.rz + 3, 72);
    const cp = cap.attributes.position;
    const covered = (i) => cp.getZ(i) < 34 && cp.getY(i) > 4;
    const src = cap.index.array, kept = [];
    for (let i = 0; i < src.length; i += 3) {
      if (covered(src[i]) && covered(src[i + 1]) && covered(src[i + 2])) kept.push(src[i], src[i + 1], src[i + 2]);
    }
    cap.setIndex(kept);
    cap.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(cp.count * 3), 3));
    this.scalp = new THREE.Mesh(cap, this.backHair.material);
    this.scalp.receiveShadow = true;
    this.head.add(this.scalp);
  }

  #buildBody() {
    const place = (mesh, y, sz) => {
      mesh.position.y = toWorldY(y);
      mesh.scale.z = sz;
      this.body.add(mesh);
      return mesh;
    };
    place(inkMesh(new THREE.CylinderGeometry(19, 19, 60, 28), toon(SKIN), { ink: 3.5 }), 446, 0.9);

    this.cloth = toon('#fbfaf2');
    // 自下而上，LatheGeometry 的面才朝外
    const profile = new THREE.SplineCurve([[164, -210], [154, -164], [136, -110], [112, -62], [84, -26], [58, -4], [50, 4], [0.01, 6]]
      .map(([x, y]) => new THREE.Vector2(x, y))).getPoints(40);
    place(inkMesh(new THREE.LatheGeometry(profile, 64), this.cloth, { ink: 4 }), 492, 0.56);
    place(inkMesh(new THREE.CylinderGeometry(54, 50, 30, 48), this.cloth, { ink: 4 }), 476, 0.6);
    this.band = toon('#7391b8');
    place(inkMesh(new THREE.CylinderGeometry(52.5, 52.5, 6, 48), this.band, { ink: 0 }), 488, 0.64);
  }

  /** 坐姿的下半身：正面游戏视角基本看不到，自拍的广角俯拍会露出来 */
  #buildLap() {
    const box = (w, h, d, r, x, y, z) => {
      const m = inkMesh(new RoundedBoxGeometry(w, h, d, 6, r), this.cloth, { ink: 4 });
      m.position.set(x, y, z);
      this.body.add(m);
    };
    box(330, 130, 340, 60, 0, -455, 85);    // 盖住大腿的围布
    box(318, 250, 74, 34, 0, -545, 232);    // 垂在膝前
    const skin = toon(SKIN), shoe = toon('#5b4650');
    for (const side of [-1, 1]) {
      this.body.add(capsuleCurve([[-640, 232], [-700, 236], [-765, 240]]
        .map(([y, z]) => new THREE.Vector3(side * 62, y, z)), 24, skin, { ink: 3.5, segments: 8 }));
      const foot = inkMesh(ellipsoid(36, 26, 56), shoe);
      foot.position.set(side * 62, -786, 262);
      this.body.add(foot);
    }
  }

  setCustomer({ hue, band, cloth, blush }) {
    this.band.color.set(band);
    this.cloth.color.set(cloth);
    this.blush.color.set(blush);
    const c = new THREE.Color();
    for (const mesh of [this.backHair, this.scalp]) {
      const { position, color } = mesh.geometry.attributes;
      for (let i = 0; i < position.count; i++) {
        const k = Math.min(1, Math.max(0, (154 - position.getY(i)) / 260));
        c.setHSL(hue / 360, 0.24 + 0.1 * k, 0.19 - 0.165 * k);
        color.setXYZ(i, c.r, c.g, c.b);
      }
      color.needsUpdate = true;
    }
  }

  setExpression(name) {
    if (!EXPRESSIONS.includes(name)) throw new Error(`未知表情: ${name}`);
    this.expression = name;
    this.reactTime = 0;
    for (const [key, part] of Object.entries(this.parts)) part.visible = key === name;
    this.openEyes.visible = name !== 'happy' && name !== 'cry';
    for (const t of this.tears) t.visible = name === 'cry' || name === 'sad';
  }

  update(dt) {
    this.time += dt;
    this.reactTime += dt;
    const { time, reactTime: rt } = this;

    // 眨眼
    this.blinkIn -= dt;
    if (this.blinkIn < -0.16) this.blinkIn = 1.8 + Math.random() * 2.6;
    const lid = this.blinkIn < 0 ? Math.abs(1 + this.blinkIn / 0.08) : 1;
    for (const eye of this.openEyes.children) eye.scale.y = Math.max(0.08, lid);

    // 呼吸只作用在身体；头部的点头 / 微动在切割阶段衰减到 0
    this.body.scale.set(1 + Math.sin(time * 1.9) * 0.006, 1, 1 + Math.sin(time * 1.9) * 0.015);
    const ease = Math.min(1, dt * 12);
    this.nodAmount += ((this.nodding ? 1 : 0) - this.nodAmount) * ease;
    this.swayAmount += ((this.still ? 0 : 1) - this.swayAmount) * ease;

    // 只向外弹：缩放低于 1 会让五官陷进脸部曲面
    const pop = 1 + 0.1 * Math.exp(-rt * 7) * Math.abs(Math.cos(rt * 11));
    this.parts[this.expression].scale.set(1, this.expression === 'idle' ? 1 : pop, 1);

    let y = Math.sin(time * 1.9) * 0.8 * this.swayAmount;
    let rx = Math.sin(time * Math.PI * 4) * 0.045 * this.nodAmount + 0.03 * this.nodAmount;
    let rz = 0;
    if (this.expression === 'happy') { y += Math.abs(Math.sin(rt * 7)) * 9 * Math.exp(-rt * 0.7); rz = Math.sin(rt * 5) * 0.035; }
    if (this.expression === 'smile') rz = Math.sin(rt * 2.4) * 0.02;
    if (this.expression === 'sad') { rx += 0.05 * Math.min(1, rt * 3); rz = Math.sin(rt * 1.6) * 0.015; }
    if (this.expression === 'cry') rz = Math.sin(rt * 24) * 0.012;
    if (this.still) { y *= this.swayAmount; rx *= this.swayAmount; rz *= this.swayAmount; }
    this.neck.position.y = toWorldY(NECK_PIVOT_Y) + y;
    this.turn += (this.turnTarget - this.turn) * Math.min(1, dt * 7);
    if (Math.abs(this.turnTarget - this.turn) < 1e-4) this.turn = this.turnTarget;
    this.neck.rotation.set(rx, this.turn, this.upright ? 0 : rz);

    for (const t of this.tears) {
      if (!t.visible) continue;
      const slow = this.expression === 'sad';
      if (slow && t.userData.offset > 0.3) { t.scale.setScalar(0.001); continue; }
      const k = (rt * (slow ? 0.45 : 1.3) + t.userData.offset) % 1;
      const x = t.userData.side * (52 + k * 14);
      t.position.copy(onFace(x, -38 - k * 58, 2));
      t.scale.setScalar(Math.sin(k * Math.PI) * 0.9 + 0.1);
    }
  }

  /** 立即转回正面（新一局开始时调用） */
  faceFront() { this.turn = this.turnTarget = 0; }

  /** 临时摆正头部并居中（入场滑入时也能拍到人）供拍照；返回复原函数 */
  neutralize() {
    const saved = this.neck.rotation.clone(), { x } = this.root.position;
    this.neck.rotation.set(0, 0, 0);
    this.root.position.x = 0;
    return () => {
      this.neck.rotation.copy(saved);
      this.root.position.x = x;
    };
  }

  dispose() { disposeTree(this.root); }
}
