import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const INK = '#1a1216';

let gradientMap = null;

/** 四阶柔和色带；全局共享，由 disposeToon() 释放 */
function getGradientMap() {
  if (!gradientMap) {
    gradientMap = new THREE.DataTexture(new Uint8Array([150, 205, 240, 255]), 4, 1, THREE.RedFormat);
    gradientMap.minFilter = gradientMap.magFilter = THREE.NearestFilter;
    gradientMap.needsUpdate = true;
  }
  return gradientMap;
}

export function disposeToon() {
  gradientMap?.dispose();
  gradientMap = null;
}

export const toon = (color, opts = {}) =>
  new THREE.MeshToonMaterial({ color, gradientMap: getGradientMap(), ...opts });

export const flat = (color, opts = {}) => new THREE.MeshBasicMaterial({ color, ...opts });

/** 反转外壳描边：焊接顶点得到平滑法线后外扩，背面渲染 */
export function outlineGeometry(geometry, thickness) {
  const src = geometry.clone();
  for (const name of Object.keys(src.attributes)) if (name !== 'position') src.deleteAttribute(name);
  const g = mergeVertices(src, 0.01);
  src.dispose();
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    p.setXYZ(i, p.getX(i) + n.getX(i) * thickness, p.getY(i) + n.getY(i) * thickness, p.getZ(i) + n.getZ(i) * thickness);
  }
  return g;
}

/** 带卡通描边的网格；ink = 0 表示不描边 */
export function inkMesh(geometry, material, { ink = 3.5, inkColor = INK, cast = true, receive = true } = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  if (ink > 0) {
    const line = new THREE.Mesh(outlineGeometry(geometry, ink), flat(inkColor, { side: THREE.BackSide }));
    line.name = 'outline';
    mesh.add(line);
  }
  return mesh;
}

export const ellipsoid = (rx, ry, rz, seg = 40) =>
  new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7)).scale(rx, ry, rz);

/** 沿点列的圆管，两端以球封口，返回 Group 供整体变换 */
export function capsuleCurve(points, radius, material, { closed = false, ink = 0, segments = 32 } = {}) {
  const group = new THREE.Group();
  const curve = new THREE.CatmullRomCurve3(points, closed);
  group.add(inkMesh(new THREE.TubeGeometry(curve, segments, radius, 10, closed), material, { ink, cast: ink > 0 }));
  if (!closed) {
    for (const p of [points[0], points[points.length - 1]]) {
      const cap = inkMesh(new THREE.SphereGeometry(radius, 12, 10), material, { ink, cast: false });
      cap.position.copy(p);
      group.add(cap);
    }
  }
  return group;
}

export function disposeTree(root) {
  root.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [o.material].flat()) {
      m?.map?.dispose();
      m?.dispose();
    }
    if (o.isInstancedMesh || o.isLight) o.dispose?.();
  });
  root.removeFromParent();
}
