import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { CUT_PLANE_Z, VIEW, fromWorldX, fromWorldY, toWorldX, toWorldY } from '../config.js';
import { disposeToon, disposeTree, ellipsoid, flat, inkMesh, toon } from './toon.js';

const BG = '#f6f1e8';
const SOFT_INK = '#c9b8a4';
const CAMERA_DISTANCE = 1200;
const SAFE_MARGIN = 14;

/** 结算时必须完整可见的头部范围（世界坐标，含双耳、下巴与反应动作余量） */
const FACE = { x: [-158, 158], y: [toWorldY(446), toWorldY(150)], z: [-20, 95] };

/** 渲染器、摄像机、灯光与理发店布景 */
export class StageScene {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BG);
    // 正交相机下用雾把远处布景推淡，代替景深
    this.scene.fog = new THREE.Fog(BG, CAMERA_DISTANCE + 300, CAMERA_DISTANCE + 760);

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000);
    this.pivot = new THREE.Vector3(toWorldX(VIEW.CENTER_X), toWorldY(VIEW.CENTER_Y), CUT_PLANE_Z);
    this.tilt = 0;          // 0 = 正面游戏视角，1 = 3/4 展示视角
    this.tiltTarget = 0;
    /** 当前取景：units 每像素世界单位；x / y 画面内容的像素偏移（右 / 下为正） */
    this.framing = null;
    this.obstacle = null;   // 遮挡画面的面板（客户区矩形）

    this.raycaster = new THREE.Raycaster();
    this.cutPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -CUT_PLANE_Z);

    this.#addLights();
    this.#addSalon();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  #addLights() {
    this.scene.add(new THREE.HemisphereLight('#fffaf2', '#f3dfd0', 1.75));
    const key = new THREE.DirectionalLight('#fff6e8', 1.35);
    key.position.set(-260, 460, 800);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -420, right: 420, top: 420, bottom: -420, near: 100, far: 1900 });
    key.shadow.bias = -0.0015;
    key.shadow.normalBias = 1.5;
    key.shadow.radius = 5;
    const fill = new THREE.DirectionalLight('#dfeaff', 0.35);
    fill.position.set(500, 60, 500);
    const rim = new THREE.DirectionalLight('#ffd9e6', 0.5);
    rim.position.set(200, 400, -600);
    this.scene.add(key, fill, rim);
  }

  #addSalon() {
    const salon = new THREE.Group();
    const add = (geo, color, x, y, z, { ink = 2.5, receive = false } = {}) => {
      const m = inkMesh(geo, toon(color), { ink, inkColor: SOFT_INK, cast: false, receive });
      m.position.set(toWorldX(x), toWorldY(y), z);
      salon.add(m);
      return m;
    };

    // 墙面：上浅下腰板
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(3600, 2400), flat(BG, { fog: false }));
    wall.position.z = -520;
    salon.add(wall);
    add(new THREE.BoxGeometry(3600, 700, 10), '#eed9c4', 300, 850, -500);
    add(new THREE.BoxGeometry(3600, 14, 26), '#e2c3a8', 300, 500, -490);

    // 镜框 + 镜面 + 高光
    add(new RoundedBoxGeometry(560, 500, 26, 5, 13), '#f0a79b', 300, 250, -440, { ink: 3 });
    add(new RoundedBoxGeometry(510, 450, 26, 5, 13), '#d5e8ee', 300, 250, -432, { ink: 2 });
    for (const [x, w] of [[130, 26], [175, 10]]) {
      const glare = new THREE.Mesh(new THREE.PlaneGeometry(w, 360), flat('#ffffff', { transparent: true, opacity: 0.5 }));
      glare.position.set(toWorldX(x), toWorldY(250), -410);
      glare.rotation.z = -0.35;
      salon.add(glare);
    }

    // 两侧搁板与瓶罐
    for (const [cx, items] of [
      [-120, [['#9ccbd8', 34, 92], ['#f3b7a6', 44, 62], ['#e9cf8a', 28, 108]]],
      [730, [['#b6d3a8', 40, 76], ['#c6b4dc', 28, 112], ['#f2c0c6', 46, 56]]],
    ]) {
      add(new RoundedBoxGeometry(230, 16, 80, 3, 6), '#dcb592', cx, 330, -400);
      items.forEach(([color, w, h], i) => {
        const x = cx - 68 + i * 66;
        add(new THREE.CylinderGeometry(w / 2, w / 2, h, 20), color, x, 322 - h / 2, -400);
        add(new THREE.CylinderGeometry(w / 4, w / 4, 14, 16), '#fff6ea', x, 322 - h - 7, -400);
      });
      // 壁灯
      add(ellipsoid(30, 30, 30, 24), '#fff0c4', cx, 110, -400);
    }

    // 理发椅靠背
    add(new RoundedBoxGeometry(450, 330, 50, 6, 24), '#ea8d85', 300, 640, -190, { ink: 3.5, receive: true });
    add(new RoundedBoxGeometry(390, 280, 20, 5, 10), '#f3aaa0', 300, 645, -162, { ink: 0, receive: true });

    this.scene.add(salon);
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.framing = this.#targetFraming();
    this.#placeCamera();
  }

  /** 头部包围盒在当前视角下的投影，单位为世界单位、相对画面中心（Y 向上） */
  #faceExtent() {
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    const out = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    const p = new THREE.Vector3();
    for (const x of FACE.x) for (const y of FACE.y) for (const z of FACE.z) {
      p.set(x, y, z).sub(this.pivot);
      const u = p.dot(right), v = p.dot(up);
      out.x0 = Math.min(out.x0, u); out.x1 = Math.max(out.x1, u);
      out.y0 = Math.min(out.y0, v); out.y1 = Math.max(out.y1, v);
    }
    return out;
  }

  /** 默认完整取景；有遮挡面板时，在其左侧或上方的空白里容纳整张脸 */
  #targetFraming() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const base = { units: Math.max(VIEW.WIDTH / w, VIEW.HEIGHT / h), x: 0, y: 0 };
    if (!this.obstacle) return base;

    const face = this.#faceExtent();
    const box = this.canvas.getBoundingClientRect();
    const fit = (width, height) => {
      const aw = Math.max(1, width - SAFE_MARGIN * 2), ah = Math.max(1, height - SAFE_MARGIN * 2);
      return { width, height, units: Math.max(base.units, (face.x1 - face.x0) / aw, (face.y1 - face.y0) / ah) };
    };
    const left = fit(this.obstacle.left - box.left, h);
    const above = fit(w, this.obstacle.top - box.top);
    const free = left.units <= above.units ? left : above;
    const { units } = free;

    // 水平居中于空白区；垂直方向仅在脸超出空白区时才移动
    const x = free.width / 2 - (w / 2 + (face.x0 + face.x1) / 2 / units);
    const top = h / 2 - face.y1 / units, bottom = h / 2 - face.y0 / units;
    let y = 0;
    if (bottom > free.height - SAFE_MARGIN) y = free.height - SAFE_MARGIN - bottom;
    if (top + y < SAFE_MARGIN) y = SAFE_MARGIN - top;
    return { units, x, y };
  }

  /** 头部包围盒的屏幕矩形 */
  faceScreenRect() {
    const f = this.#faceExtent(), { units, x, y } = this.framing;
    const r = this.canvas.getBoundingClientRect();
    const cx = r.left + r.width / 2 + x, cy = r.top + r.height / 2 + y;
    return { left: cx + f.x0 / units, right: cx + f.x1 / units, top: cy - f.y1 / units, bottom: cy - f.y0 / units };
  }

  #placeCamera() {
    const e = this.tilt * this.tilt * (3 - 2 * this.tilt);
    const az = e * VIEW.TILT_AZIMUTH, el = e * VIEW.TILT_ELEVATION;
    this.camera.position.set(
      this.pivot.x + Math.sin(az) * Math.cos(el) * CAMERA_DISTANCE,
      this.pivot.y + Math.sin(el) * CAMERA_DISTANCE,
      this.pivot.z + Math.cos(az) * Math.cos(el) * CAMERA_DISTANCE,
    );
    this.camera.lookAt(this.pivot);
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const { units, x, y } = this.framing;
    Object.assign(this.camera, {
      left: (-w / 2 - x) * units, right: (w / 2 - x) * units,
      top: (h / 2 + y) * units, bottom: (-h / 2 + y) * units,
    });
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  setTilted(on) { this.tiltTarget = on ? 1 : 0; }
  /** 传入遮挡面板的客户区矩形；null 恢复默认取景 */
  setObstacle(rect) { this.obstacle = rect; }

  update(dt) {
    const dir = Math.sign(this.tiltTarget - this.tilt);
    this.tilt = Math.min(1, Math.max(0, this.tilt + dir * dt * 1.8));
    if (!this.framing) return;
    const goal = this.#targetFraming();
    for (const k of ['units', 'x', 'y']) {
      const d = goal[k] - this.framing[k];
      this.framing[k] = Math.abs(d) < 1e-3 * goal.units ? goal[k] : this.framing[k] + d * Math.min(1, dt * 7);
    }
    this.#placeCamera();
  }

  /** 屏幕坐标 → 切割平面上的逻辑坐标；任意视角都成立 */
  pickCutPlane(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - r.left) / r.width) * 2 - 1,
      1 - ((clientY - r.top) / r.height) * 2,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.cutPlane, new THREE.Vector3());
    return hit && { x: fromWorldX(hit.x), y: fromWorldY(hit.y) };
  }

  /** 逻辑坐标（切割平面上）→ 屏幕坐标 */
  projectCutPlane(x, y) {
    const v = new THREE.Vector3(toWorldX(x), toWorldY(y), CUT_PLANE_Z).project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  render() { this.renderer.render(this.scene, this.camera); }

  dispose() {
    this.resizeObserver.disconnect();
    disposeTree(this.scene);
    disposeToon();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
