// Optional acceptance loop: node tests/compare-real-exports.cjs <export.html> <reference-dir> <output-dir>
// Reference directory: 1280x720.html, 1680x720.html, 1280x960.html.
// Uses browser DOM, never regex parsing of nested HTML. Copies may have different node IDs.
const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');

async function capture(page, file, ratio, imagePath) {
  await page.goto(pathToFileURL(path.resolve(file)).href);
  await page.evaluate(() => document.fonts.ready);
  if (ratio) await page.locator(`[data-ratio="${ratio}"]`).click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const data = await page.locator('.stage').evaluate(stage => {
    const origin = stage.getBoundingClientRect();
    const scale = origin.width / stage.offsetWidth;
    return {
      size: [stage.offsetWidth, stage.offsetHeight],
      nodes: [...stage.querySelectorAll('[data-node-id]')].map(node => {
        const rect = node.getBoundingClientRect();
        return {
          name: node.dataset.layer,
          // Structural paths validate parentage too; IDs legitimately change when copying frames.
          treePath: (() => {
            const parts = [];
            for (let current = node; current !== stage; current = current.parentElement) {
              parts.unshift([...current.parentElement.children].filter(n => n.hasAttribute('data-node-id')).indexOf(current));
            }
            return parts.join('/');
          })(),
          rect: [(rect.left - origin.left) / scale, (rect.top - origin.top) / scale,
            rect.width / scale, rect.height / scale]
        };
      })
    };
  });
  await page.locator('.stage').screenshot({ path: imagePath });
  return data;
}

async function main() {
  const [file, references, output] = process.argv.slice(2);
  assert.ok(file && references && output, 'Expected: <export.html> <reference-dir> <output-dir>');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const reports = [];
  try {
    const page = await browser.newPage({ viewport: { width: 2000, height: 1400 } });
    for (const [ratio, width, height] of [[null, 1280, 720], ['21:9', 1680, 720], ['4:3', 1280, 960]]) {
      const size = `${width}x${height}`;
      const reference = await capture(page, path.join(references, `${size}.html`), null, path.join(output, `reference-${size}.png`));
      const actual = await capture(page, file, ratio, path.join(output, `actual-${size}.png`));
      assert.deepEqual(actual.size, [width, height]);
      assert.equal(actual.nodes.length, reference.nodes.length, 'Different trees must not produce a false pass');
      assert.ok(actual.nodes.length > 0, 'Empty comparison is not acceptance');
      const differences = [];
      actual.nodes.forEach((node, index) => {
        const expected = reference.nodes[index];
        assert.equal(node.name, expected.name, `Layer order mismatch at ${index}`);
        assert.equal(node.treePath, expected.treePath, `Parentage mismatch at ${index}`);
        const delta = node.rect.map((value, axis) => value - expected.rect[axis]);
        // Include collapsed layers: filtering on actual visibility would hide the flipped-decoration bug.
        if (delta.some(value => Math.abs(value) > 0.2)) differences.push({ name: node.name, treePath: node.treePath, delta });
      });
      reports.push({ size, compared: actual.nodes.length, differences });
      console.log(`${size}: compared ${actual.nodes.length}, geometry differences ${differences.length}`);
    }
    await fs.writeFile(path.join(output, 'comparison.json'), JSON.stringify(reports, null, 2));
    assert.ok(reports.every(report => report.differences.length === 0), 'Real UI differs from acceptance references');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
