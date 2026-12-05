const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'manifest.json'), 'utf8'));
const ARIAL = 'C:\\Windows\\Fonts\\arial.ttf';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runBuild(env = {}) {
  return spawnSync(process.execPath, ['build.mjs'], {
    cwd: PLUGIN_ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 300000
  });
}

function readUi(distDir) {
  return fs.readFileSync(path.join(distDir, 'ui.html'), 'utf8');
}

function fontPackJson(html) {
  const match = html.match(/<script type="application\/json" id="font-packs">([\s\S]*?)<\/script>/);
  assert.ok(match, 'ui.html 里要有字体包 JSON');
  return JSON.parse(match[1]);
}

test('字体文件不进版本库：.gitignore 忽略 fonts/，仓库里没有字体文件', () => {
  const ignore = fs.readFileSync(path.join(PLUGIN_ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /^fonts\/$/m);

  const tracked = spawnSync('git', ['ls-files'], { cwd: PLUGIN_ROOT, encoding: 'utf8' });
  assert.equal(tracked.status, 0);
  const fonts = tracked.stdout
    .split('\n')
    .filter(file => /\.(ttf|otf|ttc|woff2?)$/i.test(file) && !file.startsWith('node_modules/') && !file.startsWith('dist/'));
  assert.deepEqual(fonts, [], '字体文件不能提交入库');
});

test('字体目录为空时构建仍成功，产物里没有字体但保留运行时与空字体包', () => {
  const fontsDir = tempDir('t64-fonts-empty-');
  const distDir = tempDir('t64-dist-empty-');
  const result = runBuild({ FONTS_DIR: fontsDir, DIST_DIR: distDir });

  assert.equal(result.status, 0, `构建失败：${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /字体目录.*为空|未找到字体文件/);
  const html = readUi(distDir);
  assert.deepEqual(fontPackJson(html), { faces: [], blobs: {} });
  assert.match(html, /SelectionHtmlFontRuntime/, 'UI 里要注入字体运行时');
  assert.ok(
    fs.existsSync(path.join(distDir, path.basename(manifest.ui))),
    '缓存破坏副本也要生成（文件名取自 manifest.ui）'
  );
});

test('构建期读出字体 family 与体积，并把字体字节打进 UI 产物', { skip: fs.existsSync(ARIAL) ? false : `本机没有 ${ARIAL}` }, () => {
  const fontsDir = tempDir('t64-fonts-one-');
  const distDir = tempDir('t64-dist-one-');
  fs.copyFileSync(ARIAL, path.join(fontsDir, 'arial.ttf'));
  const result = runBuild({ FONTS_DIR: fontsDir, DIST_DIR: distDir });

  assert.equal(result.status, 0, `构建失败：${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /字体：arial\.ttf → Arial/, '构建日志要打印 family');
  assert.match(result.stdout, /MB/, '构建日志要打印体积');

  const html = readUi(distDir);
  const pack = fontPackJson(html);
  assert.equal(pack.faces.length, 1);
  assert.equal(pack.faces[0].family, 'Arial');
  assert.equal(pack.faces[0].file, 'arial.ttf');
  assert.ok(pack.blobs['arial.ttf'].length > 1024, '字体字节要以 base64 内联');
  // 40MB 上限内正常产出。
  assert.match(result.stdout, /插件产物.*上限/);
});

test('字体包超过体积上限时构建失败并给出可读提示', { skip: fs.existsSync(ARIAL) ? false : `本机没有 ${ARIAL}` }, () => {
  const fontsDir = tempDir('t64-fonts-big-');
  const distDir = tempDir('t64-dist-big-');
  fs.copyFileSync(ARIAL, path.join(fontsDir, 'arial.ttf'));
  const result = runBuild({ FONTS_DIR: fontsDir, DIST_DIR: distDir, FONT_LIMIT_BYTES: '1024' });

  assert.notEqual(result.status, 0, '超过上限必须构建失败');
  const output = `${result.stdout}\n${result.stderr}`;
  assert.match(output, /构建失败/);
  assert.match(output, /超过/);
  assert.match(output, /上限/);
  assert.match(output, /arial\.ttf/, '提示里要指出占体积的字体文件');
});
