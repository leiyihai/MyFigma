// Inspect alpha coverage of the imgly outputs + save previews
import sharp from "sharp";
import { removeBackground } from "@imgly/background-removal-node";
import fs from "node:fs/promises";
import path from "node:path";

const pkgDir = path.resolve("node_modules/@imgly/background-removal-node/dist");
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
const input = new Blob([png], { type: "image/png" });

for (const model of ["small", "medium"]) {
  const blob = await removeBackground(input, { publicPath: `file://${pkgDir}/`, model });
  const buf = Buffer.from(await blob.arrayBuffer());
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let a0 = 0, amid = 0, a255 = 0, sum = 0;
  for (let p = 0; p < info.width * info.height; p++) {
    const a = data[p * 4 + 3];
    sum += a;
    if (a < 8) a0++; else if (a > 247) a255++; else amid++;
  }
  const n = info.width * info.height;
  console.log(`${model}: ${info.width}x${info.height} meanAlpha=${(sum / n).toFixed(1)} alpha=0:${(100 * a0 / n).toFixed(1)}% soft:${(100 * amid / n).toFixed(1)}% alpha=255:${(100 * a255 / n).toFixed(1)}%`);
  await fs.writeFile(`out-${model}.png`, buf);
  // composite over magenta to make halos visible
  await sharp(buf).flatten({ background: "#ff00ff" }).png().toFile(`preview-${model}.png`);
}
