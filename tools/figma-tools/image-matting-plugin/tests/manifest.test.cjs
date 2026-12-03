const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { manifest, pluginRoot, builtPath } = require('./built-plugin.cjs');

test('canonical manifest exposes 图片抠图 with its own plugin ID', () => {
  assert.equal(manifest.name, '图片抠图');
  assert.equal(manifest.id, 'figma-project-assets-image-matting');
  assert.deepEqual(manifest.networkAccess, { allowedDomains: ['none'] });
  assert.deepEqual(manifest.editorType, ['figma']);
  assert.equal(manifest.documentAccess, 'dynamic-page');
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
