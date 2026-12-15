import { build } from 'esbuild';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';

await build({ entryPoints: ['code.ts'], bundle: true, outfile: 'dist/code.js', target: 'es2020' });

// Figma loads one HTML string, so the tested UnMult core is bundled and injected
// instead of being loaded as a separate <script src>. This keeps the pixel
// algorithm in one tested TypeScript source for both Node and the UI.
const core = await build({
  entryPoints: ['../packages/image-matting/src/index.ts'],
  bundle: true, write: false, format: 'iife', globalName: 'ImageMatting', target: 'es2020'
});
// The local helper client is shipped twice from the same source: an IIFE for the
// plugin UI, and an ESM artifact so Node tests hit the real fetch boundary.
const helper = await build({
  entryPoints: ['src/helper.ts'],
  bundle: true, write: false, format: 'iife', globalName: 'MattingHelper', target: 'es2020'
});
const helperModule = await build({
  entryPoints: ['src/helper.ts'],
  bundle: true, write: false, format: 'esm', target: 'es2020'
});
await writeFile('dist/helper.mjs', helperModule.outputFiles[0].text);

// The big-image editor's viewport math ships the same way: an IIFE for the plugin
// UI and an ESM artifact so Node tests check the geometry without a browser.
const viewport = await build({
  entryPoints: ['src/editor-viewport.ts'],
  bundle: true, write: false, format: 'iife', globalName: 'MattingViewport', target: 'es2020'
});
const viewportModule = await build({
  entryPoints: ['src/editor-viewport.ts'],
  bundle: true, write: false, format: 'esm', target: 'es2020'
});
await writeFile('dist/viewport.mjs', viewportModule.outputFiles[0].text);

// 手动裁切的边距与拖动换算：同样一份源码给 UI 与 Node 测试。
const crop = await build({
  entryPoints: ['src/crop-margins.ts'],
  bundle: true, write: false, format: 'iife', globalName: 'MattingCrop', target: 'es2020'
});
const cropModule = await build({
  entryPoints: ['src/crop-margins.ts'],
  bundle: true, write: false, format: 'esm', target: 'es2020'
});
await writeFile('dist/crop.mjs', cropModule.outputFiles[0].text);

const corePlaceholder = '<!--__MATTING_CORE__-->';
const helperPlaceholder = '<!--__MATTING_HELPER__-->';
const viewportPlaceholder = '<!--__MATTING_VIEWPORT__-->';
const cropPlaceholder = '<!--__MATTING_CROP__-->';
const source = await readFile('ui.html', 'utf8');
for (const placeholder of [corePlaceholder, helperPlaceholder, viewportPlaceholder, cropPlaceholder]) {
  if (!source.includes(placeholder)) throw new Error(`ui.html is missing ${placeholder}`);
}
let html = source.replace(corePlaceholder, () => `<script>${core.outputFiles[0].text}</script>`);
html = html.replace(helperPlaceholder, () => `<script>${helper.outputFiles[0].text}</script>`);
html = html.replace(viewportPlaceholder, () => `<script>${viewport.outputFiles[0].text}</script>`);
html = html.replace(cropPlaceholder, () => `<script>${crop.outputFiles[0].text}</script>`);
// Figma receives a single HTML string: toolbar PNGs must not use relative URLs.
for (const name of ['white-bg', 'effect', 'smart', 'hole', 'split', 'crop', 'invert', 'outline']) {
  const placeholder = `__TOOL_ICON_${name.replaceAll('-', '_').toUpperCase()}__`;
  if (html.split(placeholder).length !== 2) {
    throw new Error(`ui.html must contain exactly one ${placeholder}`);
  }
  const png = await readFile(new URL(`assets/${name}.png`, import.meta.url));
  html = html.replace(placeholder, () => `data:image/png;base64,${png.toString('base64')}`);
}
const navigation = await readFile('src/panel-navigation.js', 'utf8');
if (!html.includes('<!--__PANEL_NAVIGATION__-->')) throw new Error('Missing panel navigation placeholder');
html = html.replace('<!--__PANEL_NAVIGATION__-->', () => `<script>${navigation}</script>`);
await writeFile('dist/ui.html', html);

// Keep one canonical manifest at the plugin root; stale copies point at the wrong main path.
await rm('dist/manifest.json', { force: true });
// Cache-busted entry points: Figma can keep an old dist/code.js after
// re-importing the same manifest path, even when the plugin name changes.
await copyFile('dist/code.js', 'dist/code-v1.js');
await copyFile('dist/ui.html', 'dist/ui-v1.html');
