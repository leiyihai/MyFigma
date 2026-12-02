const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { builtPath } = require('../built-plugin.cjs');

for (const origin of ['https://www.figma.com', 'https://untrusted.example']) {
  const trusted = origin === 'https://www.figma.com';
  test(trusted ? 'nested Figma panel sends both image and component requests with keyboard-adjusted margins'
    : 'nested panel ignores selection and settings from an untrusted ancestor', async ({ page }) => {
    await page.route(origin + '/acceptance-ui.html', async route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: await readFile(builtPath('ui'), 'utf8') }));
    await page.route(origin + '/acceptance-bridge.html', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body:
        `<iframe title="preview" sandbox="allow-scripts" src="${origin}/acceptance-ui.html" style="width:360px;height:740px"></iframe>
        <script>addEventListener('message', e => {
          if (e.source === frames[0] && e.data?.pluginMessage) parent.postMessage(e.data, '*');
        });</script>` }));
    const host = origin + '/nine-slice-message-acceptance';
    await page.route(host, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      `<iframe title="bridge" src="${origin}/acceptance-bridge.html" style="width:400px;height:800px"></iframe>
      <script>
        window.generationRequests = [];
        addEventListener('message', e => {
          const m = e.data?.pluginMessage;
          if (e.source === frames[0] && ['generate-compact-component', 'generate-compact-image'].includes(m?.type)) {
            window.generationRequests.push({ type: m.type, sourceId: m.sourceId, margins: m.margins });
          }
        });
      </script>` }));
    await page.goto(host);
    const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
    await expect(ui.locator('#top')).toHaveValue('0');
    await page.evaluate(() => {
      frames[0].frames[0].postMessage({ pluginMessage: { type: 'init-settings', settings: {
        top: 12.5, bottom: 10, left: 10, right: 10, all: 0,
        overlap: false, keepOriginal: true, batchMode: false, lang: 'zh'
      } } }, '*');
    });
    await expect(ui.locator('#top')).toHaveValue(trusted ? '12.5' : '0');
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 100; canvas.height = 80;
      const ctx = canvas.getContext('2d');
      ctx.fillRect(0, 0, 100, 80);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      frames[0].frames[0].postMessage({ pluginMessage: { type: 'update-preview',
        bytes: new Uint8Array(await blob.arrayBuffer()), width: 100, height: 80,
        plainImage: { id: 'panel-art', name: '面板底图', width: 100, height: 80, scaleMode: 'FILL' }
      } }, '*');
    });
    if (!trusted) {
      await expect(ui.locator('#top')).toHaveValue('0');
      await expect(ui.locator('#preview-img')).toBeHidden();
      return;
    }

    await expect(ui.locator('#preview-img')).toBeVisible();
    await expect(ui.locator('#empty-hint')).toBeHidden();
    const top = ui.getByRole('spinbutton', { name: '上', exact: true });
    await top.fill('7.5');
    await top.press('ArrowUp');
    await expect(top).toHaveValue('8.5');
    await ui.getByRole('spinbutton', { name: '左', exact: true }).fill('3');
    // Click in the script-only sandbox: an HTML form submit would be blocked here.
    await ui.getByRole('button', { name: '生成九宫格组件', exact: true }).click();
    await ui.getByRole('button', { name: '生成九宫格图片', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.generationRequests)).toEqual([
      { type: 'generate-compact-component', sourceId: 'panel-art', margins: { top: 9, bottom: 0, left: 3, right: 0 } },
      { type: 'generate-compact-image', sourceId: 'panel-art', margins: { top: 9, bottom: 0, left: 3, right: 0 } }
    ]);
  });
}
