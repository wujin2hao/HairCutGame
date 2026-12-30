import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { SELFIE } from '../config.js';
import { INK, capsuleCurve, disposeTree, ellipsoid, flat, inkMesh, toon } from './toon.js';

const v = (x, y, z) => new THREE.Vector3(x, y, z);
const W = 66, H = 128, D = 11;

/**
 * 自拍道具：手机 + 握机的手 + 短袖手臂。
 * 手机局部 +Z 为背面（朝观众），-Z 为屏幕（朝女生）。举起程度由独立的过渡值驱动，可随时反向。
 */
export class SelfieRig {
  constructor() {
    this.root = new THREE.Group();
    this.root.visible = false;
    this.amount = 0;
    this.target = 0;
    this.shift = 0;         // 举起位置的横向偏移，平滑趋向 shiftTarget
    this.shiftTarget = 0;
    this.shaking = false;
    this.time = 0;
    this.flashLeft = 0;     // 闪光剩余时间
    this.flashLit = false;

    const { POSITION, YAW, ROLL } = SELFIE.PHONE;
    this.phone = new THREE.Group();
    this.phone.position.set(...POSITION);
    this.phone.rotation.set(0, YAW, ROLL);
    this.shell = toon('#7391b8');
    this.cloth = toon('#fbfaf2');
    this.#buildPhone();
    this.#buildHand();
    this.#buildArm();
    this.#buildFlash();
    this.root.add(this.phone);
    // 主光来自左前上方，投影会正好落在脸和刘海上
    this.root.traverse((o) => { o.castShadow = false; o.receiveShadow = false; });
  }

  #buildPhone() {
    const add = (mesh, x, y, z) => { mesh.position.set(x, y, z); this.phone.add(mesh); return mesh; };
    add(inkMesh(new RoundedBoxGeometry(W, H, D, 5, 5), this.shell, { ink: 3.5 }), 0, 0, 0);
    // 屏幕
    add(new THREE.Mesh(new RoundedBoxGeometry(W - 9, H - 11, 1, 3, 0.5), flat('#dff4ff')), 0, 0, -D / 2 - 0.5);
    // 背面摄像头模组
    add(inkMesh(new RoundedBoxGeometry(28, 42, 4, 4, 2), toon('#fff6ea'), { ink: 2 }), -14, 37, D / 2 + 2);
    for (const y of [47, 28]) {
      const lens = add(new THREE.Mesh(new THREE.CylinderGeometry(7.5, 7.5, 4, 24), flat(INK)), -14, y, D / 2 + 5);
      lens.rotation.x = Math.PI / 2;
      add(new THREE.Mesh(ellipsoid(2, 2, 1, 12), flat('#ffffff')), -16, y + 2.5, D / 2 + 7.5);
    }
  }

  /**
   * 点光源须直接加入场景并始终可见（平时强度 0）：灯的数量一变，全部材质都要重新编译，会卡在快门那一刻。
   * decay = 0：场景以像素为单位，按物理衰减会暗到看不见。
   */
  #buildFlash() {
    const { FLASH, PHONE } = SELFIE, [x, y, z] = PHONE.POSITION;
    this.light = new THREE.PointLight('#fffdf2', 0, FLASH.RANGE, 0);
    this.light.position.set(x + 30, y + 40, z - 20);

    const star = (outer, inner, color, order) => {
      const shape = new THREE.Shape();
      for (let i = 0; i < 16; i++) {
        const r = i % 2 ? inner : outer * (i % 4 ? 0.62 : 1), a = (i / 16) * Math.PI * 2 + Math.PI / 2;
        shape[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
      }
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), flat(color, { depthTest: false, depthWrite: false, transparent: true, fog: false }));
      mesh.renderOrder = order;
      return mesh;
    };
    this.star = new THREE.Group();
    this.star.add(star(112, 37, INK, 40), star(100, 31, '#ffd95a', 41), star(66, 21, '#ffffff', 42));
    this.star.position.set(x + 8, y + H / 2 + 4, z);
    this.star.visible = false;
    this.root.add(this.star);
  }

  #buildHand() {
    const skin = toon('#fff3dc');
    const palm = inkMesh(ellipsoid(17, 30, 15), skin);
    palm.position.set(-W / 2 - 3, -36, -1);
    this.phone.add(palm);
    // 四指从外侧绕到手机背面
    for (const [i, reach] of [6, 12, 11, 3].entries()) {
      const y = -13 - i * 15;
      this.phone.add(capsuleCurve([v(-W / 2 - 8, y, 2), v(-W / 2 + 4, y + 1, 14), v(reach, y + 2, 12)], 7, skin, { ink: 3, segments: 12 }));
    }
    // 拇指压在屏幕一侧
    this.phone.add(capsuleCurve([v(-W / 2 - 6, -30, -6), v(-W / 2 + 2, -14, -14), v(-10, -4, -13)], 7.5, skin, { ink: 3, segments: 12 }));
  }

  #buildArm() {
    this.phone.updateMatrix();
    const wrist = v(-W / 2 - 4, -58, -2).applyMatrix4(this.phone.matrix);
    const elbow = v(-172, -300, 170), shoulder = v(-10, -290, 0);   // 藏在身体里，手机外移时也不露断口
    const mid = elbow.clone().lerp(wrist, 0.5).add(v(-8, 0, 0));
    this.root.add(capsuleCurve([elbow, mid, wrist], 13, toon('#fff3dc'), { ink: 3.5 }));
    const cuff = elbow.clone().lerp(wrist, 0.22);
    this.root.add(capsuleCurve([shoulder, v(-150, -318, 100), elbow, cuff], 25, this.cloth, { ink: 4 }));
  }

  setCustomer({ band, cloth }) {
    this.shell.color.set(band);
    this.cloth.color.set(cloth);
  }

  raise(shift = 0) {
    this.target = 1;
    this.shiftTarget = shift;
    if (this.amount === 0) this.shift = shift;   // 还没露面，直接就位
  }

  /** lit = false 时只出星芒，不打强光 */
  flash(lit = true) { this.flashLeft = SELFIE.FLASH.TIME; this.flashLit = lit; }

  stopFlash() {
    this.flashLeft = this.light.intensity = 0;
    this.star.visible = false;
  }

  /** 拍照时临时关灯；返回复原函数。星芒随 root 一起隐藏 */
  dim() {
    const { intensity } = this.light;
    this.light.intensity = 0;
    return () => { this.light.intensity = intensity; };
  }

  lower() { this.target = 0; }
  hide() {
    this.target = this.amount = this.shift = this.shiftTarget = 0;
    this.shaking = false;
    this.stopFlash();
    this.root.visible = false;
  }

  /** facing 为主镜头朝向，星芒始终正对观众 */
  update(dt, facing) {
    this.time += dt;
    const step = dt / SELFIE.RAISE_TIME;
    this.amount += Math.max(-step, Math.min(step, this.target - this.amount));
    const slide = step * Math.abs(SELFIE.STILL_SHIFT);
    this.shift += Math.max(-slide, Math.min(slide, this.shiftTarget - this.shift));
    if (this.amount === 0 && this.target === 0) this.shaking = false;
    this.root.visible = this.amount > 0;
    const e = 1 - (1 - this.amount) ** 3;
    const shake = this.shaking ? SELFIE.SHAKE * e : 0;
    this.root.position.set(
      this.shift - 30 * (1 - e) + Math.sin(this.time * 47) * shake,
      -SELFIE.PHONE.DROP * (1 - e) + Math.sin(this.time * 61) * shake * 0.6, 0);

    const { TIME, STAR_TIME, LIGHT } = SELFIE.FLASH;
    this.light.intensity = this.flashLit ? LIGHT * (this.flashLeft / TIME) ** 2 : 0;
    const age = (TIME - this.flashLeft) / STAR_TIME;   // 0 → 1
    this.star.visible = this.flashLeft > 0 && age < 1;
    if (this.star.visible) {
      this.star.quaternion.copy(facing);
      this.star.rotateZ(age * 0.35);
      this.star.scale.setScalar(Math.sin(Math.min(1, 0.35 + age * 0.65) * Math.PI) ** 0.6 * 1.05 + 0.02);
    }
    this.flashLeft = Math.max(0, this.flashLeft - dt);
  }

  dispose() {
    disposeTree(this.root);
    disposeTree(this.light);
  }
}
