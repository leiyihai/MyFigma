const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { manifest, pluginRoot, builtPath } = require('./built-plugin.cjs');

test('canonical manifest exposes 选区导出 HTML with its own plugin ID', () => {
  assert.equal(manifest.name, '选区导出 HTML');
  assert.equal(manifest.id, 'figma-project-assets-selection-html');
  assert.equal(manifest.api, '1.0.0');
  assert.equal(manifest.documentAccess, 'dynamic-page');
  assert.deepEqual(manifest.editorType, ['figma']);
  assert.deepEqual(manifest.networkAccess.allowedDomains, ['none']);
});

test('canonical manifest points at cache-busted built main and UI files', () => {
  for (const field of ['main', 'ui']) {
    const target = builtPath(field);
    assert.ok(target.startsWith(pluginRoot + path.sep), field + ' must stay inside the plugin');
    assert.ok(existsSync(target), field + ' target does not exist; run node build.mjs first: ' + manifest[field]);
  }
  assert.match(manifest.main, /^dist\/code-v\d+\.js$/, 'main 指向带缓存破坏后缀的产物');
  assert.match(manifest.ui, /^dist\/ui-v\d+\.html$/, 'ui 指向带缓存破坏后缀的产物');
});
