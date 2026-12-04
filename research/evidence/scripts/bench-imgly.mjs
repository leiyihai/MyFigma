// Benchmark @imgly/background-removal-node@1.4.5 locally: offline model load + inference time
import sharp from "sharp";
import { removeBackground } from "@imgly/background-removal-node";
import path from "node:path";

const pkgDir = path.resolve("node_modules/@imgly/background-removal-node/dist");
const W = 1200, H = 1200;

// synthetic "studio product shot": near-white background + soft shadow + colored object with white label
const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <radialGradient id="bg" cx="50%" cy="40%" r="75%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#eceff2"/>
    </radialGradient>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2f6f4f"/>
      <stop offset="100%" stop-color="#1d4a35"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)"/>
  <ellipse cx="600" cy="900" rx="260" ry="55" fill="#cfd5da" opacity="0.55"/>
  <rect x="420" y="330" width="360" height="560" rx="46" fill="url(#body)"/>
  <rect x="470" y="470" width="260" height="180" rx="14" fill="#f7f7f5"/>
  <rect x="440" y="880" width="320" height="24" rx="10" fill="#20313a"/>
</svg>`;

const png = await sharp(Buffer.from(svg)).png().toBuffer();
console.log(`test image: ${W}x${H} png, ${(png.length / 1024).toFixed(0)} KB`);
const input = new Blob([png], { type: "image/png" });

const cfg = (model) => ({ publicPath: `file://${pkgDir}/`, model, debug: false });

for (const model of ["small", "medium"]) {
  for (const run of [1, 2]) {
    const t0 = performance.now();
    const blob = await removeBackground(input, cfg(model));
    const ms = performance.now() - t0;
    const buf = Buffer.from(await blob.arrayBuffer());
    console.log(`model=${model.padEnd(6)} run=${run} ${ms.toFixed(0)} ms  out=${(buf.length / 1024).toFixed(0)} KB  type=${blob.type}`);
  }
}
