import * as THREE from 'three';
import { CUT_PLANE_Z, GESTURE, toWorldX, toWorldY } from '../config.js';
import { INK, capsuleCurve, disposeTree, ellipsoid, flat, inkMesh, toon } from './toon.js';

const v = (x, y, z = 0) => new THREE.Vector3(x, y, z);

/**
 * 捏合比划手（参考 finger.png）：卷曲的拳 + 食指 + 拇指。
 * 局部原点 = 食指与拇指的捏合中心，因此指缝高度就是比划的 Y。
 */
export class GestureHand {
  constructor() {
    this.root = new THREE.Group();
    this.root.position.set(toWorldX(GESTURE.BASE_X), 0, CUT_PLANE_Z);
    this.root.visible = false;

    const skin = toon('#fff3dc'), pink = toon('#ffcdbd');
    const add = (o) => { this.root.add(o); return o; };

    add(capsuleCurve([v(-26, -22, -4), v(-20, -50, -4)], 11, skin, { ink: 3.5, segments: 8 }));
    const fist = add(inkMesh(ellipsoid(29, 29, 19), skin));
    fist.position.set(-34, -8, 0);

    // 食指：自拳顶向上弯过来，指尖略向下
    add(capsuleCurve([v(-24, 12, 3), v(-18, 27, 4), v(-4, 32, 5), v(9, 24, 5)], 10.5, skin, { ink: 3.5 }));
    // 拇指：自拳侧伸出
    add(capsuleCurve([v(-20, -18, 5), v(-6, -19, 6), v(8, -19, 6)], 9.5, skin, { ink: 3.5 }));
    for (const [x, y, r] of [[11, 23, 9], [9, -19, 8]]) {
      const tip = add(new THREE.Mesh(ellipsoid(r, r, 9, 20), pink));
      tip.position.set(x, y, 8);
    }

    // 拳面螺旋线
    const spiral = [];
    for (let i = 0; i <= 26; i++) {
      const a = 2.3 - (i / 26) * 8.2, r = 17 - (i / 26) * 12;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      spiral.push(v(x - 35, y - 9, 19 * Math.sqrt(1 - (x * x + y * y) / 841) + 0.5));
    }
    add(capsuleCurve(spiral, 2.2, flat(INK), { segments: 60 }));
  }

  sync(player) {
    this.root.visible = player.visible;
    this.root.position.y = toWorldY(player.handY);
  }

  hide() { this.root.visible = false; }
  dispose() { disposeTree(this.root); }
}
