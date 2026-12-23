import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);
const edge = process.env.EDGE_PATH ?? join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe');
const temp = mkdtempSync(join(tmpdir(), 'myfigma-pi-draft-'));
try {
  const html = readFileSync(join(dist, 'pi-draft.html'), 'utf8');
  writeFileSync(join(temp, 'pi-draft.html'), html.replace('</head>', '<script src="test.js" defer></script></head>'));
  for (const asset of ['pi-draft.js', 'pi-draft.css']) copyFileSync(join(dist, asset), join(temp, asset));
  writeFileSync(join(temp, 'test.js'), `(${async function () {
    const check = (ok, message) => { if (!ok) throw new Error(message); };
    try {
      const draft = document.querySelector('textarea[aria-label="Pi 草稿"]');
      check(draft, 'Pi 草稿输入框不可用');
      draft.focus();
      document.execCommand('insertText', false, '仅验收的草稿');
      // The only substituted endpoint is the clipboard on this automated path
      const clipboard = new DataTransfer();
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X2sAAAAASUVORK5CYII='), c => c.charCodeAt(0));
      clipboard.items.add(new File([bytes], 'synthetic.png', { type: 'image/png' }));
      const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard });
      draft.dispatchEvent(paste);
      check(paste.defaultPrevented, 'PNG 粘贴没有被输入区接收');
      const preview = document.querySelector('img[alt="参考 PNG 预览"]');
      check(preview, '粘贴没有显示参考图预览');
      await preview.decode();
      check(preview.naturalWidth === 1 && preview.naturalHeight === 1, '预览尺寸不正确');
      check(draft.value === '仅验收的草稿', '粘贴改动了草稿');
      document.querySelector('button[aria-label="移除参考 PNG"]').click();
      check(!document.querySelector('img[alt="参考 PNG 预览"]'), '移除后仍显示参考图');
      check(draft.value === '仅验收的草稿', '移除改动了草稿');
      document.body.dataset.result = 'PASS';
    } catch (error) {
      document.body.dataset.result = error.message;
    }
  }})()`);
  const result = spawnSync(edge, ['--headless', '--disable-gpu', '--no-first-run', '--no-proxy-server',
    '--disable-background-networking', '--disable-sync', `--user-data-dir=${join(temp, 'profile')}`,
    '--virtual-time-budget=3000', '--dump-dom', pathToFileURL(join(temp, 'pi-draft.html')).href],
  { encoding: 'utf8', timeout: 30000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /data-result="PASS"/, result.stdout);
  console.log('PASS: 草稿中粘贴、预览、移除参考 PNG');
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
