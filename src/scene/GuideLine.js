import * as THREE from 'three';
import { CUT_PLANE_Z, GUIDE, HAIR, toWorldX, toWorldY } from '../config.js';
import { disposeTree, flat } from './toon.js';

const DASH = 8, GAP = 6;

/** 红色虚线 + 右端把手。关闭深度测试，始终可见 */
export class GuideLine {
  constructor() {
    this.y = GUIDE.DEFAULT_Y;
    this.root = new THREE.Group();
    this.root.position.z = CUT_PLANE_Z;
    this.material = flat('#e03b3b', { transparent: true, depthTest: false, depthWrite: false });

    const x0 = HAIR.LEFT_X - 10, x1 = HAIR.RIGHT_X + 10;
    const count = Math.ceil((x1 - x0) / (DASH + GAP));
    this.dashes = new THREE.InstancedMesh(new THREE.BoxGeometry(DASH, 2.6, 2.6), this.material, count);
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      this.dashes.setMatrixAt(i, m.makeTranslation(toWorldX(x0 + i * (DASH + GAP) + DASH / 2), 0, 0));
    }
    this.dashes.frustumCulled = false;

    this.handle = new THREE.Group();
    this.handle.position.x = toWorldX(GUIDE.HANDLE_X);
    const ring = new THREE.Mesh(new THREE.SphereGeometry(10, 24, 16), flat('#ffffff', { transparent: true, depthTest: false }));
    const knob = new THREE.Mesh(new THREE.SphereGeometry(7.5, 24, 16), this.material);
    this.dashes.renderOrder = 10;
    ring.renderOrder = 11;
    knob.renderOrder = 12;
    this.handle.add(ring, knob);
    this.root.add(this.dashes, this.handle);
    this.setMode('hidden');
  }

  /** hidden | editing | locked */
  setMode(mode) {
    this.root.visible = mode !== 'hidden';
    this.handle.visible = mode === 'editing';
    this.material.opacity = mode === 'locked' ? GUIDE.LOCKED_ALPHA : 1;
  }

  setY(y) {
    this.y = Math.min(GUIDE.MAX_Y, Math.max(GUIDE.MIN_Y, y));
    this.root.position.y = toWorldY(this.y);
  }

  setActive(active) { this.handle.scale.setScalar(active ? 1.3 : 1); }

  hitTest({ x, y }) {
    return Math.abs(y - this.y) <= GUIDE.HIT_VERT
      && x >= HAIR.LEFT_X - GUIDE.X_PADDING && x <= HAIR.RIGHT_X + GUIDE.X_PADDING;
  }

  dispose() { disposeTree(this.root); }
}
