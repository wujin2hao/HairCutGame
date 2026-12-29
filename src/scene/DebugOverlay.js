import * as THREE from 'three';
import { CUT_PLANE_Z, HAIR, SCISSOR, toWorldX, toWorldY } from '../config.js';
import { bladeRange } from '../systems/HairLogic.js';
import { disposeTree } from './toon.js';

const line = (color) => new THREE.Line(
  new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)),
  new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));

const points = (count, color, size) => new THREE.Points(
  new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3)),
  new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false, transparent: true }));

/** 调试可视化：目标线、刀刃区间、弧段采样点、切点。缓冲区预分配 */
export class DebugOverlay {
  constructor() {
    this.root = new THREE.Group();
    this.root.visible = false;
    const total = HAIR.N + HAIR.EDGE_THETAS_DEG.length * 2;
    this.target = line('#e08a00');
    this.blade = line('#16a34a');
    this.samples = points(total * (HAIR.ARC_SAMPLES + 1), '#3a80ff', 3);
    this.cuts = points(total, '#e02020', 6);
    this.root.add(this.target, this.blade, this.samples, this.cuts);
    for (const o of this.root.children) { o.frustumCulled = false; o.renderOrder = 30; }
  }

  #setLine(l, x0, x1, y) {
    const p = l.geometry.attributes.position;
    p.setXYZ(0, toWorldX(x0), toWorldY(y), CUT_PLANE_Z);
    p.setXYZ(1, toWorldX(x1), toWorldY(y), CUT_PLANE_Z);
    p.needsUpdate = true;
  }

  sync({ targetY, sc, showBlade, strands }) {
    if (!this.root.visible) return;
    this.#setLine(this.target, 60, 540, targetY);
    this.blade.visible = showBlade;
    const b = bladeRange(sc, SCISSOR.LEN);
    this.#setLine(this.blade, b.x0, b.x1, b.y);

    const sp = this.samples.geometry.attributes.position;
    const cp = this.cuts.geometry.attributes.position;
    let i = 0, c = 0;
    for (const s of strands) {
      for (const q of s.samples) sp.setXYZ(i++, toWorldX(q.x), toWorldY(q.y), q.z);
      if (s.cutInArc) cp.setXYZ(c++, toWorldX(s.cutEnd.x), toWorldY(s.cutEnd.y), s.cutEnd.z);
      else if (s.endY < s.fullEnd.y) cp.setXYZ(c++, toWorldX(s.arcEnd.x), toWorldY(s.endY), s.arcEnd.z);
    }
    this.cuts.geometry.setDrawRange(0, c);
    sp.needsUpdate = cp.needsUpdate = true;
  }

  dispose() { disposeTree(this.root); }
}
