import * as THREE from 'three';
import { HAIR, toWorldX, toWorldY } from '../config.js';
import { createStrands, cutStrand, isCut, linkEdges, pointAtY, restoreStrand, strandPolyline, tipY, trimEdge } from '../systems/HairLogic.js';
import { toon } from './toon.js';

const RINGS = 24;             // 每根发丝的截面数（切割后不变，原地更新）
const SIDES = 6;
const ROWS = RINGS + 1;       // 末尾多一圈收拢到中心，封住平切口
const HALF_DEPTH = 2.6;
const WIDTH_PAD = 0.8;        // 补偿 jitter 造成的发丝间细缝
const LINING_BACK = 1.5;      // 内衬位于发丝之后的深度
const LINING_INSET = 3;       // 内衬比发梢短一点，回弹时不会露出
const SWAY_TIME = 0.7;
const PIECE_GRAVITY = 950;
const PIECE_FLOOR = 660;

const FULL = HAIR.CYBT - HAIR.CY0;
const tmpColor = new THREE.Color();

/** 按原始高度取色：根部紫 → 梢部炭黑，附一条卡通高光带 */
function hairColor(strand, y, baseHue) {
  const k = Math.min(1, Math.max(0, (y - HAIR.CY0) / (FULL * 0.72)));
  const hue = (((baseHue + strand.hueShift) % 360) + 360) % 360;
  const light = strand.ltop + 6 + (strand.lbot - 2 - strand.ltop - 6) * k;
  tmpColor.setHSL(hue / 360, (24 + 14 * k) / 100, Math.max(2.5, light) / 100);
  const bandY = 202 + strand.hueShift * 0.7 + 10 * Math.sin(strand.theta) ** 2;
  if (Math.abs(y - bandY) < 7) tmpColor.offsetHSL(0, 0.04, 0.15);
  return tmpColor;
}

function buildIndex(rows, count) {
  const index = [];
  for (let s = 0; s < count; s++) {
    const base = s * rows * SIDES;
    for (let r = 0; r < rows - 1; r++) {
      for (let k = 0; k < SIDES; k++) {
        const a = base + r * SIDES + k, b = base + r * SIDES + ((k + 1) % SIDES);
        index.push(a, a + SIDES, b, b, a + SIDES, b + SIDES);
      }
    }
  }
  return index;
}

/** 把折线写成椭圆截面管，pts 为世界坐标；写入 attrs 的 vertexOffset 处 */
function writeTube(attrs, vertexOffset, pts, strand, colorAt) {
  const { position, normal, color } = attrs;
  const sideFallback = [Math.cos(strand.theta), Math.sin(strand.theta)];
  const n = pts.length;
  let v = vertexOffset;
  for (let i = 0; i <= n; i++) {
    const cap = i === n;
    const p = pts[cap ? n - 1 : i];
    const a = pts[Math.max(0, Math.min(i, n - 1) - 1)], b = pts[Math.min(n - 1, i + 1)];
    let tx = b.x - a.x, ty = b.y - a.y, tz = b.z - a.z;
    const len = Math.hypot(tx, ty, tz) || 1;
    tx /= len; ty /= len; tz /= len;
    // 截面横轴：切线在 XY 平面投影的垂线（近乎纵深方向时退回 theta 决定的方向）
    const planar = Math.hypot(tx, ty);
    const sx = planar > 0.05 ? -ty / planar : sideFallback[0];
    const sy = planar > 0.05 ? tx / planar : sideFallback[1];
    // 第二轴 = 横轴 × 切线，朝向镜头
    const fx = -sy * tz, fy = sx * tz, fz = sy * tx - sx * ty;
    const c = colorAt(p);
    const half = cap ? 0 : strand.w / 2 + WIDTH_PAD, depth = cap ? 0 : HALF_DEPTH;
    for (let k = 0; k < SIDES; k++, v++) {
      const ang = (k / SIDES) * Math.PI * 2;
      const cs = Math.cos(ang), sn = Math.sin(ang);
      position.setXYZ(v, p.x + sx * cs * half + fx * sn * depth, p.y + sy * cs * half + fy * sn * depth, p.z + fz * sn * depth);
      if (cap) normal.setXYZ(v, tx, ty, tz);
      else normal.setXYZ(v, sx * cs + fx * sn, sy * cs + fy * sn, fz * sn);
      color.setXYZ(v, c.r, c.g, c.b);
    }
  }
}

function tubeGeometry(rows, count) {
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(rows * SIDES * count * 3), 3));
  }
  g.setIndex(buildIndex(rows, count));
  return g;
}

/** 相邻发丝之间的条带：每条 RINGS 行 × 2 列 */
function liningGeometry(count) {
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * RINGS * 6), 3));
  }
  const index = [];
  for (let s = 0; s < count; s++) {
    for (let r = 0; r < RINGS - 1; r++) {
      const a = (s * RINGS + r) * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  g.setIndex(index);
  return g;
}

const toWorld = (p) => ({ x: toWorldX(p.x), y: toWorldY(p.y), z: p.z });

/**
 * 全部留存发丝合并在一个固定拓扑的网格里：切割 / 回弹只原地改写顶点，
 * 不产生新的 GPU 资源。只有飞出的断发会新建几何体，落出画面即释放。
 */
export class HairSystem {
  constructor(pieceParent) {
    this.pieceParent = pieceParent;
    this.material = toon('#ffffff', { vertexColors: true, side: THREE.DoubleSide });
    this.baseHue = 265;
    this.strands = [];
    this.fallingPieces = [];

    const count = HAIR.N + HAIR.EDGE_THETAS_DEG.length * 2;
    this.geometry = tubeGeometry(ROWS, count);
    for (const a of Object.values(this.geometry.attributes)) a.setUsage(THREE.DynamicDrawUsage);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.lining = new THREE.Mesh(liningGeometry(count - 1), this.material);
    this.lining.frustumCulled = false;
    this.lining.receiveShadow = true;
    this.group = new THREE.Group();
    this.group.add(this.mesh, this.lining);
  }

  /** 新顾客：重新生成一头发丝 */
  regenerate(hue) {
    this.baseHue = hue;
    this.strands = createStrands();
    this.edgeNeighbors = linkEdges(this.strands);
    this.#resetAll();
  }

  /** 重试：同一头发丝恢复原长 */
  restore() {
    this.strands.forEach(restoreStrand);
    this.#resetAll();
  }

  #resetAll() {
    this.clearPieces();
    this.byX = [...this.strands].sort((a, b) => a.arcEnd.x - b.arcEnd.x);
    this.strands.forEach((s, i) => { s.swayTime = 0; this.#writeStrand(s, i); });
    this.#writeLining();
    this.#flush();
  }

  get cutCount() { return this.strands.filter((s) => !s.isEdge && isCut(s)).length; }

  /** 返回本次剪断的根数 */
  cut({ x0, x1, y }) {
    let hits = 0;
    const apply = (s, i, removed) => {
      if (!removed) return;
      hits++;
      s.swayTime = SWAY_TIME;
      s.swayDir = Math.random() < 0.5 ? -1 : 1;
      this.#writeStrand(s, i);
      this.#spawnPiece(s, removed);
    };
    this.strands.forEach((s, i) => apply(s, i, cutStrand(s, x0, x1, y)));
    this.strands.forEach((s, i) => { if (s.isEdge) apply(s, i, trimEdge(s, this.edgeNeighbors.get(s))); });
    if (hits) {
      this.#writeLining();
      this.#flush();
    }
    return hits;
  }

  /**
   * 内衬：填满相邻发丝间的缝隙（主要在 3/4 视角可见）。
   * 每条只到两侧较短发丝的发梢，因此随切口同步收缩，不会露出未剪的底块。
   */
  #writeLining() {
    const { position, normal, color } = this.lining.geometry.attributes;
    let v = 0;
    for (let i = 0; i < this.byX.length - 1; i++) {
      const pair = [this.byX[i], this.byX[i + 1]];
      const bottom = Math.max(HAIR.CY0, Math.min(...pair.map(tipY)) - LINING_INSET);
      for (let r = 0; r < RINGS; r++) {
        // 平方分布：靠近发根处弧线近乎水平，需要更密的高度采样
        const y = HAIR.CY0 + (bottom - HAIR.CY0) * (r / (RINGS - 1)) ** 2;
        for (const s of pair) {
          const p = pointAtY(s, y);
          position.setXYZ(v, toWorldX(p.x), toWorldY(p.y), p.z - LINING_BACK);
          normal.setXYZ(v, 0, 0.25, 0.968);
          const c = hairColor(s, y, this.baseHue);
          color.setXYZ(v++, c.r * 0.8, c.g * 0.8, c.b * 0.8);
        }
      }
    }
    for (const a of [position, normal, color]) a.needsUpdate = true;
  }

  #writeStrand(s, i) {
    const pts = strandPolyline(s, RINGS);
    if (s.swayTime > 0) {
      // 发梢回弹：衰减正弦，越靠近发梢幅度越大；纯视觉，不影响切割数据
      const t = SWAY_TIME - s.swayTime;
      const fade = (s.swayTime / SWAY_TIME) ** 2;
      const amp = Math.sin(t * 26) * fade * 4.5 * s.swayDir;
      const lift = Math.sin(t * 20) * fade * 3;
      pts.forEach((p, k) => {
        const w = (k / (RINGS - 1)) ** 2;
        p.x += amp * w;
        p.y -= lift * w;
      });
    }
    writeTube(this.geometry.attributes, i * ROWS * SIDES, pts.map(toWorld), s,
      (p) => hairColor(s, 260 - p.y, this.baseHue));
  }

  #flush() {
    for (const a of Object.values(this.geometry.attributes)) a.needsUpdate = true;
  }

  #spawnPiece(strand, removed) {
    const pts = removed.map(toWorld);
    const mid = pts.reduce((m, p) => ({ x: m.x + p.x / pts.length, y: m.y + p.y / pts.length, z: m.z + p.z / pts.length }), { x: 0, y: 0, z: 0 });
    const length = Math.hypot(pts[0].x - pts.at(-1).x, pts[0].y - pts.at(-1).y);
    if (length < 1) return;

    const geometry = tubeGeometry(pts.length + 1, 1);
    const local = pts.map((p) => ({ x: p.x - mid.x, y: p.y - mid.y, z: p.z - mid.z }));
    writeTube(geometry.attributes, 0, local, strand, (p) => hairColor(strand, 260 - (p.y + mid.y), this.baseHue));
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.position.set(mid.x, mid.y, mid.z);
    mesh.castShadow = true;
    this.pieceParent.add(mesh);

    const r = (n) => (Math.random() - 0.5) * n;
    this.fallingPieces.push({
      mesh,
      vel: new THREE.Vector3(r(110), 30 + Math.random() * 70, 30 + Math.random() * 90),
      spin: new THREE.Vector3(r(7), r(5), r(9)),
      phase: Math.random() * 6.28,
      age: 0,
    });
  }

  update(dt) {
    let dirty = false;
    this.strands.forEach((s, i) => {
      if (s.swayTime <= 0) return;
      s.swayTime = Math.max(0, s.swayTime - dt);
      this.#writeStrand(s, i);
      dirty = true;
    });
    if (dirty) this.#flush();

    const floor = toWorldY(PIECE_FLOOR);
    this.fallingPieces = this.fallingPieces.filter((p) => {
      p.age += dt;
      p.vel.y -= PIECE_GRAVITY * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.position.x += Math.sin(p.age * 9 + p.phase) * 26 * dt;
      p.mesh.rotation.x += p.spin.x * dt;
      p.mesh.rotation.y += p.spin.y * dt;
      p.mesh.rotation.z += p.spin.z * dt;
      if (p.mesh.position.y > floor) return true;
      this.#disposePiece(p);
      return false;
    });
  }

  /** 立即结束发梢回弹（拍照前调用） */
  settle() {
    let dirty = false;
    this.strands.forEach((s, i) => {
      if (s.swayTime <= 0) return;
      s.swayTime = 0;
      this.#writeStrand(s, i);
      dirty = true;
    });
    if (dirty) this.#flush();
  }

  #disposePiece(p) {
    p.mesh.removeFromParent();
    p.mesh.geometry.dispose();
  }

  clearPieces() {
    this.fallingPieces.forEach((p) => this.#disposePiece(p));
    this.fallingPieces = [];
  }

  dispose() {
    this.clearPieces();
    this.geometry.dispose();
    this.lining.geometry.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}
