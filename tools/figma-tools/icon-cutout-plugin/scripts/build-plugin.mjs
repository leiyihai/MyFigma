#!/usr/bin/env node
/**
 * 插件构建：esbuild 打出两个包。
 *
 * - dist/code.js：主线程入口（含核心算法与 Figma 适配层），`__html__` 在打包时内联。
 * - dist/ui.html：UI iframe，`ui.ts` 打包后内联进模板。
 * - dist/manifest.json：原样复制，保证发布目录自包含。
 *
 * 用法：npm run build:plugin
 */

import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

/** 目标：Figma 主线程与 UI iframe 都跑在 Chromium 内核上，ES2017 足够且安全。 */
const TARGET = 'es2017';

const uiBundle = await build({
  entryPoints: [path.join(root, 'plugin', 'ui.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: TARGET,
  legalComments: 'none',
  logLevel: 'warning',
});

const uiScript = uiBundle.outputFiles[0]?.text;
if (!uiScript) throw new Error('esbuild 没有产出 UI bundle');

const template = await readFile(path.join(root, 'plugin', 'ui.html'), 'utf8');
if (!template.includes('<!-- ui-bundle -->')) {
  throw new Error('plugin/ui.html 缺少 <!-- ui-bundle --> 占位');
}

// 内联脚本里不能出现 `</script>`，否则会提前闭合标签。
const safeScript = uiScript.replace(/<\/script/gi, '<\\/script');
const uiHtml = template.replace('<!-- ui-bundle -->', `<script>${safeScript}</script>`);

await mkdir(dist, { recursive: true });
await writeFile(path.join(dist, 'ui.html'), uiHtml, 'utf8');

await build({
  entryPoints: [path.join(root, 'plugin', 'code.ts')],
  bundle: true,
  outfile: path.join(dist, 'code.js'),
  format: 'iife',
  target: TARGET,
  legalComments: 'none',
  logLevel: 'warning',
  define: {
    // Figma 的惯用做法：主线程里 __html__ 就是 UI 的完整 HTML 字符串。
    __html__: JSON.stringify(uiHtml),
  },
});

await copyFile(path.join(root, 'plugin', 'manifest.json'), path.join(dist, 'manifest.json'));

const code = await readFile(path.join(dist, 'code.js'));
const sizes = [
  ['dist/code.js', code.byteLength],
  ['dist/ui.html', Buffer.byteLength(uiHtml)],
  ['dist/manifest.json', Buffer.byteLength(await readFile(path.join(dist, 'manifest.json')))],
];

for (const [name, bytes] of sizes) {
  console.log(`${name}  ${(bytes / 1024).toFixed(1)} KB`);
}
console.log('插件构建完成：在 Figma 里导入 dist/manifest.json 即可。');
