// Same image, classic corner-seeded flood fill + 1px expand, with decode/encode included
import sharp from "sharp";
import fs from "node:fs/promises";

const W = 1200, H = 1200;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <radialGradient id="bg" cx="50%" cy="40%" r="75%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#eceff2"/>
    </radialGradient>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2f6f4f"/><stop offset="100%" stop-color="#1d4a35"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)"/>
  <ellipse cx="600" cy="900" rx="260" ry="55" fill="#cfd5da" opacity="0.55"/>
  <rect x="420" y="330" width="360" height="560" rx="46" fill="url(#body)"/>
  <rect x="470" y="470" width="260" height="180" rx="14" fill="#f7f7f5"/>
  <rect x="440" y="880" width="320" height="24" rx="10" fill="#20313a"/>
</svg>`;
const png = await sharp(Buffer.from(svg)).png().toBuffer();

function floodFill(d, w, h, tol) {
  const mask = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const tol2 = tol * tol * 3;
  const seeds = [0, w - 1, (h - 1) * w, h * w - 1];
  for (const p0 of seeds) stack[sp++] = p0;
  while (sp > 0) {
    const p = stack[--sp];
    if (mask[p]) continue;
    const i = p * 4;
    // background reference = pure white (255,255,255), like PS "levels to pure white"
    const dr = d[i] - 255, dg = d[i + 1] - 255, db = d[i + 2] - 255;
    if (dr * dr + dg * dg + db * db > tol2) continue;
    mask[p] = 1;
    const x = p % w, y = (p - x) / w;
    if (x > 0) stack[sp++] = p - 1;
    if (x < w - 1) stack[sp++] = p + 1;
    if (y > 0) stack[sp++] = p - w;
    if (y < h - 1) stack[sp++] = p + w;
  }
  return mask;
}

const t0 = performance.now();
const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const tDecode = performance.now() - t0;

const t1 = performance.now();
const bg = floodFill(data, info.width, info.height, 18);
const tFill = performance.now() - t1;

// expand foreground by 1px: any bg pixel touching fg becomes fg (== PS "selection expand 1px")
const t2 = performance.now();
const out = Buffer.from(data);
let expanded = 0;
for (let y = 0; y < info.height; y++) {
  for (let x = 0; x < info.width; x++) {
    const p = y * info.width + x;
    if (!bg[p]) continue;
    let near = false;
    for (let dy = -1; dy <= 1 && !near; dy++) {
      const yy = y + dy; if (yy < 0 || yy >= info.height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx; if (xx < 0 || xx >= info.width) continue;
        if (!bg[yy * info.width + xx]) { near = true; break; }
      }
    }
    if (near) expanded++;
  }
}
for (let p = 0; p < info.width * info.height; p++) if (bg[p]) out[p * 4 + 3] = 0;
const tAlpha = performance.now() - t2;

const t3 = performance.now();
await sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toFile("out-classic.png");
const tEncode = performance.now() - t3;

let kept = 0;
for (let p = 0; p < info.width * info.height; p++) if (out[p * 4 + 3] === 255) kept++;
console.log(`decode ${tDecode.toFixed(0)}ms | floodFill ${tFill.toFixed(1)}ms | expand1px+alpha ${tAlpha.toFixed(1)}ms | encode ${tEncode.toFixed(0)}ms`);
console.log(`total ${(tDecode + tFill + tAlpha + tEncode).toFixed(0)}ms  fg=${(100 * kept / (info.width * info.height)).toFixed(1)}%  expandedPx=${expanded}`);
await sharp("out-classic.png").flatten({ background: "#ff00ff" }).png().toFile("preview-classic.png");
