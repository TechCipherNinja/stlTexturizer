// File exports: watertight binary STL, 16-bit grayscale PNG height map.
import { zlibSync } from '../vendor/fflate.mjs';

// Binary STL of the relief as a closed solid: relief on top, flat bottom at z=0.
// step: take every step-th grid sample (coarser, smaller file). base: solid thickness
// under the relief floor (mm).
export function reliefSTL(H, nx, ny, res, base, step = 1) {
  const xs = [], ys = [];
  for (let i = 0; i < nx; i += step) xs.push(i);
  if (xs[xs.length - 1] !== nx - 1) xs.push(nx - 1);
  for (let j = 0; j < ny; j += step) ys.push(j);
  if (ys[ys.length - 1] !== ny - 1) ys.push(ny - 1);
  const mx = xs.length, my = ys.length;
  const W = (nx - 1) * res, Hh = (ny - 1) * res;
  const top = (a, b) => [xs[a] * res, Hh - ys[b] * res, base + H[ys[b] * nx + xs[a]]];
  const bot = (a, b) => [xs[a] * res, Hh - ys[b] * res, 0];

  const ntri = 2 * (mx - 1) * (my - 1) + 4 * ((mx - 1) + (my - 1)) + 2 * ((mx - 1) + (my - 1));
  const buf = new ArrayBuffer(84 + 50 * ntri);
  const dv = new DataView(buf);
  const head = 'Relief Carve STL (mm)';
  for (let k = 0; k < head.length; k++) dv.setUint8(k, head.charCodeAt(k));
  dv.setUint32(80, ntri, true);
  let o = 84;
  const put = (a, b, c, want) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx_ = uy * vz - uz * vy, ny_ = uz * vx - ux * vz, nz_ = ux * vy - uy * vx;
    if (want && nx_ * want[0] + ny_ * want[1] + nz_ * want[2] < 0) {
      [b, c] = [c, b]; nx_ = -nx_; ny_ = -ny_; nz_ = -nz_;
    }
    const l = Math.hypot(nx_, ny_, nz_) || 1;
    dv.setFloat32(o, nx_ / l, true); dv.setFloat32(o + 4, ny_ / l, true); dv.setFloat32(o + 8, nz_ / l, true);
    o += 12;
    for (const p of [a, b, c]) {
      dv.setFloat32(o, p[0], true); dv.setFloat32(o + 4, p[1], true); dv.setFloat32(o + 8, p[2], true);
      o += 12;
    }
    dv.setUint16(o, 0, true); o += 2;
  };
  const UP = [0, 0, 1], DOWN = [0, 0, -1];
  for (let b = 0; b < my - 1; b++) {
    for (let a = 0; a < mx - 1; a++) {
      const ul = top(a, b), ur = top(a + 1, b), ll = top(a, b + 1), lr = top(a + 1, b + 1);
      put(ll, lr, ur, UP);
      put(ll, ur, ul, UP);
    }
  }
  // side walls
  const wall = (p, q, P, Q, n) => { put(P, Q, q, n); put(P, q, p, n); };
  for (let a = 0; a < mx - 1; a++) {
    wall(top(a, my - 1), top(a + 1, my - 1), bot(a, my - 1), bot(a + 1, my - 1), [0, -1, 0]);
    wall(top(a, 0), top(a + 1, 0), bot(a, 0), bot(a + 1, 0), [0, 1, 0]);
  }
  for (let b = 0; b < my - 1; b++) {
    wall(top(0, b), top(0, b + 1), bot(0, b), bot(0, b + 1), [-1, 0, 0]);
    wall(top(mx - 1, b), top(mx - 1, b + 1), bot(mx - 1, b), bot(mx - 1, b + 1), [1, 0, 0]);
  }
  // bottom: fan from the centre to every boundary edge (keeps it watertight)
  const C = [W / 2, Hh / 2, 0];
  for (let a = 0; a < mx - 1; a++) {
    put(C, bot(a, 0), bot(a + 1, 0), DOWN);
    put(C, bot(a, my - 1), bot(a + 1, my - 1), DOWN);
  }
  for (let b = 0; b < my - 1; b++) {
    put(C, bot(0, b), bot(0, b + 1), DOWN);
    put(C, bot(mx - 1, b), bot(mx - 1, b + 1), DOWN);
  }
  return new Uint8Array(buf);
}

export function stlTriangles(nx, ny, step) {
  const mx = Math.ceil((nx - 1) / step) + 1, my = Math.ceil((ny - 1) / step) + 1;
  return 2 * (mx - 1) * (my - 1) + 6 * ((mx - 1) + (my - 1));
}

// ---------------------------------------------------------------- PNG

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// Grayscale PNG. bits 16: white = top of relief, black = floor. pxPerMm writes pHYs so
// software that reads it gets the physical size.
export function grayPNG(values, w, h, bits = 16, pxPerMm = 0) {
  const bpp = bits / 8;
  const raw = new Uint8Array(h * (1 + w * bpp));
  for (let y = 0, o = 0; y < h; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const v = Math.max(0, Math.min(1, values[y * w + x]));
      if (bits === 16) {
        const q = Math.round(v * 65535);
        raw[o++] = q >> 8; raw[o++] = q & 255;
      } else raw[o++] = Math.round(v * 255);
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = bits; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (pxPerMm > 0) {
    const p = new Uint8Array(9);
    const pv = new DataView(p.buffer);
    const ppm = Math.round(pxPerMm * 1000);
    pv.setUint32(0, ppm); pv.setUint32(4, ppm); p[8] = 1;
    parts.push(chunk('pHYs', p));
  }
  parts.push(chunk('IDAT', zlibSync(raw, { level: 6 })), chunk('IEND', new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
