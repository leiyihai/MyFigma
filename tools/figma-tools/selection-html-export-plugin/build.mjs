import { build } from 'esbuild';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';

await build({ entryPoints: ['code.ts'], bundle: true, outfile: 'dist/code.js', target: 'es2020' });

// 生成器是插件唯一的 HTML 拼装入口：同一份源码打两份——
// 一份 IIFE 注入 ui.html（UI 线程拼 HTML），一份 CJS 给 Node 测试直接调用。
const core = await build({
  entryPoints: ['src/generator.ts'],
  bundle: true, write: false, format: 'iife', globalName: 'SelectionHtmlExport',
  platform: 'neutral', target: 'es2020'
});
const forNode = await build({
  entryPoints: ['src/generator.ts'],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2020'
});
await writeFile('dist/generator.cjs', forNode.outputFiles[0].text);

const placeholder = '<!--__EXPORT_CORE__-->';
const source = await readFile('ui.html', 'utf8');
if (!source.includes(placeholder)) throw new Error('ui.html is missing the export core placeholder');
// Figma 只加载一个 HTML 字符串，因此把生成器内联；先转义闭合标签，避免提前结束脚本。
const inline = core.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
await writeFile('dist/ui.html', source.replace(placeholder, () => `<script>${inline}</script>`));

// 只保留插件根目录这一份 canonical manifest；缓存破坏副本见下。
await rm('dist/manifest.json', { force: true });
// Figma 会按路径缓存旧 bundle，重新导入同一 manifest 时仍加载旧代码，因此带版本后缀。
await copyFile('dist/code.js', 'dist/code-v1.js');
await copyFile('dist/ui.html', 'dist/ui-v1.html');
