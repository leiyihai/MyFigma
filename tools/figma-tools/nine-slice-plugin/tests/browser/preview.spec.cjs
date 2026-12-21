const { test, expect } = require('@playwright/test');
const { openBuiltPreview } = require('../built-plugin.cjs');

async function openPreview(page, batchMode = false) {
  await openBuiltPreview(page);
  await page.evaluate(async batchMode => {
    const send = msg => window.postMessage({ pluginMessage: msg }, '*');
    const canvas = document.createElement('canvas');
    canvas.width = 100; canvas.height = 80;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f80'; ctx.fillRect(0, 0, 100, 80);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const preview = {
      type: 'update-preview', bytes: new Uint8Array(await blob.arrayBuffer()), width: 100, height: 80,
      batchAvailable: true,
      plainImage: { id: 'layer-1', name: '测试图片', width: 100, height: 80 }
    };
    window.addEventListener('message', ({ data }) => {
      if (data?.pluginMessage?.type === 'batch-mode')
        send({ ...preview, batch: data.pluginMessage.enabled ? { token: 1, count: 2 } : undefined });
    });
    send({ type: 'init-settings', settings: {
      top: 10, bottom: 10, left: 10, right: 10, all: 10,
      overlap: true, keepOriginal: true, batchMode, lang: 'zh'
    } });
    if (!batchMode) send(preview);
  }, batchMode);
  await expect(page.locator('#preview-img')).toBeVisible();
  await page.locator('#preview-img').evaluate(img => img.decode());
  // Wait for the real fit-to-view transition, not a synthetic event dispatch.
  await page.waitForTimeout(150);
}

test('preview controls describe their action and batch state leaves empty-selection guidance visible', async ({ page }) => {
  await openPreview(page, true);
  for (const button of await page.locator('button').all()) {
    await expect(button).toHaveAttribute('title', /.+/);
  }
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', batch: { token: 2, count: 0 }, bytes: null
  } }, '*'));
  await expect(page.locator('#empty-hint')).toBeVisible();
  await expect(page.locator('#preview-tools')).toBeHidden();
  await expect(page.locator('#preview-name')).toBeEmpty();
  await expect(page.locator('#status-line')).toHaveText('已选 0 项');
  await expect(page.locator('#status-detail')).toBeHidden();
  await page.locator('#status-line').hover();
  await expect(page.locator('#batch-mode-status')).toBeVisible();
  await expect(page.locator('#edit-status')).toContainText('已选 0');
});

test('the compact preview keeps long names left and zoom tools at the bottom right', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 620 });
  await openPreview(page);
  const longName = 'img_schedule_title_variant_'.repeat(6);
  await page.evaluate(async name => {
    const bytes = new Uint8Array(await (await fetch(document.querySelector('#preview-img').src)).arrayBuffer());
    window.postMessage({ pluginMessage: {
      type: 'update-preview', bytes, width: 100, height: 80,
      plainImage: { id: 'long-name', name, width: 100, height: 80 }
    } }, '*');
  }, longName);
  const name = page.locator('#preview-name');
  await expect(name).toHaveText(longName);
  await expect(name).toHaveAttribute('title', longName);
  expect(await name.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const canvas = await page.locator('#canvas-container').boundingBox();
  const nameBox = await name.boundingBox();
  const tools = await page.locator('#preview-tools').boundingBox();
  expect(canvas.height).toBeLessThanOrEqual(245);
  expect(nameBox.x + nameBox.width).toBeLessThan(tools.x);
  expect(tools.y).toBeGreaterThan(canvas.y + canvas.height - 40);
  expect(tools.y + tools.height).toBeLessThan(canvas.y + canvas.height);
  expect(tools.x + tools.width).toBeLessThan(canvas.x + canvas.width);
  await expect(page.locator('#edit-status')).toBeHidden();

  const zoomText = page.locator('#zoom-txt');
  const previousZoom = await zoomText.textContent();
  const zoomBox = await zoomText.boundingBox();
  await page.mouse.move(zoomBox.x + zoomBox.width / 2, zoomBox.y + zoomBox.height / 2);
  await page.mouse.wheel(0, -100);
  await expect(zoomText).not.toHaveText(previousZoom);
});

test('user can zoom, pan, reset and set margins while batch and source deletion stay unavailable', async ({ page }) => {
  await openPreview(page);
  const image = page.locator('#preview-img');
  const fitted = await image.boundingBox();
  await page.locator('button[onclick="changeZoom(0.1)"]').click();
  await expect.poll(async () => (await image.boundingBox()).width).toBeGreaterThan(fitted.width + 5);
  await page.locator('button[onclick="changeZoom(-0.1)"]').click();
  await expect.poll(async () => Math.abs((await image.boundingBox()).width - fitted.width)).toBeLessThan(1);
  await page.locator('#btn-pan').click();
  await page.mouse.move(fitted.x + fitted.width / 2, fitted.y + fitted.height / 2);
  await page.mouse.down();
  await page.mouse.move(fitted.x + fitted.width / 2 + 20, fitted.y + fitted.height / 2 + 10);
  await page.mouse.up();
  await expect.poll(async () => (await image.boundingBox()).x).toBeCloseTo(fitted.x + 20, 0);
  await page.locator('button[onclick="resetView()"]').click();
  await expect.poll(async () => (await image.boundingBox()).x).toBeCloseTo(fitted.x, 0);
  await page.locator('#all').fill('12.5');
  for (const side of ['top', 'bottom', 'left', 'right']) await expect(page.locator(`#${side}`)).toHaveValue('12.5');
  await page.locator('#right').fill('7');
  await expect(page.locator('#all')).toHaveValue('');
  // In single mode the two compact actions always keep the source.
  await expect(page.locator('#compact-btn')).toBeVisible();
  await expect(page.locator('#compact-btn')).toHaveText('生成九宫格图片');
  await expect(page.locator('#main-btn')).toHaveText('生成九宫格组件');
  await expect(page.locator('#main-btn')).toBeEnabled();
  // Do not enter batch mode automatically, and force compact overlap off.
  await expect(page.locator('#batchMode')).toBeEnabled();
  await expect(page.locator('#batchMode')).not.toBeChecked();
  await expect(page.locator('#deleteOriginal')).toBeHidden();
  // Compact actions always keep the source and do not offer deletion.
  await expect(page.locator('#deleteOriginal')).toBeHidden();
  await expect(page.locator('#overlap')).toBeDisabled();
  await expect(page.locator('#overlap')).not.toBeChecked();
  await expect(page.locator('.help-wrap').nth(1).locator('.tooltip')).toContainText(/0.5px 重叠|关闭消除缝隙/);
  await expect(page.locator('#locate-btn')).toBeHidden();
});

test('compact image and component actions send analysed pixels, size, margins and source id', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => {
    window.compactMessages = [];
    window.legacyGenerateMessages = [];
    window.addEventListener('message', e => {
      const message = e.data?.pluginMessage;
      if (!message) return;
      if (message.type === 'generate') window.legacyGenerateMessages.push(message);
      if (message.type === 'generate-compact-image' || message.type === 'generate-compact-component') {
        window.compactMessages.push({
          type: message.type, width: message.width, height: message.height,
          margins: message.margins, overlap: message.overlap, sourceId: message.sourceId,
          length: message.bytes.length, signature: [...message.bytes.slice(0, 4)]
        });
      }
    });
  });

  // The new plain layer starts at zero; set the margins explicitly for this
  // compact fixture.
  for (const side of ['top', 'bottom', 'left', 'right']) await page.locator('#' + side).fill('10');
  await page.locator('#compact-btn').click();
  await expect.poll(() => page.evaluate(() => window.compactMessages.length)).toBe(1);
  let request = await page.evaluate(() => window.compactMessages[0]);
  // A solid 100x80 image with 10px margins collapses both stretchable axes.
  expect(request.type).toBe('generate-compact-image');
  expect([request.width, request.height]).toEqual([21, 21]);
  expect(request.margins).toEqual({ left: 10, top: 10, right: 10, bottom: 10 });
  expect(request.sourceId).toBe('layer-1');
  expect(request.overlap).toBe(false);
  expect(request.signature).toEqual([137, 80, 78, 71]);
  expect(request.length).toBeGreaterThan(8);

  await page.locator('#main-btn').click();
  await expect.poll(() => page.evaluate(() => window.compactMessages.length)).toBe(2);
  request = await page.evaluate(() => window.compactMessages[1]);
  expect(request.type).toBe('generate-compact-component');
  expect([request.width, request.height]).toEqual([21, 21]);
  expect(request.margins).toEqual({ left: 10, top: 10, right: 10, bottom: 10 });
  expect(request.sourceId).toBe('layer-1');
  expect(request.signature).toEqual([137, 80, 78, 71]);
  expect(await page.evaluate(() => window.legacyGenerateMessages)).toEqual([]);
});

test('invalid margins keep the compact actions available and explain the failure', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => {
    window.compactMessages = [];
    window.addEventListener('message', e => {
      const message = e.data?.pluginMessage;
      if (message?.type === 'generate-compact-image') window.compactMessages.push(message);
    });
  });
  // 100 is not smaller than the 100px source width.
  await page.locator('#left').fill('100');
  await page.locator('#compact-btn').click();
  const error = page.locator('.footer #edit-status');
  await expect(page.locator('#status-line')).toHaveClass(/error/);
  await expect(page.locator('#status-line')).toContainText(/边距/);
  await page.locator('#status-line').focus();
  await expect(error).toBeVisible();
  await expect(error).toContainText(/且左右之和/);
  await expect(page.locator('#preview-name')).toHaveText('测试图片');
  expect(await page.evaluate(() => window.compactMessages)).toEqual([]);
  await expect(page.locator('#compact-btn')).toBeVisible();
  await expect(page.locator('#compact-btn')).toBeEnabled();
});

test('unreadable images and non-image selections disable both compact actions', async ({ page }) => {
  await openPreview(page);
  for (const [reason, text] of [
    ['image-unreadable', /无法读取/],
    ['not-image', /不是普通图片图层/]
  ]) {
    await page.evaluate(reason => window.postMessage({ pluginMessage: {
      type: 'update-preview', bytes: null, edit: null, unsupported: reason
    } }, '*'), reason);
    await expect(page.locator('#edit-status')).toContainText(text);
    await expect(page.locator('#compact-btn')).toBeHidden();
    await expect(page.locator('#main-btn')).toBeDisabled();
    await expect(page.locator('#main-btn')).toBeHidden();
  }
});

test('fractional margins are rounded once, then reused by the request and the panel', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => {
    window.compactMessages = [];
    window.addEventListener('message', e => {
      const message = e.data?.pluginMessage;
      if (message?.type === 'generate-compact-image') window.compactMessages.push({
        width: message.width, height: message.height, margins: message.margins, overlap: message.overlap });
    });
  });
  await page.locator('#all').fill('12.5');
  // A stale checked state must never turn the seam overlap on for compact output.
  await page.evaluate(() => { document.getElementById('overlap').checked = true; });
  await page.locator('#compact-btn').click();
  await expect.poll(() => page.evaluate(() => window.compactMessages.length)).toBe(1);
  const request = await page.evaluate(() => window.compactMessages[0]);
  // 100x80 source with 13px margins: 100 - 26 = 74 and 80 - 26 = 54, both solid,
  // so each axis collapses to 1px and the output is 27x27.
  expect(request.margins).toEqual({ left: 13, top: 13, right: 13, bottom: 13 });
  expect([request.width, request.height]).toEqual([27, 27]);
  expect(request.overlap).toBe(false);
  // The panel shows the same integers it just used, so the next edit cannot
  // drift from the pixels that were sliced.
  for (const side of ['top', 'bottom', 'left', 'right']) {
    await expect(page.locator('#' + side)).toHaveValue('13');
    await expect.poll(async () => page.locator('#g-' + side).evaluate((guide, side) => {
      const image = document.getElementById('preview-img').getBoundingClientRect();
      const line = guide.getBoundingClientRect();
      const scale = image.width / 100;
      if (side === 'top') return (line.y + line.height / 2 - image.y) / scale;
      if (side === 'bottom') return (image.bottom - line.y - line.height / 2) / scale;
      if (side === 'left') return (line.x + line.width / 2 - image.x) / scale;
      return (image.right - line.x - line.width / 2) / scale;
    }, side)).toBeCloseTo(13, 1);
  }
  // The All shortcut now shows the same rounded value as the four sides.
  await expect(page.locator('#all')).toHaveValue('13');
});

test('a plain image layer is FILL-cropped to its visible pixels before compacting', async ({ page }) => {
  await openBuiltPreview(page);
  await page.evaluate(async () => {
    window.postMessage({ pluginMessage: { type: 'init-settings', settings: {
      top: 0, bottom: 0, left: 0, right: 0, all: 0,
      overlap: false, keepOriginal: false, batchMode: false, lang: 'zh'
    } } }, '*');
    // 100x200 natural pixels shown in a 100x80 layer. FILL covers the layer by
    // keeping rows 60-140, so the 20px magenta band at the top disappears;
    // stretching would keep it as the top 8 rows.
    const canvas = document.createElement('canvas');
    canvas.width = 100; canvas.height = 200;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#00f'; ctx.fillRect(0, 0, 100, 200);
    ctx.fillStyle = '#f0f'; ctx.fillRect(0, 0, 100, 20);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    window.postMessage({ pluginMessage: { type: 'update-preview',
      bytes: new Uint8Array(await blob.arrayBuffer()), width: 100, height: 80,
      plainImage: { id: 'layer-fill', name: '裁切图片', width: 100, height: 80, scaleMode: 'FILL' } } }, '*');
  });
  await expect(page.locator('#preview-img')).toBeVisible();
  await page.locator('#preview-img').evaluate(img => img.decode());
  await page.waitForTimeout(150);
  // The preview shows what the layer shows, not a stretched image.
  await expect(page.locator('#preview-img')).toHaveCSS('object-fit', 'cover');
  await page.evaluate(() => {
    window.compactMessages = [];
    window.addEventListener('message', e => {
      const message = e.data?.pluginMessage;
      if (message?.type === 'generate-compact-image') window.compactMessages.push(message);
    });
  });
  // Give this fixture real margins so both stretchable axes are compacted;
  // zero/zero margins intentionally preserve the axis now.
  for (const side of ['top', 'bottom', 'left', 'right']) await page.locator('#' + side).fill('10');
  await page.locator('#compact-btn').click();
  await expect.poll(() => page.evaluate(() => window.compactMessages.length)).toBe(1);
  const sampled = await page.evaluate(async () => {
    const message = window.compactMessages[0];
    const bitmap = await createImageBitmap(new Blob([message.bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return { width: bitmap.width, height: bitmap.height, pixel: [...ctx.getImageData(0, 0, 1, 1).data] };
  });
  // Every visible pixel is blue, so both axes collapse to 1px plus the 10px
  // margins. A stretch would keep the magenta band instead.
  expect([sampled.width, sampled.height]).toEqual([21, 21]);
  expect(sampled.pixel).toEqual([0, 0, 255, 255]);
});

test('the short window keeps actions and the bottom status in view without a large gap', async ({ page }) => {
  for (const batchMode of [false, true]) {
    await openPreview(page, batchMode);
    const actions = page.locator('.actions');
    const footer = page.locator('.footer');
    await expect(actions).toBeInViewport({ ratio: 1 });
    await expect(footer).toBeInViewport({ ratio: 1 });
    const actionBox = await actions.boundingBox();
    expect((await footer.boundingBox()).y - actionBox.y - actionBox.height).toBeLessThan(80);
  }
});

test('original batch restores legacy gap settings and explains deletion, while compact output hides those controls', async ({ page }) => {
  await openPreview(page, true);
  await expect(page.locator('#batchMode')).toBeChecked();
  await expect(page.locator('#status-line')).toHaveText('已选 2 项');
  await expect(page.locator('.footer #edit-status')).toContainText('已选 2');
  await expect(page.locator('.footer #edit-status')).toContainText('绿线参考：测试图片');
  await expect(page.locator('#preview-name')).toHaveText('测试图片');
  await expect(page.locator('#delete-original-options')).toBeHidden();
  await expect(page.locator('#overlap-row')).toBeHidden();
  await expect(page.locator('#compact-btn')).toBeVisible();
  await expect(page.locator('#batch-warning')).toBeHidden();
  await page.getByRole('radio', { name: '原图直出' }).check();
  // 原图直出 keeps the selected layer's box and stretches the raw image inside
  // it, so the guides stay in the coordinates the designer marked.
  await expect(page.locator('#preview-img')).toHaveCSS('width', '100px');
  await expect(page.locator('#preview-img')).toHaveCSS('object-fit', 'fill');
  await expect(page.locator('#compact-btn')).toBeHidden();
  await expect(page.locator('#deleteOriginal')).not.toBeChecked();
  await expect(page.locator('#overlap')).toBeChecked();
  await page.locator('#delete-original-options label.switch').click();
  await expect(page.locator('#batch-warning')).toContainText('仅整批成功才删除');
  await expect(page.locator('#batch-warning')).toContainText('Auto Layout');
  await page.evaluate(() => {
    window.batchStarts = [];
    window.addEventListener('message', ({ data }) => {
      const msg = data?.pluginMessage;
      if (msg?.type !== 'batch-start') return;
      window.batchStarts.push(msg);
      window.postMessage({ pluginMessage: {
        type: 'batch-result', token: msg.token, success: 1, skipped: 1, failed: 0,
        issues: [{ name: '说明图层', reason: 'unsupported', status: 'skipped' }],
        reasons: { unsupported: ['不是普通图片', 'Not an image'] }
      } }, '*');
    });
  });
  await page.locator('#main-btn').click();
  const summary = page.locator('#status-line');
  await expect(summary).toHaveText('成功 1 · 跳过 1 · 失败 0');
  await expect(page.locator('#status-detail')).toBeHidden();
  await summary.hover();
  await expect(page.getByRole('status')).toContainText('说明图层：不是普通图片');
  await page.keyboard.press('Escape');
  await expect(page.locator('#status-detail')).toBeHidden();
  expect(await page.evaluate(() => window.batchStarts)).toEqual([{
    type: 'batch-start', token: 1, mode: 'original', output: 'component',
    margins: { left: 0, right: 0, top: 0, bottom: 0 }, deleteOriginal: true, overlap: true
  }]);
  await page.locator('.row:has(#batchMode) label.switch').click();
  await expect(page.locator('.footer #batch-mode-status')).toBeHidden();
  await expect(page.locator('#deleteOriginal')).toBeHidden();
  await expect(page.locator('#overlap')).not.toBeChecked();
});

test('selecting an existing component enters update mode with its margins', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: { margins: { left: 20, right: 8, top: 10, bottom: 12 }, overlap: false, target: 'component', name: '已有底板' }
  } }, '*'));
  await expect(page.locator('#main-btn')).toHaveText('更新九宫格组件');
  await expect(page.locator('#compact-btn')).toBeHidden();
  await expect(page.getByRole('radiogroup', { name: '处理方式' })).toBeHidden();
  await expect(page.locator('#edit-status')).toContainText('已有底板');
  await expect(page.locator('#left')).toHaveValue('20');
  await expect(page.locator('#top')).toHaveValue('10');
  await expect(page.locator('#all')).toHaveValue('');
  await expect(page.locator('#batchMode')).toBeDisabled();
  await expect(page.locator('#deleteOriginal')).toBeHidden();

  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: { margins: { left: 20, right: 8, top: 10, bottom: 12 }, overlap: false, target: 'instance', name: '底板实例', editable: false }
  } }, '*'));
  await expect(page.locator('#main-btn')).toBeDisabled();
  await expect(page.locator('#main-btn')).toHaveText('请选中主组件后编辑');
  await expect(page.locator('#edit-status')).toContainText('请定位主组件');
});

test('a resized component previews and drags margins in original image pixels', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#4a8'; ctx.fillRect(0, 0, 256, 256);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    // This is what the main thread sends for an 858×769 component whose record
    // still keeps 256×256 original image pixels.
    window.postMessage({ pluginMessage: { type: 'update-preview',
      bytes: new Uint8Array(await blob.arrayBuffer()), width: 256, height: 256,
      edit: {
        margins: { left: 60, right: 40, top: 50, bottom: 80 }, overlap: false,
        target: 'component', name: '放大底板', editable: true,
        imageSize: { width: 256, height: 256 }
      }
    } }, '*');
  });
  await page.locator('#preview-img').evaluate(img => img.decode());
  await page.waitForTimeout(150);
  for (const side of ['top', 'bottom', 'left', 'right']) {
    await expect(page.locator(`#${side}`)).toHaveValue(String({ top: 50, bottom: 80, left: 60, right: 40 }[side]));
  }
  const image = await page.locator('#preview-img').boundingBox();
  expect(Math.abs(image.width - image.height)).toBeLessThan(1);
  for (const side of ['top', 'bottom', 'left', 'right']) {
    await expect.poll(async () => page.locator(`#g-${side}`).evaluate((guide, { side, size }) => {
      const preview = document.getElementById('preview-img').getBoundingClientRect();
      const line = guide.getBoundingClientRect();
      const scale = preview.width / size;
      if (side === 'top') return (line.y + line.height / 2 - preview.y) / scale;
      if (side === 'bottom') return (preview.bottom - line.y - line.height / 2) / scale;
      if (side === 'left') return (line.x + line.width / 2 - preview.x) / scale;
      return (preview.right - line.x - line.width / 2) / scale;
    }, { side, size: 256 })).toBeCloseTo({ top: 50, bottom: 80, left: 60, right: 40 }[side], 1);
  }

  const scale = image.width / 256;
  await page.mouse.move(image.x + 60 * scale, image.y + 128 * scale);
  await page.mouse.down();
  await page.mouse.move(image.x + 70.5 * scale, image.y + 128 * scale, { steps: 5 });
  await page.mouse.up();
  const dragged = Number(await page.locator('#left').inputValue());
  expect(dragged).toBeGreaterThanOrEqual(69);
  expect(dragged).toBeLessThanOrEqual(71);
  // The old canvas coordinate (about 405 for a 858-wide component) must never
  // appear in the image-pixel input or guide space.
  expect(dragged).toBeLessThanOrEqual(256);
});

test('help tooltip stays inside the narrow plugin viewport', async ({ page }) => {
  await openPreview(page);
  const help = page.locator('.help-icon').first();
  await help.hover();
  const tooltip = page.locator('.help-wrap').first().locator('.tooltip');
  await expect(tooltip).toBeVisible();
  const bounds = await tooltip.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight };
  });
  expect(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= bounds.width && bounds.bottom <= bounds.height).toBe(true);
});

test('arrow keys move fractional margins and their guides by one pixel, stopping at zero', async ({ page }) => {
  await openPreview(page);
  const left = page.locator('#left');
  const leftGuide = () => page.locator('#g-left .guide-visual').evaluate(line => {
    const image = document.getElementById('preview-img').getBoundingClientRect();
    const guide = line.getBoundingClientRect();
    return (guide.x + guide.width / 2 - image.x) / (image.width / 100);
  });
  await left.fill('2.5');
  await expect.poll(leftGuide).toBeCloseTo(2.5, 1);
  await left.press('ArrowUp');
  await expect(left).toHaveValue('3.5');
  await expect.poll(leftGuide).toBeCloseTo(3.5, 1);
  await left.press('ArrowDown');
  await expect(left).toHaveValue('2.5');
  await expect.poll(leftGuide).toBeCloseTo(2.5, 1);

  const all = page.locator('#all');
  await all.fill('0.5');
  await all.press('ArrowDown');
  await expect(all).toHaveValue('0');
  await all.press('ArrowDown');
  await expect(all).toHaveValue('0');
  await expect.poll(leftGuide).toBeCloseTo(0, 1);
  await all.press('ArrowUp');
  for (const side of ['top', 'bottom', 'left', 'right']) {
    await expect(page.locator(`#${side}`)).toHaveValue('1');
  }
  await expect.poll(leftGuide).toBeCloseTo(1, 1);

  // Direct input may temporarily be invalid; a keyboard step still floors at zero.
  await left.fill('-2');
  await left.press('ArrowDown');
  await expect(left).toHaveValue('0');
  await expect.poll(leftGuide).toBeCloseTo(0, 1);
});

test('mixed side margins keep the unified field empty and safe to step', async ({ page }) => {
  await openPreview(page);
  const all = page.locator('#all');
  await all.fill('10');
  await expect(all).toHaveValue('10');
  await page.locator('#left').fill('3');
  await expect(all).toHaveValue('');
  await all.focus();
  await all.press('ArrowDown');
  await all.press('ArrowUp');
  await expect(all).toHaveValue('');
  for (const [side, value] of [['top', '10'], ['bottom', '10'], ['left', '3'], ['right', '10']]) {
    await expect(page.locator('#' + side)).toHaveValue(value);
  }
});

test('light and dark themes stay legible and leave room for margin fields', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 620 });
  await openPreview(page);
  await page.locator('#lang-menu').click();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  const measure = () => page.evaluate(() => {
    const parse = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const luminance = rgb => rgb.map(value => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const contrast = (a, b) => {
      const [light, dark] = [luminance(parse(a)), luminance(parse(b))].sort((x, y) => y - x);
      return (light + 0.05) / (dark + 0.05);
    };
    const label = document.querySelector('label[for="left"], .margin-panel label');
    const styles = getComputedStyle(label);
    const background = getComputedStyle(document.body).backgroundColor;
    const bounds = id => document.getElementById(id).getBoundingClientRect();
    const field = bounds('left');
    const allStyle = getComputedStyle(document.getElementById('all'));
    const primaryStyle = getComputedStyle(document.getElementById('main-btn'));
    return {
      labelContrast: contrast(styles.color, background),
      textContrast: contrast(allStyle.color, allStyle.backgroundColor),
      primaryContrast: contrast(primaryStyle.color, primaryStyle.backgroundColor),
      field: { width: field.width, height: field.height },
      aligned: bounds('top').left === field.left && bounds('bottom').left === bounds('right').left,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
    };
  });
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('figma-dark', dark), dark);
    const result = await measure();
    expect(result.labelContrast).toBeGreaterThanOrEqual(4.5);
    expect(result.textContrast).toBeGreaterThanOrEqual(4.5);
    expect(result.primaryContrast).toBeGreaterThanOrEqual(4.5);
    expect(result.field.width).toBeGreaterThanOrEqual(76);
    expect(result.field.height).toBeGreaterThanOrEqual(32);
    expect(result.aligned).toBe(true);
    expect(result.overflow).toBe(false);
    await expect(page.locator('#main-btn')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#compact-btn')).toBeInViewport({ ratio: 1 });
  }
});

test('fractional margins put every visible guide at the submitted slice boundary', async ({ page }) => {
  await openPreview(page);
  await page.locator('#all').fill('12.5');
  for (const side of ['top', 'bottom', 'left', 'right']) {
    await expect.poll(async () => page.locator('#g-' + side).evaluate((guide, side) => {
      const image = document.getElementById('preview-img').getBoundingClientRect();
      const line = guide.getBoundingClientRect();
      const scale = image.width / 100;
      if(side === 'top')return (line.y + line.height / 2 - image.y) / scale;
      if(side === 'bottom')return (image.bottom - line.y - line.height / 2) / scale;
      if(side === 'left')return (line.x + line.width / 2 - image.x) / scale;
      return (image.right - line.x - line.width / 2) / scale;
    }, side)).toBeCloseTo(12.5, 1);
  }
});

test('late startup preferences cannot overwrite the selected image margins', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch(document.querySelector('#preview-img').src)).arrayBuffer());
    const send = msg => window.postMessage({ pluginMessage: msg }, '*');
    send({ type: 'update-preview', bytes, width: 197, height: 64,
      plainImage: { id: 'tab', name: '通用TAB', width: 197, height: 64 } });
    send({ type: 'init-settings', settings: {
      top: 69, bottom: 73, left: 9, right: 80, batchMode: false, overlap: true, lang: 'en'
    } });
  });
  await expect(page.locator('#preview-name')).toHaveText('通用TAB');
  await expect(page.locator('#current-lang-code')).toHaveText('EN');
  for (const side of ['top', 'bottom', 'left', 'right', 'all']) {
    await expect(page.locator('#' + side)).toHaveValue('0');
  }
});

test('dragging past an opposing guide leaves a one-pixel stretchable band', async ({ page }) => {
  await openPreview(page);
  await page.locator('#all').fill('10');
  const image = await page.locator('#preview-img').boundingBox();
  const scale = image.width / 100;
  for (const [side, opposite, startX, startY, endX, endY, limit] of [
    ['bottom', 'top', 50, 70, 50, -5, '69'],
    ['right', 'left', 90, 40, -5, 40, '89']
  ]) {
    await page.mouse.move(image.x + startX * scale, image.y + startY * scale);
    await page.mouse.down();
    await page.mouse.move(image.x + endX * scale, image.y + endY * scale);
    await page.mouse.up();
    await expect(page.locator('#' + side)).toHaveValue(limit);
    await expect(page.locator('#' + opposite)).toHaveValue('10');
  }
});

test('a small selected image keeps the top guide draggable at fit-to-view zoom', async ({ page }) => {
  await openPreview(page);
  await page.locator('#all').fill('0');
  await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch(document.querySelector('#preview-img').src)).arrayBuffer());
    window.postMessage({ pluginMessage: { type: 'update-preview', bytes, width: 16, height: 16 } }, '*');
  });
  await page.waitForTimeout(150);
  const image = await page.locator('#preview-img').boundingBox();
  await page.mouse.move(image.x + image.width / 2, image.y);
  await page.mouse.down();
  await page.mouse.move(image.x + image.width / 2, image.y + image.height / 8, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#top')).toHaveValue('2');
  await expect(page.locator('#right')).toHaveValue('0');
  const guide = page.locator('#g-top .guide-visual');
  // A scaled glow used to make short guide lines look several pixels thick.
  await expect(guide).toHaveCSS('box-shadow', 'none');
  expect((await guide.boundingBox()).height).toBeLessThan(2);
});

for (const batchMode of [false, true]) {
  test(`selected image allows dragging all four margins (batch=${batchMode})`, async ({ page }) => {
    await openPreview(page, batchMode);
    // New layers start at zero; establish the 10px starting guides for this
    // drag fixture explicitly.
    for (const side of ['top', 'bottom', 'left', 'right']) await page.locator('#' + side).fill('10');
    const image = await page.locator('#preview-img').boundingBox();
    const scale = image.width / 100;
    for (const [side, startX, startY, endX, endY] of [
      ['top', 50, 10, 50, 20], ['bottom', 50, 70, 50, 60],
      ['left', 10, 40, 20, 40], ['right', 90, 40, 80, 40]
    ]) {
      await page.mouse.move(image.x + startX * scale, image.y + startY * scale);
      await page.mouse.down();
      await page.mouse.move(image.x + endX * scale, image.y + endY * scale, { steps: 5 });
      await page.mouse.up();
      await expect(page.locator(`#${side}`)).toHaveValue('20');
    }
  });
}

test('editing a component exposes no project or restore controls', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: {
      margins: { left: 10, right: 10, top: 10, bottom: 10 }, overlap: false,
      target: 'component', targetId: 'existing', name: '已有底板', editable: true,
      override: true, project: { left: 6, right: 6, top: 6, bottom: 6 }
    }
  } }, '*'));
  await expect(page.locator('#main-btn')).toHaveText('更新九宫格组件');
  await expect(page.locator('#restore-btn')).toHaveCount(0);
  await expect(page.locator('#edit-status')).not.toContainText(/人工边距|项目参数/);
  await expect(page.locator('#main-btn')).not.toHaveAttribute('title', /人工边距|项目参数/);
});

test('a plain image main component offers a manual 9-slice upgrade without project or source affordances', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: {
      margins: { left: 0, right: 0, top: 0, bottom: 0 }, overlap: false, target: 'upgrade',
      name: '底板/普通底板', editable: true, imageSize: { width: 64, height: 40 }
    }
  } }, '*'));
  await expect(page.locator('#main-btn')).toHaveText('升级为九宫格组件');
  await expect(page.locator('#compact-btn')).toBeHidden();
  await expect(page.getByRole('radiogroup', { name: '处理方式' })).toBeHidden();
  await expect(page.locator('#edit-status')).toContainText('原图 64×40');
  await expect(page.locator('#edit-status')).not.toContainText('导入器来源');
  await expect(page.locator('#restore-btn')).toHaveCount(0);
  await expect(page.locator('#locate-btn')).toBeHidden();

  // A historical origin field cannot add a source hint to the upgrade view.
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: {
      margins: { left: 0, right: 0, top: 0, bottom: 0 }, overlap: false, target: 'upgrade',
      name: '底板/普通底板', editable: true, imported: true,
      imageSize: { width: 64, height: 40 }
    }
  } }, '*'));
  await expect(page.locator('#edit-status')).not.toContainText('导入器来源');
  await expect(page.locator('#main-btn')).toHaveText('升级为九宫格组件');
});

test('a finished upgrade switches the panel from the upgrade entry to the edit entry', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: {
      margins: { left: 16, right: 8, top: 4, bottom: 2 }, overlap: false, target: 'upgrade',
      name: '底板/普通底板', editable: true, imageSize: { width: 64, height: 40 }
    }
  } }, '*'));
  await expect(page.locator('#main-btn')).toHaveText('升级为九宫格组件');
  await expect(page.locator('#edit-status')).toContainText('原图 64×40');

  // After the upgrade the main thread refreshes the same selection; the panel
  // must leave the upgrade entry and offer the normal in-place update.
  await page.evaluate(() => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: null,
    edit: {
      margins: { left: 16, right: 8, top: 4, bottom: 2 }, overlap: false, target: 'component',
      name: '底板/普通底板', editable: true, imageSize: { width: 64, height: 40 }
    }
  } }, '*'));
  await expect(page.locator('#main-btn')).toHaveText('更新九宫格组件');
  await expect(page.locator('#main-btn')).toBeEnabled();
  await expect(page.locator('#edit-status')).toContainText('正在编辑现有组件');
  await expect(page.locator('#edit-status')).not.toContainText('普通单图组件');
  await expect(page.locator('#left')).toHaveValue('16');
  await expect(page.locator('#top')).toHaveValue('4');
  await expect(page.locator('#batchMode')).toBeDisabled();
  await expect(page.locator('#deleteOriginal')).toBeHidden();
});

test('a rejected plain image structure explains why the upgrade is unavailable', async ({ page }) => {
  await openPreview(page);
  for (const [reason, text] of [
    ['image-child-not-filled', /铺满/],
    ['image-child-decorated', /圆角|描边|效果/],
    ['multiple-children', /多个|额外|一张/],
    ['extra-content', /额外|其他内容/],
    ['auto-layout', /Auto Layout|自动布局/]
  ]) {
    await page.evaluate(reason => window.postMessage({ pluginMessage: {
      type: 'update-preview', bytes: null, edit: null, unsupported: reason
    } }, '*'), reason);
    await expect(page.locator('#edit-status')).toContainText(text);
    await expect(page.locator('#main-btn')).toBeDisabled();
  }
});

test('component actions submit only the ID and action of the displayed target', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => {
    window.componentRequests = [];
    window.addEventListener('message', ({ data }) => {
      if (['generate', 'update-component', 'upgrade-component'].includes(data?.pluginMessage?.type))
        window.componentRequests.push(data.pluginMessage);
    });
  });
  for (const [target, label, type] of [['component', '更新九宫格组件', 'update-component'],
    ['upgrade', '升级为九宫格组件', 'upgrade-component']]) {
    await page.evaluate(target => window.postMessage({ pluginMessage: {
      type: 'update-preview', edit: { target, targetId: target + '-id', name: target, editable: true,
        overlap: true, margins: { left: 4, right: 4, top: 4, bottom: 4 } }
    } }, '*'), target);
    await page.getByRole('button', { name: label }).click();
    await expect.poll(() => page.evaluate(() => window.componentRequests.at(-1))).toMatchObject({
      type, targetId: target + '-id', overlap: true
    });
  }
});

test('an instance exposes a locate action that never submits an upgrade', async ({ page }) => {
  await openPreview(page);
  await page.evaluate(() => {
    window.locateMessages = [];
    window.generatedMessages = [];
    window.addEventListener('message', e => {
      const message = e.data?.pluginMessage;
      if (message?.type === 'locate-main-component') window.locateMessages.push(message);
      if (message?.type === 'generate') window.generatedMessages.push(message);
    });
    window.postMessage({ pluginMessage: {
      type: 'update-preview', bytes: null,
      edit: {
        margins: { left: 4, right: 4, top: 4, bottom: 4 }, overlap: false, target: 'upgrade',
        name: '底板/普通底板', editable: false, imageSize: { width: 20, height: 20 }
      }
    } }, '*');
  });
  await expect(page.locator('#edit-status')).toContainText('定位主组件');
  await expect(page.locator('#main-btn')).toBeDisabled();
  await expect(page.locator('#main-btn')).toBeHidden();
  const locate = page.getByRole('button', { name: '定位主组件', exact: true });
  await expect(locate).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: '处理方式' })).toBeHidden();
  await expect(locate).toHaveAttribute('title', /不会修改/);
  await locate.click();
  await expect.poll(() => page.evaluate(() => window.locateMessages)).toEqual([{ type: 'locate-main-component' }]);
  expect(await page.evaluate(() => window.generatedMessages)).toEqual([]);
});

test('switching plain image layers resets margins and guides to the image edges', async ({ page }) => {
  await openPreview(page);
  // A first image keeps its current margins while the same layer is selected.
  await page.locator('#all').fill('10');
  await expect(page.locator('#left')).toHaveValue('10');
  // A different, smaller layer must not inherit the previous layer's margins.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 37; canvas.height = 36;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#4af'; ctx.fillRect(0, 0, 37, 36);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    window.postMessage({ pluginMessage: { type: 'update-preview',
      bytes: new Uint8Array(await blob.arrayBuffer()), width: 37, height: 36,
      plainImage: { id: 'layer-2', name: '小图', width: 37, height: 36 } } }, '*');
  });
  for (const side of ['top', 'bottom', 'left', 'right', 'all']) {
    await expect(page.locator('#' + side)).toHaveValue('0');
  }
  // The guide lines sit at 0/edge, not at the previous layer's position.
  await expect.poll(async () => page.locator('#g-top').evaluate(guide => {
    const image = document.getElementById('preview-img').getBoundingClientRect();
    const line = guide.getBoundingClientRect();
    return (line.y + line.height / 2 - image.y) / (image.height / 36);
  })).toBeCloseTo(0, 0);
  await expect.poll(async () => page.locator('#g-left').evaluate(guide => {
    const image = document.getElementById('preview-img').getBoundingClientRect();
    const line = guide.getBoundingClientRect();
    return (line.x + line.width / 2 - image.x) / (image.width / 37);
  })).toBeCloseTo(0, 0);
  // The second image remembers its own values; returning to the first restores
  // the first image's values, not the second image's.
  await page.locator('#all').fill('5');
  await page.evaluate(() => window.postMessage({ pluginMessage: { type: 'update-preview',
    bytes: new Uint8Array([137,80,78,71]), width: 100, height: 80,
    plainImage: { id: 'layer-1', name: '测试图片', width: 100, height: 80 } } }, '*'));
  for (const side of ['top', 'bottom', 'left', 'right']) await expect(page.locator('#' + side)).toHaveValue('10');
  await page.evaluate(() => window.postMessage({ pluginMessage: { type: 'update-preview',
    bytes: new Uint8Array([137,80,78,71]), width: 37, height: 36,
    plainImage: { id: 'layer-2', name: '小图', width: 37, height: 36 } } }, '*'));
  for (const side of ['top', 'bottom', 'left', 'right']) await expect(page.locator('#' + side)).toHaveValue('5');
});
