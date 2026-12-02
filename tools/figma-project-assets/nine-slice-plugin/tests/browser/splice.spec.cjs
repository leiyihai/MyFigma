const { test, expect } = require('@playwright/test');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { inflateSync } = require('node:zlib');

async function openPanel(page) {
  await page.goto(pathToFileURL(path.resolve('dist/ui.html')).href);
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
  await expect(page.locator('#edit-status')).toContainText(id);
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
    return { ...message, pngSize: [bitmap.width, bitmap.height], pixels: [...data] };
  })));
}

const splice = page => page.getByRole('radio', { name: '删段拼接' });
const compress = page => page.getByRole('radio', { name: '压缩（默认）' });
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

test('horizontal splice discards the decorated columns of the FILL crop and shares its PNG with the component', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await expect(compress(page)).toBeChecked();
  await page.locator('#left').fill('1.6');
  await page.locator('#right').fill('2');
  await splice(page).check();
  await page.getByText('生成九宫格图片', { exact: true }).click();
  await page.getByText('生成九宫格组件', { exact: true }).click();
  const [image, component] = await readOutputs(page, 2);
  expect(image.type).toBe('generate-compact-image');
  expect(component).toEqual({ ...image, type: 'generate-compact-component' });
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
  await splice(page).check();
  await page.getByText('生成九宫格图片', { exact: true }).click();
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
  // bytes unchanged. The visible 2x2 area averages one opaque and three clear pixels.
  expect([...inflateSync(Buffer.concat(chunks)).subarray(1, 5)]).toEqual([127, 81, 41, 64]);
});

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
    await splice(page).check();
    await page.getByText('生成九宫格组件', { exact: true }).click();
    const [output] = await readOutputs(page, 1);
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

test('processing choice explains each mode, keeps the guides and remembers the choice only for that image and session', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  const group = page.getByRole('radiogroup', { name: '处理方式' });
  const compressTip = group.getByRole('tooltip').filter({ hasText: '渐变或纹理' });
  const spliceTip = group.getByRole('tooltip').filter({ hasText: '1px 供拉伸' });
  await compress(page).hover();
  await expect(compressTip).toBeVisible();
  await splice(page).hover();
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
  await expect(compress(page)).toBeFocused();
  await expect(compressTip).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(splice(page)).toBeFocused();
  await expect(spliceTip).toBeVisible();
  await expect(splice(page)).toBeChecked();
  await expect(page.locator('#left')).toHaveValue('2');
  await expect(page.locator('#right')).toHaveValue('1');
  expect(await guides.evaluateAll(lines => lines.map(line => line.getBoundingClientRect().x))).toEqual(before);
  expect(await page.evaluate(() => window.saves)).toEqual([]);

  await selectImage(page, 'another');
  await expect(compress(page)).toBeChecked();
  await selectImage(page);
  await expect(splice(page)).toBeChecked();
  await page.locator('#lang-menu').click();
  await page.getByText('English', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Delete & join' })).toBeChecked();
  await openPanel(page);
  await selectImage(page);
  await expect(compress(page)).toBeChecked();
});

test('splice rejects missing, incomplete or invalid guides and failed sampling without sending a write', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await splice(page).check();
  const status = page.locator('#edit-status');
  const image = page.getByText('生成九宫格图片', { exact: true });
  const component = page.getByText('生成九宫格组件', { exact: true });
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
  await splice(page).check();
  await page.locator('#left').fill('1');
  await page.locator('#right').fill('1');
  await component.click();
  await expect(status).toContainText('无法读取该图片的像素数据');
  expect(await page.evaluate(() => window.requests)).toEqual([]);
});

test('batch ignores a remembered splice and keeps legacy generation and compressed image output', async ({ page }) => {
  await openPanel(page);
  await selectImage(page);
  await page.locator('#left').fill('1'); // Valid for compression only.
  await page.getByText('生成九宫格图片', { exact: true }).click();
  const [compressed] = await readOutputs(page, 1);
  await splice(page).check();
  const batch = page.locator('.row:has(#batchMode) label.switch');
  await batch.click();
  await expect(splice(page)).toBeHidden();
  await page.getByText('生成九宫格组件', { exact: true }).click();
  await page.getByText('生成九宫格图片', { exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.requests.map(msg => msg.type))).toEqual([
    'generate-compact-image', 'generate', 'generate-compact-image'
  ]);
  expect(await page.evaluate(() => window.requests[1])).toMatchObject({ batchMode: true, left: 1, right: 0 });
  expect(await page.evaluate(() => [...window.requests[2].bytes])).toEqual(await page.evaluate(() => [...window.requests[0].bytes]));
  expect(compressed.margins).toEqual({ left: 1, top: 0, right: 0, bottom: 0 });
  await batch.click();
  await expect(splice(page)).toBeChecked();
});
