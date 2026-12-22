// 3D preview: relief surface, simulated cut and toolpath lines (Z up, mm).
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

const MAX_SIDE = 700;        // preview mesh resolution (long side, vertices)
const MAX_LINE_VERTS = 2e6;

export class Viewer {
  constructor(container) {
    this.el = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.5, 5000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.scene.add(new THREE.HemisphereLight(0xfff6ea, 0x5a4a3a, 0.9));
    this.sun = new THREE.DirectionalLight(0xffffff, 2.1);
    this.scene.add(this.sun, this.sun.target);
    this.material = new THREE.MeshStandardMaterial({ color: 0xd2ad7f, roughness: 0.82, metalness: 0 });
    this.mesh = null;
    this.lines = null;
    this.size = [100, 100];
    this.lightAngle = 135;
    this.exaggerate = 1;
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }

  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setBackground(dark) {
    this.scene.background = new THREE.Color(dark ? 0x17191d : 0xeceae6);
  }

  setLight(angleDeg) {
    this.lightAngle = angleDeg;
    const [W, H] = this.size, r = Math.max(W, H);
    const a = (angleDeg * Math.PI) / 180;
    this.sun.position.set(W / 2 + Math.cos(a) * r, H / 2 + Math.sin(a) * r, r * 0.9);
    this.sun.target.position.set(W / 2, H / 2, 0);
  }

  setColor(hex) { this.material.color.set(hex); }

  // grid: Float32 heights in mm (row 0 = top/max Y), spacing res. zOffset is added.
  // split: { index: Uint8 per sample, colors: [hex, ...] } colours the surface per sample
  showSurface(grid, nx, ny, res, zOffset = 0, frame = false, split = null) {
    const step = Math.max(1, Math.ceil(Math.max(nx, ny) / MAX_SIDE));
    const xs = [], ys = [];
    for (let i = 0; i < nx; i += step) xs.push(i);
    if (xs[xs.length - 1] !== nx - 1) xs.push(nx - 1);
    for (let j = 0; j < ny; j += step) ys.push(j);
    if (ys[ys.length - 1] !== ny - 1) ys.push(ny - 1);
    const mx = xs.length, my = ys.length;
    const W = (nx - 1) * res, H = (ny - 1) * res;
    const pos = new Float32Array(mx * my * 3);
    let holes = null; // vertices outside the printed outline
    let o = 0;
    for (let b = 0; b < my; b++) for (let a = 0; a < mx; a++) {
      pos[o++] = xs[a] * res;
      pos[o++] = H - ys[b] * res;
      const g = grid[ys[b] * nx + xs[a]];
      pos[o++] = Number.isNaN(g) ? 0 : (g + zOffset) * this.exaggerate;
      if (Number.isNaN(g)) { holes = holes || new Uint8Array(mx * my); holes[b * mx + a] = 1; }
    }
    const idx = new Uint32Array((mx - 1) * (my - 1) * 6);
    o = 0;
    for (let b = 0; b < my - 1; b++) for (let a = 0; a < mx - 1; a++) {
      const p = b * mx + a;
      if (holes && (holes[p] || holes[p + 1] || holes[p + mx] || holes[p + mx + 1])) continue;
      idx[o++] = p + mx; idx[o++] = p + mx + 1; idx[o++] = p + 1;
      idx[o++] = p + mx; idx[o++] = p + 1; idx[o++] = p;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(o < idx.length ? idx.slice(0, o) : idx, 1));
    geo.computeVertexNormals();
    let material = this.material;
    if (split) {
      const palette = split.colors.map((h) => new THREE.Color(h));
      const col = new Float32Array(mx * my * 3);
      for (let k = 0; k < mx * my; k++) {
        const c = palette[Math.min(palette.length - 1, split.index[ys[Math.floor(k / mx)] * nx + xs[k % mx]])];
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      if (!this.splitMaterial) this.splitMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0 });
      material = this.splitMaterial;
    }
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
    this.mesh = new THREE.Mesh(geo, material);
    this.scene.add(this.mesh);
    const changed = Math.abs(this.size[0] - W) > 1e-6 || Math.abs(this.size[1] - H) > 1e-6;
    this.size = [W, H];
    this.setLight(this.lightAngle);
    if (frame || changed || !this.framed) this.frame();
  }

  // The loaded 3D model in its current orientation (R: 3x3 row-major), at carving scale.
  showModel(tris, R, bounds, scale) {
    const pos = new Float32Array(tris.length);
    for (let k = 0; k < tris.length; k += 3) {
      const x = tris[k], y = tris[k + 1], z = tris[k + 2];
      for (let a = 0; a < 3; a++) pos[k + a] = (R[a * 3] * x + R[a * 3 + 1] * y + R[a * 3 + 2] * z - bounds.min[a]) * scale;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.computeVertexNormals(); // unindexed: one flat normal per triangle
    if (!this.modelMaterial) this.modelMaterial = new THREE.MeshStandardMaterial({ color: 0x9fb4c8, roughness: 0.7, metalness: 0, side: THREE.DoubleSide });
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
    this.mesh = new THREE.Mesh(geo, this.modelMaterial);
    this.scene.add(this.mesh);
    this.size = [bounds.size[0] * scale, bounds.size[1] * scale];
    this.setLight(this.lightAngle);
    const r = Math.max(...bounds.size) * scale, c = bounds.size.map((v) => (v * scale) / 2);
    this.controls.target.set(...c);
    this.camera.position.set(c[0] + r * 0.4, c[1] - r * 1.6, c[2] + r * 1.5);
    this.camera.near = r / 200; this.camera.far = r * 20;
    this.camera.updateProjectionMatrix();
    this.framed = false; // the relief view frames itself again
  }

  // Rotation that turns what the camera sees into the top view.
  viewRotation() {
    this.camera.updateMatrixWorld();
    const e = this.camera.matrixWorld.elements;
    return [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]];
  }

  // moves: Float64 [type,x,y,z,...] in relief XY. Cuts in blue, rapids in faint red.
  showToolpaths(opsMoves) {
    this.clearToolpaths();
    if (!opsMoves?.length) return;
    let segs = 0;
    for (const m of opsMoves) segs += m.length / 4;
    const stride = Math.max(1, Math.ceil((segs * 2) / MAX_LINE_VERTS));
    const group = new THREE.Group();
    const colors = [0x2f7de1, 0x1aa37a, 0x9c5de0];
    opsMoves.forEach((moves, k) => {
      const cut = [], rap = [];
      let px = NaN, py = NaN, pz = NaN, n = 0;
      for (let q = 0; q < moves.length; q += 4) {
        const t = moves[q], x = moves[q + 1], y = moves[q + 2], z = moves[q + 3];
        if (Number.isNaN(x)) { pz = z; continue; }
        if (!Number.isNaN(px) && (t === 0 || n++ % stride === 0)) {
          const arr = t === 0 ? rap : cut;
          arr.push(px, py, pz * this.exaggerate + 0.02, x, y, z * this.exaggerate + 0.02);
        }
        px = x; py = y; pz = z;
      }
      const mk = (arr, color, opacity) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
        return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
      };
      group.add(mk(cut, colors[k % colors.length], 0.85), mk(rap, 0xe0453a, 0.35));
    });
    this.lines = group;
    this.scene.add(group);
  }

  clearToolpaths() {
    if (!this.lines) return;
    this.scene.remove(this.lines);
    this.lines.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.lines = null;
  }

  frame() {
    const [W, H] = this.size, r = Math.max(W, H);
    this.controls.target.set(W / 2, H / 2, 0);
    this.camera.position.set(W / 2, H / 2 - r * 1.3, r * 1.45);
    this.camera.near = r / 200; this.camera.far = r * 20;
    this.camera.updateProjectionMatrix();
    this.framed = true;
  }

  topView() {
    const [W, H] = this.size, r = Math.max(W, H);
    this.controls.target.set(W / 2, H / 2, 0);
    this.camera.position.set(W / 2, H / 2 - 0.001, r * 2.1);
  }

  snapshot(maxSide = 360) {
    const c = this.renderer.domElement;
    const s = Math.min(1, maxSide / Math.max(c.width, c.height));
    const out = document.createElement('canvas');
    out.width = Math.round(c.width * s); out.height = Math.round(c.height * s);
    out.getContext('2d').drawImage(c, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }
}
