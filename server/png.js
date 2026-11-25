// Preview images without a browser: draw strokes into a coverage buffer and
// encode a PNG. Only for looking at a composed sheet; the SVG is the product.

// polys: flat [x, y, x, y, ...] strokes in mm on a W x H mm sheet
export async function polysToPng(polys, W, H, { width = 900, pen = 0.3, ink = "#ffffff", bg = "#141414" } = {}) {
  const k = width / W, height = Math.round(H * k);
  const r = Math.max((pen * k) / 2, 0.55); // never thinner than about a pixel, or fine pens vanish
  const cov = new Float32Array(width * height);
  for (const p of polys) {
    for (let i = 0; i < p.length - 2; i += 2) {
      const ax = p[i] * k, ay = p[i + 1] * k, bx = p[i + 2] * k, by = p[i + 3] * k;
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1e-9;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r - 1)), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + r + 1));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r - 1)), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + r + 1));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5 - ax, py = y + 0.5 - ay;
          const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
          const a = r + 0.5 - Math.hypot(px - t * dx, py - t * dy);
          if (a > cov[y * width + x]) cov[y * width + x] = a > 1 ? 1 : a;
        }
      }
    }
  }
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [ir, ig, ib] = rgb(ink), [br, bg_, bb] = rgb(bg);
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0, o = 0; y < height; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const a = cov[y * width + x];
      raw[o++] = br + (ir - br) * a; raw[o++] = bg_ + (ig - bg_) * a; raw[o++] = bb + (ib - bb) * a;
    }
  }
  const zlib = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const ihdr = new Uint8Array(13), view = new DataView(ihdr.buffer);
  view.setUint32(0, width); view.setUint32(4, height); ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  out.set(data, 8);
  let c = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  view.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
  return out;
}
