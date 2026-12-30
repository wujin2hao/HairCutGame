import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { CUT_PLANE_Z, SELFIE, VIEW, fromWorldX, fromWorldY, toWorldX, toWorldY } from '../config.js';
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
    this.orbit = 0;         // 自拍环绕，叠加在 tilt 之上：0 = 不影响，1 = 她的右上方
    this.orbitTarget = 0;
    this.focus = this.pivot.clone();   // 当前注视点
    /** 当前取景：units 每像素世界单位；x / y 画面内容的像素偏移（右 / 下为正） */
    this.framing = null;
    this.obstacle = null;   // 遮挡画面的面板（客户区矩形）

    /** 后台拍照用的透视相机，只在 captureSelfie() 内使用 */
    this.selfieCamera = new THREE.PerspectiveCamera(SELFIE.FOV, 1, 10, 4000);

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
    add(new THREE.BoxGeometry(3600, 700, 10), '#eed9c4', 300, 850, -500);   // 腰板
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

    // 座面、扶手、底座、脚踏与地面：只有自拍的广角俯拍才看得到
    add(new RoundedBoxGeometry(450, 90, 420, 6, 30), '#ea8d85', 300, 835, 5, { ink: 3.5, receive: true });
    for (const side of [-1, 1]) {
      add(new RoundedBoxGeometry(52, 34, 330, 5, 15), '#f3aaa0', 300 + side * 232, 700, 0, { ink: 3.5 });
      add(new RoundedBoxGeometry(26, 120, 60, 4, 10), '#d9cfc6', 300 + side * 232, 770, -60, { ink: 3 });
    }
    add(new THREE.CylinderGeometry(42, 42, 190, 32), '#d9cfc6', 300, 965, 0, { ink: 3.5 });
    add(new THREE.CylinderGeometry(175, 190, 26, 48), '#cfc4ba', 300, 1072, 0, { ink: 3.5 });
    add(new RoundedBoxGeometry(250, 22, 130, 4, 10), '#d9cfc6', 300, 1068, 262, { ink: 3.5 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6000, 4000), toon('#f0dcc8'));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, toWorldY(1086), 1400);
    salon.add(floor);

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
      p.set(x, y, z).sub(this.focus);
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

  /** 0~1 的环绕进度（缓入缓出） */
  get #orbitEase() { return this.orbit * this.orbit * (3 - 2 * this.orbit); }

  /** 实际取景：在 framing 上叠加自拍环绕的缩放 */
  get #view() {
    const { units, x, y } = this.framing;
    return { units: units / THREE.MathUtils.lerp(1, SELFIE.ORBIT.ZOOM, this.#orbitEase), x, y };
  }

  /** 头部包围盒的屏幕矩形 */
  faceScreenRect() {
    const f = this.#faceExtent(), { units, x, y } = this.#view;
    const r = this.canvas.getBoundingClientRect();
    const cx = r.left + r.width / 2 + x, cy = r.top + r.height / 2 + y;
    return { left: cx + f.x0 / units, right: cx + f.x1 / units, top: cy - f.y1 / units, bottom: cy - f.y0 / units };
  }

  #placeCamera() {
    const e = this.tilt * this.tilt * (3 - 2 * this.tilt);
    const o = this.#orbitEase;
    const az = THREE.MathUtils.lerp(e * VIEW.TILT_AZIMUTH, SELFIE.ORBIT.AZIMUTH, o);
    const el = THREE.MathUtils.lerp(e * VIEW.TILT_ELEVATION, SELFIE.ORBIT.ELEVATION, o);
    // pivot 位于切割平面；环绕时改为注视头部中心，否则头会横向漂移
    this.focus.set(...SELFIE.ORBIT.FOCUS).lerp(this.pivot, 1 - o);
    this.camera.position.set(
      this.focus.x + Math.sin(az) * Math.cos(el) * CAMERA_DISTANCE,
      this.focus.y + Math.sin(el) * CAMERA_DISTANCE,
      this.focus.z + Math.cos(az) * Math.cos(el) * CAMERA_DISTANCE,
    );
    this.camera.lookAt(this.focus);
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const { units, x, y } = this.#view;
    Object.assign(this.camera, {
      left: (-w / 2 - x) * units, right: (w / 2 - x) * units,
      top: (h / 2 + y) * units, bottom: (-h / 2 + y) * units,
    });
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  setTilted(on) { this.tiltTarget = on ? 1 : 0; }
  setOrbit(on) { this.orbitTarget = on ? 1 : 0; }
  /** 传入遮挡面板的客户区矩形；null 恢复默认取景 */
  setObstacle(rect) { this.obstacle = rect; }

  update(dt) {
    const dir = Math.sign(this.tiltTarget - this.tilt);
    this.tilt = Math.min(1, Math.max(0, this.tilt + dir * dt * 1.8));
    const step = dt / SELFIE.ORBIT.TIME;
    this.orbit += Math.max(-step, Math.min(step, this.orbitTarget - this.orbit));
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

  #placeSelfieCamera({ offset: [dx, dy], roll }) {
    // 与 captureSelfie 的裁剪共用渲染缓冲尺寸：容器已变而缓冲未同步时也不会拉伸
    const { width: w, height: h } = this.canvas;
    const cam = this.selfieCamera, focus = new THREE.Vector3(...SELFIE.FOCUS);
    // FOV 按画面中央的正方形定义：任何窗口比例下，正方形内的构图都相同
    const half = Math.tan(THREE.MathUtils.degToRad(SELFIE.FOV / 2)) * (h / Math.min(w, h));
    cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(half));
    cam.aspect = w / h;
    cam.position.set(focus.x + dx, focus.y + dy, focus.z + SELFIE.DISTANCE);
    cam.lookAt(focus);
    cam.rotateZ(roll);
    cam.updateProjectionMatrix();
  }

  /**
   * 用后台相机拍下 1:1 正面照，返回 2D canvas（不镜像）。pose 取自 SELFIE.POSES；
   * hidden 为拍照时隐藏的物体，neutralize() 临时摆正姿态并返回复原函数。
   * WebGL 画布不保留绘制缓冲，渲染与拷贝必须在同一 tick 内完成。失败时抛错，但场景必定复原，且画布会重新画回主镜头。
   */
  captureSelfie(pose, { hidden = [], neutralize = () => () => {} } = {}) {
    const visible = hidden.map((o) => o.visible);
    const restore = neutralize();
    hidden.forEach((o) => { o.visible = false; });
    try {
      this.#placeSelfieCamera(pose);
      this.renderer.render(this.scene, this.selfieCamera);
      return this.#copyPhoto(pose.ghost);
    } finally {
      hidden.forEach((o, i) => { o.visible = visible[i]; });
      restore();
      this.render();
    }
  }

  #copyPhoto(ghost) {

    const { width, height } = this.canvas, side = Math.min(width, height);
    const photo = document.createElement('canvas');
    photo.width = photo.height = SELFIE.SIZE;
    const ctx = photo.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 画布');
    const draw = (shift) => ctx.drawImage(this.canvas, (width - side) / 2, (height - side) / 2, side, side, shift, shift / 2, SELFIE.SIZE, SELFIE.SIZE);
    draw(0);
    if (ghost) {
      ctx.globalAlpha = 0.3;
      draw(ghost);
    }
    return photo;
  }

  /** 预编译全部材质（含尚未显示的手机与星芒），避免首次出现时卡顿 */
  warmUp() { this.renderer.compile(this.scene, this.camera); }

  render() { this.renderer.render(this.scene, this.camera); }

  dispose() {
    this.resizeObserver.disconnect();
    disposeTree(this.scene);
    disposeToon();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
