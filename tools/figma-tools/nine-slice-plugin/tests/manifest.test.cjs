const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { manifest, pluginRoot, builtPath } = require('./built-plugin.cjs');

test('canonical manifest exposes Power-Slice without changing the plugin ID', () => {
  assert.equal(manifest.name, 'Power-Slice');
  assert.equal(manifest.id, 'figma-project-assets-nine-slice');
});

test('canonical manifest points at built main and UI files', () => {
  for (const field of ['main', 'ui']) {
    const target = builtPath(field);
    assert.ok(target.startsWith(pluginRoot + path.sep), field + ' must stay inside the plugin');
    assert.ok(existsSync(target), field + ' target does not exist; run npm run build first: ' + manifest[field]);
  }
  assert.equal(manifest.main, 'dist/code-v5.js');
  assert.equal(manifest.ui, 'dist/ui-v5.html');
});
