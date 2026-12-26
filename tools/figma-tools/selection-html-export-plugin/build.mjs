import { build } from 'esbuild';
import { copyFile, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as fontkit from 'fontkit';

/**
 * 选区导出 HTML 的构建脚本。
 *
 * 除了打包 code.ts 与生成器，还负责 #64 的构建期字体包：
 * 1. 从插件目录的 fonts/ 读入字体（.ttf/.otf/.ttc/.woff/.woff2），用 fontkit 读出 family/style；
 * 2. 打印每个字体的 family 与体积，字体字节以 base64 内联进 UI 产物（运行时的字符子集化在 UI 线程做）；
 * 3. 整个插件产物（code.js + ui.html）超过 40MB 直接失败，避免 Figma 加载时卡死。
 *
 * 字体文件不入版本库（见 .gitignore）；FONTS_DIR / DIST_DIR / FONT_LIMIT_BYTES 只给测试覆盖用。
 */

const DIST_DIR = process.env.DIST_DIR || 'dist';
const FONTS_DIR = process.env.FONTS_DIR || 'fonts';
const DEFAULT_LIMIT = 40 * 1024 * 1024;
const LIMIT_BYTES = Number(process.env.FONT_LIMIT_BYTES) > 0 ? Number(process.env.FONT_LIMIT_BYTES) : DEFAULT_LIMIT;
const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.woff', '.woff2']);

class BuildError extends Error {}

function megabytes(bytes) {
  return (bytes / 1024 / 1024).toFixed(2);
}

/**
 * 读 fonts/ 并生成字体包：
 * - faces 每个字面一条（.ttc 里多张字面共用同一个 file）；
 * - blobs 按文件存 base64，.ttc 的多张字面不会重复打包字节；
 * - CFF/OTF 暂不支持子集化，构建期跳过并提示。
 */
async function readFontPack() {
  const faces = [];
  const blobs = {};
  const sizes = {};
  let entries;
  try {
    entries = await readdir(FONTS_DIR);
  } catch {
    console.log(`字体目录 ${FONTS_DIR}/ 不存在：导出仍可完成，文本将使用系统字体名渲染。`);
    return { faces, blobs, sizes };
  }

  const files = entries.filter(entry => FONT_EXTENSIONS.has(path.extname(entry).toLowerCase())).sort();
  if (files.length === 0) {
    console.log(`字体目录 ${FONTS_DIR}/ 为空：导出仍可完成，文本将使用系统字体名渲染，报告会列出未匹配字族。`);
    return { faces, blobs, sizes };
  }

  for (const file of files) {
    const fullPath = path.join(FONTS_DIR, file);
    let bytes;
    try {
      bytes = await readFile(fullPath);
    } catch (error) {
      console.warn(`跳过字体 ${file}：读取失败（${error instanceof Error ? error.message : error}）`);
      continue;
    }

    let parsed;
    try {
      parsed = fontkit.create(bytes);
    } catch (error) {
      console.warn(`跳过字体 ${file}：无法解析（${error instanceof Error ? error.message : error}）`);
      continue;
    }

    const container = Array.isArray(parsed.fonts) ? parsed.fonts : [parsed];
    const added = [];
    for (const font of container) {
      if (font.directory?.tables?.['CFF ']) {
        console.warn(`跳过字体 ${file} 的 ${font.familyName || '未命名字体'}：暂不支持 CFF/OTF 子集化。`);
        continue;
      }
      const family = font.familyName || path.basename(file, path.extname(file));
      const style = font.subfamilyName || 'Regular';
      // 兜底字体约定：family 或文件名里含 fallback。
      const fallback = /fallback/i.test(family) || /fallback/i.test(file);
      added.push({ family, style, file, postscriptName: font.postscriptName, fallback });
    }
    if (added.length === 0) {
      console.warn(`跳过字体 ${file}：没有可子集化的 TrueType 字面。`);
      continue;
    }

    faces.push(...added);
    blobs[file] = bytes.toString('base64');
    sizes[file] = bytes.length;
    const families = added.map(face => `${face.family} / ${face.style}`).join('、');
    console.log(`字体：${file} → ${families} · ${megabytes(bytes.length)} MB${added.some(face => face.fallback) ? '（兜底）' : ''}`);
  }

  return { faces, blobs, sizes };
}

async function main() {
  const { faces, blobs, sizes } = await readFontPack();
  const fontPack = { faces, blobs };

  await build({ entryPoints: ['code.ts'], bundle: true, outfile: `${DIST_DIR}/code.js`, target: 'es2020' });

  // 离线 WebGL2 GLB 渲染运行时（#106）：打成 IIFE 字符串注入生成器，仅在含模型时内嵌进导出 HTML。
  const glbRuntime = await build({
    entryPoints: ['src/glb-runtime.ts'],
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2020'
  });

  // 离线 PixiJS v8 + 精选 pixi-filters v6 特效运行时（ADR-0004）：仅在开启特效运行时开关时内嵌进导出 HTML。
  const pixiVfxRuntime = await build({
    entryPoints: ['src/pixi-vfx-runtime.ts'],
    bundle: true, write: false, minify: true, format: 'iife', platform: 'browser', target: 'es2020'
  });
  const runtimeDefines = {
    __GLB_RUNTIME_SOURCE__: JSON.stringify(glbRuntime.outputFiles[0].text.trim()),
    __PIXI_VFX_RUNTIME_SOURCE__: JSON.stringify(pixiVfxRuntime.outputFiles[0].text.trim())
  };

  // 生成器是插件唯一的 HTML 拼装入口：同一份源码打两份——
  // 一份 IIFE 注入 ui.html（UI 线程拼 HTML），一份 CJS 给 Node 测试直接调用。
  const core = await build({
    entryPoints: ['src/generator.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'SelectionHtmlExport',
    platform: 'neutral', target: 'es2020', define: runtimeDefines
  });
  const forNode = await build({
    entryPoints: ['src/generator.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2020', define: runtimeDefines
  });
  await writeFile(`${DIST_DIR}/generator.cjs`, forNode.outputFiles[0].text);

  // 字体匹配是主线程、UI 与生成器共用的纯函数；单独给 Node 测试一份 CJS。
  const fontsForNode = await build({
    entryPoints: ['src/fonts.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2020'
  });
  await writeFile(`${DIST_DIR}/fonts.cjs`, fontsForNode.outputFiles[0].text);

  // 整块贴图判定也是主线程与 Node 测试共用的纯函数；单独给测试一份 CJS。
  const flatForNode = await build({
    entryPoints: ['src/flat.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2020'
  });
  await writeFile(`${DIST_DIR}/flat.cjs`, flatForNode.outputFiles[0].text);

  // 填充分类与混合模式谓词是主线程与判定共用的唯一实现；单独给测试一份 CJS。
  const paintForNode = await build({
    entryPoints: ['src/paint.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2020'
  });
  await writeFile(`${DIST_DIR}/paint.cjs`, paintForNode.outputFiles[0].text);

  // Pigma GLB 模型包的纯校验/解析（#106）：UI 与 Node 测试共用同一份实现。
  // 用 browser 构建：gzip 解压走 DecompressionStream，不读 node:fs。
  const modelsForNode = await build({
    entryPoints: ['src/models.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2020'
  });
  await writeFile(`${DIST_DIR}/models.cjs`, modelsForNode.outputFiles[0].text);
  const modelRuntime = await build({
    entryPoints: ['src/models.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'SelectionHtmlModels',
    platform: 'browser', target: 'es2020'
  });

  // 字体子集化与运行时只在 UI 线程执行；各给 Node 测试一份 CJS。
  // 用 browser 构建（fontkit 的 unicode 数据内联，不读 node:fs），保证测试跑的就是 UI 里那份代码。
  const subsetForNode = await build({
    entryPoints: ['src/subset.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2020'
  });
  await writeFile(`${DIST_DIR}/subset.cjs`, subsetForNode.outputFiles[0].text);
  const runtimeForNode = await build({
    entryPoints: ['src/font-runtime.ts'],
    bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2020'
  });
  await writeFile(`${DIST_DIR}/font-runtime.cjs`, runtimeForNode.outputFiles[0].text);

  // UI 线程的字体运行时（含 fontkit），与生成器一样内联进单个 HTML。
  const fontRuntime = await build({
    entryPoints: ['src/font-runtime.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'SelectionHtmlFontRuntime',
    platform: 'browser', target: 'es2020'
  });

  const source = await readFile('ui.html', 'utf8');
  const placeholders = ['<!--__EXPORT_CORE__-->', '<!--__FONT_RUNTIME__-->', '<!--__FONT_PACKS__-->', '<!--__MODEL_RUNTIME__-->'];
  for (const placeholder of placeholders) {
    if (!source.includes(placeholder)) throw new BuildError(`ui.html 缺少占位符 ${placeholder}`);
  }

  // Figma 只加载一个 HTML 字符串，因此把脚本全部内联；先转义闭合标签，避免提前结束脚本。
  const inline = core.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const runtimeInline = fontRuntime.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const modelRuntimeInline = modelRuntime.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  // 字体包 JSON 里的 < 转义，避免出现 </script> 提前结束标签；base64 本身不含 <。
  const packJson = JSON.stringify(fontPack).replace(/</g, '\\u003c');
  const html = source
    .replace('<!--__FONT_PACKS__-->', () => `<script type="application/json" id="font-packs">${packJson}</script>`)
    .replace('<!--__FONT_RUNTIME__-->', () => `<script>${runtimeInline}</script>`)
    .replace('<!--__MODEL_RUNTIME__-->', () => `<script>${modelRuntimeInline}</script>`)
    .replace('<!--__EXPORT_CORE__-->', () => `<script>${inline}</script>`);
  await writeFile(`${DIST_DIR}/ui.html`, html);

  // 体积上限按 Figma 实际加载的两个文件算；带版本后缀的副本内容相同，不重复计入。
  const codeBytes = (await stat(`${DIST_DIR}/code.js`)).size;
  const uiBytes = (await stat(`${DIST_DIR}/ui.html`)).size;
  const totalBytes = codeBytes + uiBytes;
  if (totalBytes > LIMIT_BYTES) {
    const contributors = Object.entries(sizes)
      .sort((left, right) => right[1] - left[1])
      .map(([file, size]) => `${file}（${megabytes(size)} MB）`)
      .join('、');
    throw new BuildError(
      `构建失败：插件产物 ${megabytes(totalBytes)} MB（code ${megabytes(codeBytes)} MB + ui ${megabytes(uiBytes)} MB），` +
        `超过 ${megabytes(LIMIT_BYTES)} MB 上限。请精简 ${FONTS_DIR}/ 里的字体` +
        `${contributors ? `（当前字体文件：${contributors}）` : ''}，或减少字体数量后重试；` +
        '不要让 Figma 加载超包产物而卡死。'
    );
  }

  // 只保留插件根目录这一份 canonical manifest；缓存破坏副本见下。
  await rm(`${DIST_DIR}/manifest.json`, { force: true });
  // Figma 会按路径缓存旧 bundle，重新导入同一 manifest 时仍加载旧代码，因此带版本后缀。
  await copyFile(`${DIST_DIR}/code.js`, `${DIST_DIR}/code-v17.js`);
  await copyFile(`${DIST_DIR}/ui.html`, `${DIST_DIR}/ui-v17.html`);

  const fontSummary = fontPack.faces.length > 0 ? `${fontPack.faces.length} 个字面` : '未内嵌字体';
  console.log(`插件产物：${megabytes(totalBytes)} MB（code ${megabytes(codeBytes)} MB + ui ${megabytes(uiBytes)} MB），` +
    `字体 ${fontSummary}，上限 ${megabytes(LIMIT_BYTES)} MB。`);
}

main().catch(error => {
  // 构建失败只打印可读原因，不把 esbuild 的堆栈甩给使用者；未知错误保留堆栈便于排查。
  if (error instanceof BuildError) {
    console.error(error.message);
  } else {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  }
  process.exitCode = 1;
});
