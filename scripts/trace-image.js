// Trace a photographed or scanned ink drawing into a plotter SVG.
//   npm run trace -- drawing.png drawing.svg
// Threshold against the local paper brightness, thin the ink to a one-pixel
// skeleton, trace it, then add parallel passes where the ink is wider than the
// pen so heavy strokes keep their weight. Runs the same cleanup as the app.
// Env: PEN (mm, 0.3) SIDE (longest side mm, 300) INK (darkness ratio, 0.72)
//      GAP (bridge mm, 0.1) WEIGHT=0 (single pass only)
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { skeletonize } from '../centerline.js';
import { simplifyPoly, fitPolyline, flattenCurves, curvesPath, cleanPlotterCurves, polyLen } from '../linework.js';
import { sortPlotterCurves, plotEstimate, formatDuration } from '../plotter.js';

const [, , input, output] = process.argv;
if (!input || !output) { console.error('usage: npm run trace -- in.png out.svg'); process.exit(1); }
const INK = +(process.env.INK || 0.72);     // pixel darker than this fraction of local paper brightness = ink
const PEN = +(process.env.PEN || 0.3);      // mm
const SIDE = +(process.env.SIDE || 300);    // mm, longest side

// --- PNG (8-bit RGB/RGBA, non-interlaced) ---
const data = readFileSync(input); let pos = 8, idat = [], w = 0, h = 0, bpp = 3;
while (pos < data.length) {
  const n = data.readUInt32BE(pos), t = data.toString('ascii', pos + 4, pos + 8), body = data.subarray(pos + 8, pos + 8 + n); pos += 12 + n;
  if (t === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); const ct = body[9]; bpp = ct === 6 ? 4 : ct === 2 ? 3 : 1; if (body[8] !== 8 || body[12]) throw new Error('need 8-bit non-interlaced PNG'); }
  else if (t === 'IDAT') idat.push(body);
}
const raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, gray = new Float32Array(w * h); let prev = Buffer.alloc(stride);
for (let y = 0; y < h; y++) {
  const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
  for (let i = 0; i < stride; i++) {
    const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
    if (f === 1) line[i] += a; else if (f === 2) line[i] += b; else if (f === 3) line[i] += (a + b) >> 1;
    else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); line[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
  }
  for (let x = 0; x < w; x++) gray[y * w + x] = bpp === 1 ? line[x] : 0.299 * line[x * bpp] + 0.587 * line[x * bpp + 1] + 0.114 * line[x * bpp + 2];
  prev = line;
}

// --- local paper brightness (box blur via integral image) so uneven lighting does not read as ink ---
const R = 30, sum = new Float64Array((w + 1) * (h + 1));
for (let y = 1; y <= h; y++) for (let x = 1; x <= w; x++) sum[y * (w + 1) + x] = gray[(y - 1) * w + x - 1] + sum[(y - 1) * (w + 1) + x] + sum[y * (w + 1) + x - 1] - sum[(y - 1) * (w + 1) + x - 1];
const img = new Uint8Array(w * h); let inkPx = 0;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const x0 = Math.max(0, x - R), y0 = Math.max(0, y - R), x1 = Math.min(w, x + R + 1), y1 = Math.min(h, y + R + 1);
  const mean = (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  // a paper area with lots of ink pulls its mean down; cap the reference at a bright paper value
  if (gray[y * w + x] < INK * Math.max(mean, 150)) { img[y * w + x] = 1; inkPx++; }
}
console.log(`${w}x${h}, ink pixels ${inkPx} (${(100 * inkPx / (w * h)).toFixed(1)}%)`);

// --- border band: scan edges, shadows and fingers are not drawing ---
const BORDER = Math.round(0.012 * Math.max(w, h));
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < BORDER || y < BORDER || x >= w - BORDER || y >= h - BORDER) img[y * w + x] = 0;

// --- fill pinholes (glossy ink photographs light): enclosed paper specks under HOLE px ---
const HOLE = 40, seen = new Uint8Array(w * h), stack = [];
for (let s0 = 0; s0 < w * h; s0++) {
  if (img[s0] || seen[s0]) continue;
  const comp = []; let border = false; stack.push(s0); seen[s0] = 1;
  while (stack.length) {
    const i = stack.pop(); comp.push(i);
    const x = i % w, y = (i - x) / w;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
    for (const j of [i - 1, i + 1, i - w, i + w]) if (j >= 0 && j < w * h && !img[j] && !seen[j] && Math.abs((j % w) - x) <= 1) { seen[j] = 1; stack.push(j); }
    if (comp.length > HOLE) { border = true; } // big enough: real paper, stop filling (keep walking to mark seen)
  }
  if (!border && comp.length <= HOLE) for (const i of comp) img[i] = 1;
}

// --- distance to paper (chamfer 3-4), in px: how wide the ink is around each skeleton pixel ---
const dt = new Float32Array(w * h);
for (let i = 0; i < w * h; i++) dt[i] = img[i] ? 1e9 : 0;
for (let y = 1; y < h; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (!img[i]) continue; dt[i] = Math.min(dt[i], dt[i - 1] + 3, dt[i - w] + 3, dt[i - w - 1] + 4, dt[i - w + 1] + 4); }
for (let y = h - 2; y >= 0; y--) for (let x = w - 2; x >= 1; x--) { const i = y * w + x; if (!img[i]) continue; dt[i] = Math.min(dt[i], dt[i + 1] + 3, dt[i + w] + 3, dt[i + w - 1] + 4, dt[i + w + 1] + 4); }

// --- skeleton -> mm polylines -> plotter cleanup ---
const mm = SIDE / Math.max(w, h);
const polysPx = skeletonize(img, w, h);
const minLen = PEN * 2; // drop dust
const toMm = p => p.flatMap(([x, y]) => [x * mm, y * mm]);
const polys = polysPx.map(toMm).filter(p => polyLen(p) >= minLen);
// --- weight: where the ink is wider than the pen, add parallel passes either side of the centerline ---
const WEIGHT = process.env.WEIGHT !== '0';
const step = PEN * 0.85 / mm, penR = PEN / 2 / mm; // px
let extra = 0;
if (WEIGHT) for (const p of polysPx) {
  if (p.length < 4) continue;
  const r = p.map(([x, y]) => dt[y * w + x] / 3); // px radius
  const k = r.map((_, i) => { const win = r.slice(Math.max(0, i - 3), i + 4).sort((a, b) => a - b); return Math.min(3, Math.max(0, Math.floor((win[win.length >> 1] - penR) / step + 0.5))); });
  for (let j = 1; j <= 3; j++) for (const sign of [-1, 1]) {
    let run = [];
    const flush = () => { if (run.length >= 3) { const q = toMm(run); if (polyLen(q) >= minLen) { polys.push(q); extra++; } } run = []; };
    for (let i = 0; i < p.length; i++) {
      if (k[i] < j) { flush(); continue; }
      const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
      run.push([p[i][0] - dy / len * sign * j * step, p[i][1] + dx / len * sign * j * step]);
    }
    flush();
  }
}
console.log(`skeleton strokes ${polysPx.length}, kept ${polys.length - extra}, weight passes ${extra}`);
const tol = mm * 0.6; // ~0.6 px: straightens staircase jaggies without eating detail
const fitted = polys.map(p => fitPolyline(simplifyPoly(p, (tol * 0.5) ** 2), tol));
const GAP = +(process.env.GAP || 0.1); // sub-pixel: pen-width welding would fuse neighbouring skeleton points
const curves = sortPlotterCurves(cleanPlotterCurves(fitted, 1e-6, GAP));
const flat = curves.map(c => flattenCurves(c, 0.01));
const est = plotEstimate(flat, 1);
console.log(`plot: ${est.strokes} strokes, ${(est.penDownMm / 1000).toFixed(1)} m ink, ${(est.penUpMm / 1000).toFixed(1)} m travel, ~${formatDuration(est.seconds)}`);
writeFileSync(output, `<svg xmlns="http://www.w3.org/2000/svg" width="${(w * mm).toFixed(2)}mm" height="${(h * mm).toFixed(2)}mm" viewBox="0 0 ${(w * mm).toFixed(3)} ${(h * mm).toFixed(3)}">\n  <path d="${curvesPath(curves, 0, 0)}" fill="none" stroke="#111" stroke-width="${PEN}" stroke-linecap="round" stroke-linejoin="round"/>\n</svg>`);
