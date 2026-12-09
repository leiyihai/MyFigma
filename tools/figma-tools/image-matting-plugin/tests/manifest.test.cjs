const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { manifest, pluginRoot, builtPath } = require('./built-plugin.cjs');

test('canonical manifest exposes 图片工具箱 with its own plugin ID', () => {
  assert.equal(manifest.name, '图片工具箱');
  assert.equal(manifest.id, 'figma-project-assets-image-matting');
  assert.deepEqual(manifest.networkAccess.allowedDomains, ['none']);
  assert.deepEqual(manifest.networkAccess.devAllowedDomains, ['http://localhost:38474']);
  assert.match(manifest.networkAccess.reasoning, /本机/);
  assert.match(manifest.networkAccess.reasoning, /配对/);
  assert.match(manifest.networkAccess.reasoning, /不访问远端/);
  assert.deepEqual(manifest.editorType, ['figma']);
  assert.equal(manifest.documentAccess, 'dynamic-page');
});

test('the development-only helper domain matches the local helper contract', () => {
  // 助手固定监听 127.0.0.1:38474，插件只能用 localhost（数字 IP 可能被 manifest 拒绝）。
  assert.equal(manifest.networkAccess.devAllowedDomains.length, 1);
  assert.equal(manifest.networkAccess.devAllowedDomains[0], 'http://localhost:38474');
  assert.ok(manifest.networkAccess.allowedDomains.every(domain => domain === 'none'));
});

test('canonical manifest points at cache-busted built main and UI files', () => {
  for (const field of ['main', 'ui']) {
    const target = builtPath(field);
    assert.ok(target.startsWith(pluginRoot + path.sep), field + ' must stay inside the plugin');
    assert.ok(existsSync(target), field + ' target does not exist; run node build.mjs first: ' + manifest[field]);
  }
  assert.equal(manifest.main, 'dist/code-v1.js');
  assert.equal(manifest.ui, 'dist/ui-v1.html');
});
