import * as THREE from 'three';
import { CUT_PLANE_Z, SCISSOR, toWorldX, toWorldY } from '../config.js';
import { disposeTree, flat, inkMesh, toon } from './toon.js';

const HALF = SCISSOR.LEN / 2;

/** 单片刀刃：刃口在 y = 0（闭合时即 bladeY），刀背向 +y 鼓起 */
function bladeGeometry() {
  const s = new THREE.Shape();
  s.moveTo(4, 0);
  s.lineTo(-HALF, 0);
  s.bezierCurveTo(-HALF + 6, 9, -34, 17, -20, 16);
  s.bezierCurveTo(-10, 15, -2, 11, 4, 7);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 3, bevelEnabled: false, curveSegments: 14 });
  const p = g.attributes.position;
  const colors = new Float32Array(p.count * 3);
  const tip = new THREE.Color('#3f9fe0'), root = new THREE.Color('#a9c9dc'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    c.lerpColors(root, tip, Math.min(1, Math.max(0, -p.getX(i) / HALF)));
    c.toArray(colors, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

/** 泪滴形握把环，位于刀背对侧 */
function handleGeometry() {
  const pts = [[2, 2], [20, -7], [40, -9], [53, -19], [51, -33], [38, -38], [24, -30], [12, -13]]
    .map(([x, y]) => new THREE.Vector3(x, y, 1.5));
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true, 'centripetal'), 64, 5, 12, true);
}

export class ScissorRig {
  constructor() {
    this.root = new THREE.Group();
    this.root.position.z = CUT_PLANE_Z;
    this.root.visible = false;

    const blade = toon('#ffffff', { vertexColors: true });
    const grip = toon('#ff4a63');
    this.halves = [1, -1].map((dir, i) => {
      const half = new THREE.Group();
      const flip = new THREE.Group();
      flip.add(inkMesh(bladeGeometry(), blade, { ink: 2.4 }), inkMesh(handleGeometry(), grip, { ink: 2.4 }));
      // 下刃 = 上刃绕 X 轴翻转 180°，保持面朝向正确
      if (dir < 0) flip.rotation.x = Math.PI;
      half.position.z = 5.5 + i * 3.5 + (dir < 0 ? 3 : 0);   // 紧贴发丝前沿
      half.add(flip);
      half.userData.dir = dir;
      this.root.add(half);
      return half;
    });

    const screw = inkMesh(new THREE.CylinderGeometry(8.5, 8.5, 5, 28).rotateX(Math.PI / 2), toon('#f2c230'), { ink: 2 });
    screw.position.z = 14;
    const slot = new THREE.Mesh(new THREE.BoxGeometry(11, 2.4, 1), flat('#8a5a14'));
    slot.position.z = 3;
    slot.rotation.z = 0.6;
    screw.add(slot);
    this.root.add(screw);

    this.materials = [];
    this.root.traverse((o) => { if (o.material) this.materials.push(o.material); });

    this.#buildFlash();
    this.setAlpha(0);
  }

  /** 闭合反馈：刀光 + 星花，独立于剪刀，钉在下刀瞬间的切割平面位置 */
  #buildFlash() {
    this.flashTime = 1;
    this.flashRoot = new THREE.Group();
    this.flashRoot.position.z = CUT_PLANE_Z;
    const glow = () => flat('#ffffff', { transparent: true, depthWrite: false, depthTest: false });
    this.streak = new THREE.Mesh(new THREE.PlaneGeometry(HALF + 14, 3.5), glow());
    this.streak.position.x = -HALF / 2;
    const star = new THREE.Shape();
    for (let i = 0; i < 8; i++) {
      const r = i % 2 ? 3 : 15, a = (i / 8) * Math.PI * 2;
      star[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
    }
    this.star = new THREE.Mesh(new THREE.ShapeGeometry(star), flat('#fff0a8', { transparent: true, depthWrite: false, depthTest: false }));
    this.star.position.x = -HALF;
    this.streak.renderOrder = this.star.renderOrder = 20;
    this.flashRoot.add(this.streak, this.star);

    // 非正面视角下，在切割平面上画出真实命中区间
    this.aimLine = new THREE.Mesh(new THREE.PlaneGeometry(HALF, 1.6),
      flat('#16a34a', { transparent: true, depthTest: false, depthWrite: false }));
    this.aimLine.position.x = -HALF / 2;
    this.aimLine.renderOrder = 15;
    this.root.add(this.aimLine);
  }

  flash(sc) {
    this.flashTime = 0;
    this.flashRoot.position.x = toWorldX(sc.x);
    this.flashRoot.position.y = toWorldY(sc.y);
  }

  setAlpha(alpha) {
    if (alpha === this.alpha) return;
    this.alpha = alpha;
    this.root.visible = alpha > 0.01;
    for (const m of this.materials) {
      const transparent = alpha < 1;
      if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
      m.opacity = alpha;
    }
  }

  sync(sc, alpha, dt, tilted) {
    this.setAlpha(alpha);
    this.aimLine.visible = tilted;
    this.root.position.x = toWorldX(sc.x);
    this.root.position.y = toWorldY(sc.y);
    // 刀尖朝左：上刃顺时针（负角）张开，下刃相反
    for (const h of this.halves) h.rotation.z = -h.userData.dir * sc.openAmt * SCISSOR.MAX_OPEN_ANGLE;

    this.flashTime += dt;
    const k = Math.max(0, 1 - this.flashTime / 0.18);
    this.streak.visible = this.star.visible = k > 0;
    this.streak.material.opacity = k * 0.9;
    this.streak.scale.y = 0.4 + k;
    this.star.material.opacity = k;
    this.star.scale.setScalar(1.5 - k * 0.7);
    this.star.rotation.z = this.flashTime * 6;
  }

  dispose() {
    disposeTree(this.root);
    disposeTree(this.flashRoot);
  }
}
