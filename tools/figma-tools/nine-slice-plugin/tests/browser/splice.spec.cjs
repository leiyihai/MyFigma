const { test, expect } = require('@playwright/test');
const { openBuiltPreview } = require('../built-plugin.cjs');
const { inflateSync } = require('node:zlib');

async function openPanel(page) {
  await openBuiltPreview(page);
  await page.evaluate(async () => {
    window.requests = [];
    window.addEventListener('message', ({ data }) => {
      const msg = data?.pluginMessage;
      if (msg?.type?.startsWith('generate')) window.requests.push(msg);
    });
    // Red/green identify the source column/row. The decoration occupies the
    // middle on either axis. Some fixed pixels are translucent or transparent.
    const canvas = document.createElement('canvas');
    canvas.width = 12; canvas.height = 8;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(12, 8);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 12; x++) {
        const rgba = x >= 3 && x <= 8 || y >= 2 && y <= 6
          ? [255, 0, 255, 255] : [x * 20, y * 20, 0, 255];
        image.data.set(rgba, (y * 12 + x) * 4);
      }
    }
    image.data.set([255, 0, 0, 128], (12 + 2) * 4);
    image.data.set([0, 0, 0, 0], (7 * 12 + 9) * 4);
    ctx.putImageData(image, 0, 0);
    window.fixture = new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer());
  });
}

async function selectImage(page, id = 'fixture', unreadable = false) {
  await page.evaluate(({ id, unreadable }) => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: unreadable ? new Uint8Array([0]) : window.fixture, width: 10, height: 8,
    plainImage: { id, name: id, width: 10, height: 8, scaleMode: 'FILL' }
  } }, '*'), { id, unreadable });
  await expect(page.locator('#preview-name')).toHaveText(id);
}

async function readOutputs(page, count) {
  await expect.poll(() => page.evaluate(() => window.requests.length)).toBe(count);
  return page.evaluate(async () => Promise.all(window.requests.map(async ({ bytes, ...message }) => {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { ...message, pngSize: [bitmap.width, bitmap.height], pixels: [...data], pngBytes: [...bytes] };
  })));
}

const spliceRadio = page => page.getByRole('radio', { name: '删段拼接' });
const compressRadio = page => page.getByRole('radio', { name: '压缩（默认）' });
const decoration = [255, 0, 255, 255];
const translucent = [255, 0, 0, 128];
const transparent = [0, 0, 0, 0];

function assertOutput(output, width, rows, [left, top, right, bottom]) {
  expect(output.pngSize).toEqual([width, rows.length]);
  expect([output.width, output.height]).toEqual(output.pngSize);
  expect(output.pixels).toEqual(rows.flat(2));
  expect(output.margins).toEqual({ left, top, right, bottom });
  expect(output.overlap).toBe(false);
  expect(output.sourceId).toBe('fixture');
}

async function generateBothOutputs(page) {
  await page.getByRole('button', { name: '生成九宫格图片', exact: true }).click();
  await page.getByRole('button', { name: '生成九宫格组件', exact: true }).click();
  const [image, component] = await readOutputs(page, 2);
  expect(image.type).toBe('generate-compact-image');
  expect(component).toEqual({ ...image, type: 'generate-compact-component' });
  return image;
}

test('horizontal splice discards the decorated columns of the FILL crop and shares its PNG with the component', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await expect(compressRadio(page)).toBeChecked();
  await page.locator('#left').fill('1.6');
  await page.locator('#right').fill('2');
  await spliceRadio(page).check();
  const image = await generateBothOutputs(page);
  assertOutput(image, 5, [
    [[20, 0, 0, 255], [40, 0, 0, 255], [40, 0, 0, 255], [180, 0, 0, 255], [200, 0, 0, 255]],
    [[20, 20, 0, 255], translucent, translucent, [180, 20, 0, 255], [200, 20, 0, 255]],
    ...Array.from({ length: 5 }, () => Array(5).fill(decoration)),
    [[20, 140, 0, 255], [40, 140, 0, 255], [40, 140, 0, 255], transparent, [200, 140, 0, 255]]
  ], [2, 0, 2, 0]);
});

test('PNG encoding preserves the exact straight RGBA of a scaled FILL sample', async ({ page }) => {
  await openPanel(page);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 8; canvas.height = 2;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(127, 81, 41)';
    ctx.fillRect(0, 0, 1, 1);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    window.postMessage({ pluginMessage: {
      type: 'update-preview', bytes: new Uint8Array(await blob.arrayBuffer()), width: 4, height: 1,
      plainImage: { id: 'scaled', name: 'scaled', width: 4, height: 1, scaleMode: 'FILL' }
    } }, '*');
  });
  await page.locator('#left').fill('1');
  await page.locator('#right').fill('1');
  await spliceRadio(page).check();
  await page.getByRole('button', { name: '生成九宫格图片', exact: true }).click();
  // The visible 2x2 area averages one opaque and three clear pixels.
  expect(await firstPngPixel(page)).toEqual([127, 81, 41, 64]);
});

test('unscaled FILL splice keeps low straight RGB values at partial alpha', async ({ page }) => {
  await openPanel(page);
  // Raw 4x1 RGBA PNG: [1,2,3,128], two opaque magenta pixels, [5,7,9,17].
  // Building it through a 2D canvas would already round the input fixture.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAYAAAD5PA/NAAAAF0lEQVR4nGNgZGJu+M/w/z8Is7JzCgIAOQMGp0XSA94AAAAASUVORK5CYII=';
  await page.evaluate(png => window.postMessage({ pluginMessage: {
    type: 'update-preview', bytes: Uint8Array.from(atob(png), char => char.charCodeAt(0)), width: 4, height: 1,
    plainImage: { id: 'unscaled', name: 'unscaled', width: 4, height: 1, scaleMode: 'FILL' }
  } }, '*'), png);
  await page.locator('#left').fill('1');
  await page.locator('#right').fill('1');
  await spliceRadio(page).check();
  await page.getByRole('button', { name: '生成九宫格图片', exact: true }).click();
  expect(await firstPngPixel(page)).toEqual([1, 2, 3, 128]);
});

async function firstPngPixel(page) {
  await expect.poll(() => page.evaluate(() => window.requests.length)).toBe(1);
  const png = Buffer.from(await page.evaluate(() => [...window.requests[0].bytes]));
  expect(png[25]).toBe(6); // PNG stores straight RGBA (colour type 6).
  const chunks = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      chunks.push(png.subarray(offset + 8, offset + 8 + length));
    }
    offset += 12 + length;
  }
  // The top-left pixel has no neighbours, so all PNG filters leave its RGBA
  // bytes unchanged, so we can assert on straight RGBA without browser round trips.
  return [...inflateSync(Buffer.concat(chunks)).subarray(1, 5)];
}

for (const horizontal of [false, true]) {
  test(`${horizontal ? 'two-axis' : 'vertical'} splice copies the upper fixed edge and retains the bottom`, async ({ page }) => {
    await openPanel(page);
    await selectImage(page);
    await page.locator('#top').fill('2');
    await page.locator('#bottom').fill('1');
    if (horizontal) {
      await page.locator('#left').fill('2');
      await page.locator('#right').fill('1');
    }
    await spliceRadio(page).check();
    const output = await generateBothOutputs(page);
    if (horizontal) {
      assertOutput(output, 4, [
        [[20, 0, 0, 255], [40, 0, 0, 255], [40, 0, 0, 255], [200, 0, 0, 255]],
        [[20, 20, 0, 255], translucent, translucent, [200, 20, 0, 255]],
        [[20, 20, 0, 255], translucent, translucent, [200, 20, 0, 255]],
        [[20, 140, 0, 255], [40, 140, 0, 255], [40, 140, 0, 255], [200, 140, 0, 255]]
      ], [2, 2, 1, 1]);
    } else {
      const middle = Array(6).fill(decoration);
      const above = [[20, 20, 0, 255], translucent, ...middle, [180, 20, 0, 255], [200, 20, 0, 255]];
      assertOutput(output, 10, [
        [[20, 0, 0, 255], [40, 0, 0, 255], ...middle, [180, 0, 0, 255], [200, 0, 0, 255]],
        above, above,
        [[20, 140, 0, 255], [40, 140, 0, 255], ...middle, transparent, [200, 140, 0, 255]]
      ], [0, 2, 0, 1]);
    }
  });
}

test('processing explanation remains visible while hovered or focused independently', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  const spliceOption = spliceRadio(page);
  const spliceTooltip = page.getByRole('tooltip', { includeHidden: true }).filter({ hasText: '1px 供拉伸' });
  // Check the settled tooltip state, not the visibility during its fade-out.
  await page.addStyleTag({ content: '[role="tooltip"] { transition: none !important; }' });
  await spliceOption.focus();
  await spliceOption.hover();
  await page.mouse.move(0, 0);
  await expect(spliceOption).toBeFocused();
  await expect(spliceTooltip).toBeVisible({ timeout: 1000 });
  await spliceOption.hover();
  await page.locator('#left').focus();
  await expect(spliceTooltip).toBeVisible({ timeout: 1000 });
  await page.mouse.move(0, 0);
  await expect(spliceTooltip).toBeHidden();
});

test('processing choice explains each mode, keeps the guides and remembers the choice only for that image and session', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  const group = page.getByRole('radiogroup', { name: '处理方式' });
  const compressTip = group.getByRole('tooltip').filter({ hasText: '渐变或纹理' });
  const spliceTip = group.getByRole('tooltip').filter({ hasText: '1px 供拉伸' });
  await compressRadio(page).hover();
  await expect(compressTip).toBeVisible();
  await spliceRadio(page).hover();
  await expect(spliceTip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(spliceTip).toBeHidden();

  await page.locator('#left').fill('2');
  await page.locator('#right').fill('1');
  const guides = page.locator('#g-left .guide-visual, #g-right .guide-visual');
  const before = await guides.evaluateAll(lines => lines.map(line => line.getBoundingClientRect().x));
  await page.evaluate(() => {
    window.saves = [];
    window.addEventListener('message', ({ data }) => {
      if (data?.pluginMessage?.type === 'save-only') window.saves.push(data.pluginMessage);
    });
  });
  await page.locator('#right').press('Tab');
  await expect(page.getByRole('checkbox', { name: '批量模式' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(compressRadio(page)).toBeFocused();
  await expect(compressTip).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(spliceRadio(page)).toBeFocused();
  await expect(spliceTip).toBeVisible();
  await expect(spliceRadio(page)).toBeChecked();
  await expect(page.locator('#left')).toHaveValue('2');
  await expect(page.locator('#right')).toHaveValue('1');
  expect(await guides.evaluateAll(lines => lines.map(line => line.getBoundingClientRect().x))).toEqual(before);
  expect(await page.evaluate(() => window.saves)).toEqual([]);

  await selectImage(page, 'another');
  await expect(compressRadio(page)).toBeChecked();
  await selectImage(page);
  await expect(spliceRadio(page)).toBeChecked();
  await page.locator('#lang-menu').click();
  await page.getByText('English', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Delete & join' })).toBeChecked();
  await openPanel(page);
  await selectImage(page);
  await expect(compressRadio(page)).toBeChecked();
});

test('splice rejects missing, incomplete or invalid guides and failed sampling without sending a write', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await spliceRadio(page).check();
  const status = page.locator('#edit-status');
  const image = page.getByRole('button', { name: '生成九宫格图片', exact: true });
  const component = page.getByRole('button', { name: '生成九宫格组件', exact: true });
  await image.click();
  await expect(status).toContainText('请先设置绿线');
  await page.locator('#left').fill('1');
  await component.click();
  await expect(status).toContainText('补齐左、右边距');
  await page.locator('#right').fill('1');
  await page.locator('#bottom').fill('2');
  await component.click();
  await expect(status).toContainText('补齐上、下边距');
  await page.locator('#right').fill('9');
  await image.click();
  await expect(status).toContainText('左右之和小于宽度');
  await page.locator('#right').fill('-1');
  await image.click();
  await expect(status).toContainText('需为非负数');
  await page.locator('#right').fill('1');
  await page.locator('#bottom').fill('');
  await page.locator('#top').press('e');
  await image.click();
  await expect(status).toContainText('需为非负数');

  await selectImage(page, 'unreadable', true);
  await spliceRadio(page).check();
  await page.locator('#left').fill('1');
  await page.locator('#right').fill('1');
  await component.click();
  await expect(status).toContainText('无法读取该图片的像素数据');
  expect(await page.evaluate(() => window.requests)).toEqual([]);
});

for (const useSplice of [false, true]) {
  test(`${useSplice ? 'splice discards' : 'default compression sends'} a pending request after selection changes`, async ({ page }) => {
    await openPanel(page);
    await selectImage(page);
    await page.locator('#left').fill('1');
    await page.locator('#right').fill('1');
    if (useSplice) await spliceRadio(page).check();
    await page.evaluate(() => {
      const decode = window.createImageBitmap;
      const paused = new Promise(resolve => { window.resumeDecode = resolve; });
      window.createImageBitmap = async (...args) => {
        await paused;
        return decode(...args);
      };
    });
    const imageButton = page.getByRole('button', { name: '生成九宫格图片' });
    await imageButton.click();
    await expect(imageButton).toBeDisabled();
    await selectImage(page, 'replacement');
    await page.evaluate(() => window.resumeDecode());
    await expect(imageButton).toBeEnabled();
    if (useSplice) {
      await expect(page.locator('#left')).toHaveValue('0');
      expect(await page.evaluate(() => window.requests)).toEqual([]);
    } else {
      const [request] = await readOutputs(page, 1);
      expect(request.sourceId).toBe('fixture');
    }
  });
}

test('single image offers original output with batch mode off', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await expect(page.getByRole('checkbox', { name: '批量模式' })).not.toBeChecked();
  const original = page.getByRole('radio', { name: '原图直出' });
  await expect(original).toBeVisible({ timeout: 1200 });
  await expect(compressRadio(page)).toBeChecked();
  await page.locator('#left').fill('2');
  await expect(page.locator('#preview-img')).toHaveCSS('object-fit', 'cover');
  await original.check();
  await expect(page.locator('#left')).toHaveValue('2');
  await expect(page.locator('#preview-img')).toHaveCSS('object-fit', 'fill');
  await expect(page.getByRole('button', { name: '生成九宫格图片' })).toBeHidden();
  await expect(page.getByRole('checkbox', { name: '删除原图' })).toBeHidden();
  await page.locator('.row:has(#overlap) label.switch').click();
  await expect(page.getByRole('checkbox', { name: '消除缝隙' })).toBeChecked();
  await page.getByRole('button', { name: '生成九宫格组件' }).click();
  await expect.poll(() => page.evaluate(() => window.requests)).toEqual([
    expect.objectContaining({ type: 'generate', targetId: 'fixture', batchMode: false, left: 2, overlap: true })
  ]);

  await selectImage(page, 'another');
  await expect(compressRadio(page)).toBeChecked();
  await expect(page.getByRole('button', { name: '生成九宫格图片' })).toBeVisible();
  await selectImage(page);
  await expect(original).toBeChecked();
  await expect(page.locator('#left')).toHaveValue('2');
});

test('original batch keeps sources by default and requires fresh deletion consent for each batch', async ({ page }) => {
  await openPanel(page);
  await page.evaluate(() => {
    const send = pluginMessage => window.postMessage({ pluginMessage }, '*');
    window.previewBatch = (token, hasImage = true) => send({
      type: 'update-preview', batch: { token, count: 2 }, bytes: hasImage ? window.fixture : null,
      width: 10, height: 8, plainImage: hasImage ? { id: 'fixture', name: 'fixture', width: 10, height: 8 } : null
    });
    window.addEventListener('message', ({ data }) => {
      const msg = data?.pluginMessage;
      if (msg?.type === 'batch-mode' && msg.enabled) window.previewBatch(9);
      if (msg?.type === 'batch-start') {
        window.requests.push(msg);
        send({ type: 'batch-result', token: msg.token, success: 2, skipped: 0, failed: 0, issues: [] });
        window.previewBatch(msg.token + 1);
      }
    });
    send({ type: 'init-settings', settings: { keepOriginal: false, deleteOriginal: true, overlap: true, lang: 'zh' } });
  });
  const deletion = page.getByRole('checkbox', { name: '删除原图' });
  const overlap = page.getByRole('checkbox', { name: '消除缝隙' });
  const original = page.getByRole('radio', { name: '原图直出' });
  const component = page.getByRole('button', { name: '生成九宫格组件', exact: true });
  const image = page.getByRole('button', { name: '生成九宫格图片', exact: true });
  const assertRequest = (index, token, deleteOriginal) => expect.poll(() => page.evaluate(i => window.requests[i], index))
    .toMatchObject({ token, mode: 'original', output: 'component', deleteOriginal, overlap: true });

  await selectImage(page);
  await expect(deletion).toBeHidden();
  await page.locator('.row:has(#batchMode) label.switch').click();
  await expect(page.locator('#edit-status')).toContainText('已选 2');
  await expect(page.locator('#edit-status')).toContainText('fixture');
  await expect(compressRadio(page)).toBeChecked();
  await expect(deletion).toBeHidden();
  await expect(overlap).toBeHidden();
  await expect(image).toBeVisible();
  await original.check();
  await expect(deletion).not.toBeChecked();
  await expect(deletion).toHaveAccessibleDescription(/仅整批成功才删除所有原图.*Auto Layout.*重排/);
  await expect(page.getByText(/仅整批成功才删除所有原图/)).toBeVisible();
  await expect(image).toBeHidden();
  await expect(overlap).toBeChecked();
  await component.click();
  await assertRequest(0, 9, false);
  await expect(page.locator('#status-line')).toContainText('成功 2');
  const toggleDeletion = () => page.locator('label.switch').filter({ has: deletion }).click();
  await toggleDeletion();
  await expect(deletion).toBeChecked();
  await component.click();
  await assertRequest(1, 10, true);
  await expect(deletion).not.toBeChecked();
  await component.click();
  await assertRequest(2, 11, false);

  await toggleDeletion();
  await spliceRadio(page).check();
  await expect(deletion).toBeHidden();
  await expect(overlap).toBeHidden();
  await expect(image).toBeVisible();
  await original.check();
  await expect(deletion).not.toBeChecked();
  await toggleDeletion();
  await page.evaluate(() => window.previewBatch(13));
  await expect(deletion).not.toBeChecked();
  await page.evaluate(() => window.previewBatch(14, false));
  await expect(deletion).toBeHidden();
  await expect(page.getByText(/仅整批成功才删除所有原图/)).toBeHidden();
});

test('an interrupted batch report keeps counts and names the failing layer', async ({ page }) => {
  await openPanel(page);
  await page.evaluate(() => {
    const send = pluginMessage => window.postMessage({ pluginMessage }, '*');
    window.addEventListener('message', ({ data }) => {
      const msg = data?.pluginMessage;
      if (msg?.type === 'batch-mode' && msg.enabled)
        send({ type: 'update-preview', batch: { token: 9, count: 3 } });
      if (msg?.type === 'batch-start')
        send({ type: 'batch-interrupted', token: msg.token, success: 1, skipped: 0, failed: 1,
          issues: [{ name: '第二张', reason: 'interrupted', status: 'failed', detail: 'could not inspect source' }],
          reasons: { interrupted: ['批量处理意外中止', 'Batch processing stopped unexpectedly'] } });
    });
  });
  await selectImage(page);
  await page.locator('.row:has(#batchMode) label.switch').click();
  await page.getByRole('button', { name: '生成九宫格组件', exact: true }).click();
  const summary = page.locator('#status-line');
  await expect(summary).toContainText('批量生成中断');
  await summary.hover();
  const result = page.locator('#batch-result');
  await expect(result).toBeVisible();
  await expect(result).toContainText('成功 1 · 跳过 0 · 失败 1');
  await expect(result).toContainText('批量生成中断');
  await expect(result.getByRole('listitem')).toHaveText('第二张：批量处理意外中止 — could not inspect source');
});

test('default batch compression produces the same PNG as single compression', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await page.locator('#left').fill('2');
  await page.locator('#right').fill('2');
  const image = page.getByRole('button', { name: '生成九宫格图片', exact: true });
  await image.click();
  await readOutputs(page, 1);
  await page.evaluate(() => {
    const send = msg => window.postMessage({ pluginMessage: msg }, '*');
    const source = { id: 'fixture', name: 'fixture', width: 10, height: 8, scaleMode: 'FILL' };
    window.addEventListener('message', ({ data }) => {
      const msg = data?.pluginMessage;
      if (msg?.type === 'batch-mode' && msg.enabled)
        send({ type: 'update-preview', batch: { token: 9, count: 1 }, plainImage: source,
          width: 10, height: 8, bytes: window.fixture });
      if (msg?.type === 'batch-start') {
        window.start = msg;
        send({ type: 'batch-source', token: 9, index: 0, source, bytes: window.fixture });
      }
      if (msg?.type === 'batch-pixels') window.requests.push(msg);
    });
  });
  await page.locator('.row:has(#batchMode) label.switch').click();
  await expect(compressRadio(page)).toBeChecked();
  await page.locator('#left').fill('2');
  await page.locator('#right').fill('2');
  await image.click();
  const [single, batch] = await readOutputs(page, 2);
  expect(await page.evaluate(() => window.start)).toMatchObject({ mode: 'compress', output: 'image', deleteOriginal: false, overlap: false });
  expect(batch.pngSize).toEqual([5, 8]);
  expect(batch.pixels.slice(8, 12)).toEqual(decoration);
  expect(batch.pixels).toEqual(single.pixels);
});

test('batch shares independent margins and produces real PNGs for two locked sources', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await page.locator('#left').fill('3');
  await spliceRadio(page).check();
  await page.evaluate(() => {
    const send = msg => window.postMessage({ pluginMessage: msg }, '*');
    const source = (id, width) => ({ id, name: id, width, height: 8, scaleMode: 'FILL' });
    const preview = (id, batch) => send({
      type: 'update-preview', bytes: window.fixture, width: 10, height: 8,
      plainImage: source(id, 10), batch
    });
    window.addEventListener('message', ({ data: { pluginMessage: msg } }) => {
      if (msg?.type === 'batch-mode') preview('fixture', msg.enabled ? { token: 9, count: 2 } : undefined);
      if (msg?.type === 'batch-start') {
        window.start = msg;
        send({ type: 'batch-source', token: 9, index: 0, source: source('fixture', 10), bytes: window.fixture });
      }
      if (msg?.type === 'batch-pixels') {
        window.requests.push(msg);
        if (msg.index === 0) {
          preview('unrelated current selection', { token: 10, count: 1 });
          send({ type: 'batch-source', token: 9, index: 1, source: source('second', 12), bytes: window.fixture });
        } else {
          send({ type: 'batch-result', token: 9, success: 2, skipped: 0, failed: 0, issues: [] });
        }
      }
    });
  });
  const batch = page.locator('.row:has(#batchMode) label.switch');
  await batch.click();
  await expect(page.locator('#edit-status')).toContainText('已选 2');
  await expect(compressRadio(page)).toBeChecked();
  await expect(page.locator('#left')).toHaveValue('0');
  await expect(page.locator('#deleteOriginal')).toBeHidden();
  await page.locator('#left').fill('2');
  await page.locator('#right').fill('2');
  await spliceRadio(page).check();
  await page.getByRole('button', { name: '生成九宫格图片', exact: true }).click();
  const outputs = await readOutputs(page, 2);
  expect(await page.evaluate(() => window.start)).toMatchObject({ token: 9, mode: 'splice', output: 'image' });
  expect(outputs.map(o => [o.index, o.pngSize, o.pixels.slice(0, 4)])).toEqual([
    [0, [5, 8], [20, 0, 0, 255]], [1, [5, 8], [0, 0, 0, 255]]
  ]);
  await expect(page.locator('#status-line')).toContainText('成功 2');
  await batch.click();
  await expect(spliceRadio(page)).toBeChecked();
  await expect(page.locator('#left')).toHaveValue('3');
});
