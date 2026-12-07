import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WHITE_BG_ALPHA_FLOOR,
  WHITE_BG_ERODE,
  WHITE_BG_RING_WIDTH,
  WHITE_BG_SOFTNESS,
  WHITE_BG_TOLERANCE,
  cropToContent,
  cutoutWhiteBackground,
  cutoutWhiteBackgroundWithHoles,
  estimateWhiteBackground,
  isUniformWhiteBackground
} from '../dist/index.js';

function solid(width, height, rgb) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data.set([...rgb, 255], index * 4);
  }
  return { data, width, height };
}

function paintRect(image, x0, y0, width, height, rgb) {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      image.data.set(rgb, (y * image.width + x) * 4);
    }
  }
}

function rgbaAt(data, width, x, y) {
  const offset = (y * width + x) * 4;
  return Array.from(data.slice(offset, offset + 4));
}

function alphaAt(data, width, x, y) {
  return data[(y * width + x) * 4 + 3];
}

test('背景估计：最外 3px 环丢弃最暗 25%，再按容差做两轮内点重估', () => {
  // 规格固定的常量：环宽 3、逐通道容差 24。
  assert.equal(WHITE_BG_RING_WIDTH, 3);
  assert.equal(WHITE_BG_TOLERANCE, 24);

  // 10 × 10：环是第 0–2 行、第 7–9 行整行，加上第 3–6 行左右各 3 列，共 84 个像素。
  const source = solid(10, 10, [250, 200, 100]);
  // 24 个环像素涂黑：第 0 行 10 个、第 1 行 10 个、第 2 行左侧 4 个。
  paintRect(source, 0, 0, 10, 1, [0, 0, 0]);
  paintRect(source, 0, 1, 10, 1, [0, 0, 0]);
  paintRect(source, 0, 2, 4, 1, [0, 0, 0]);

  // floor(84 × 0.25) = 21 个最暗的环像素被丢掉，剩下 63 个样本是
  // 60 个亮像素加 3 个黑像素：首轮均值 [238, 190, 95] 把 3 个黑像素当成离群点剔除，
  // 内点重估后收敛到纯环色 [250, 200, 100]。
  assert.deepEqual(estimateWhiteBackground(source.data, 10, 10), { r: 250, g: 200, b: 100 });
});

test('边框连通：与画布边框连通的白底透明，被围住的内部白块保持不透明', () => {
  // 17 × 17 白底，5–11 是 2px 厚黑环，环内 7–9 是 3 × 3 内部白色（与边框不连通）。
  const source = solid(17, 17, [255, 255, 255]);
  paintRect(source, 5, 5, 7, 7, [0, 0, 0]);
  paintRect(source, 7, 7, 3, 3, [255, 255, 255]);

  const output = cutoutWhiteBackground(source.data, 17, 17);

  assert.deepEqual(rgbaAt(output, 17, 0, 0), [255, 255, 255, 0], '画布角落的白底应透明');
  assert.deepEqual(rgbaAt(output, 17, 3, 8), [255, 255, 255, 0], '黑环与边框之间的白底应透明');
  assert.deepEqual(rgbaAt(output, 17, 8, 8), [255, 255, 255, 255], '被围住的白块应保持不透明与原色');
  // 黑环自身按默认收边 1 处理：d=1 切掉，d=2 是半透明过渡。
  assert.deepEqual(rgbaAt(output, 17, 5, 8), [0, 0, 0, 0]);
  assert.deepEqual(rgbaAt(output, 17, 6, 8), [0, 0, 0, 212]);
});

test('软边：α 由到背景的 chamfer 距离得出，是 0 → 过渡 → 255 的斜坡', () => {
  assert.equal(WHITE_BG_ERODE, 1);
  assert.equal(WHITE_BG_SOFTNESS, 1.2);

  // 9 × 9 白底，2–6 是 5 × 5 黑方块；第 4 行穿过方块中心。
  const source = solid(9, 9, [255, 255, 255]);
  paintRect(source, 2, 2, 5, 5, [0, 0, 0]);

  const output = cutoutWhiteBackground(source.data, 9, 9);

  // d=1 → (1−1)/1.2 = 0；d=2 → 1/1.2 ≈ 0.833 → 字节 212；d=3 → 1 → 255。
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((x) => alphaAt(output, 9, x, 4)), [0, 0, 212, 255, 212, 0]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((y) => alphaAt(output, 9, 4, y)), [0, 0, 212, 255, 212, 0]);
});

test('颜色反解：半透明边缘按 F = (C − (1−α)B) / α 去掉背景色', () => {
  // 同上的方块，把 d=2 的一颗边界像素改成 (200, 100, 50)：
  // α=212/255，B=255 → F = (C − (1−212/255)·255) / (212/255)。
  const source = solid(9, 9, [255, 255, 255]);
  paintRect(source, 2, 2, 5, 5, [0, 0, 0]);
  paintRect(source, 3, 3, 1, 1, [200, 100, 50]);

  const output = cutoutWhiteBackground(source.data, 9, 9);

  assert.deepEqual(rgbaAt(output, 9, 3, 3), [189, 69, 8, 212]);
  assert.deepEqual(rgbaAt(output, 9, 4, 4), [0, 0, 0, 255], 'α=255 的像素原样透传');
  assert.deepEqual(rgbaAt(output, 9, 2, 2), [0, 0, 0, 0], 'α=0 的像素不参与反解');
});

test('输出尺寸：与输入同为 8 位 RGBA，长度不变', () => {
  const source = solid(4, 3, [255, 255, 255]);
  paintRect(source, 1, 1, 1, 1, [10, 20, 30]);

  const output = cutoutWhiteBackground(source.data, 4, 3);

  assert.equal(output.length, 4 * 3 * 4);
  assert.equal(output.length, source.data.length);
  assert.equal(alphaAt(output, 4, 3, 2), 0, '右下角仍是可寻址的画布背景');
  // 中央单像素前景的 d=1，默认收边把它切光；四个邻接像素仍是背景。
  assert.equal(alphaAt(output, 4, 1, 1), 0);
});

test('字节 α 下限：输出里不存在 (0, 0.15) 区间的 α', () => {
  assert.equal(WHITE_BG_ALPHA_FLOOR, 0.15);
  const floorByte = Math.ceil(WHITE_BG_ALPHA_FLOOR * 255); // 39

  const source = solid(9, 9, [255, 255, 255]);
  paintRect(source, 2, 2, 5, 5, [0, 0, 0]);
  const output = cutoutWhiteBackground(source.data, 9, 9);

  for (let pixel = 0; pixel < 9 * 9; pixel += 1) {
    const alpha = output[pixel * 4 + 3];
    assert.ok(alpha === 0 || alpha >= floorByte, `像素 ${pixel} 的 α=${alpha} 落在 (0, 0.15)`);
  }
});

/** 17 × 17 白底，5–11 是 2px 厚黑环，环内 7–9 是 3 × 3 内部白色（与边框不连通）。 */
function donut() {
  const source = solid(17, 17, [255, 255, 255]);
  paintRect(source, 5, 5, 7, 7, [0, 0, 0]);
  paintRect(source, 7, 7, 3, 3, [255, 255, 255]);
  return source;
}

test('点选去镂空：没有点时与现有白底抠图逐字节一致', () => {
  const source = donut();

  const baseline = cutoutWhiteBackground(source.data, 17, 17);
  const picked = cutoutWhiteBackgroundWithHoles(source.data, 17, 17, []);

  assert.deepEqual(picked.outcomes, []);
  assert.deepEqual(picked.data, baseline);
});

test('点选一个封闭白区：该区透明、内缘按同一套收边与软边变化', () => {
  // 17 × 17 白底，5–11 是 2px 厚黑环，环内 7–9 是 3 × 3 内部白色。
  const source = donut();
  const baseline = cutoutWhiteBackground(source.data, 17, 17);

  // 点内洞中心 (8, 8)：这一块白区加入背景，再走同一套泛洪、距离场与反解。
  const picked = cutoutWhiteBackgroundWithHoles(source.data, 17, 17, [{ x: 8, y: 8 }]);

  assert.deepEqual(picked.outcomes, ['filled']);
  assert.deepEqual(rgbaAt(picked.data, 17, 8, 8), [255, 255, 255, 0], '被点掉的封闭白区变透明');

  // 内缘按距离场收边：紧贴新背景的环像素 d=1→α=0，斜向 d=√2→α=88。
  // 手算：raw=(√2−1)/1.2≈0.3452，round(0.3452×255)=88。
  assert.equal(alphaAt(baseline, 17, 6, 8), 212, '未点掉时内环是半透明边');
  assert.equal(alphaAt(picked.data, 17, 6, 8), 0);
  assert.equal(alphaAt(picked.data, 17, 6, 6), 88);

  // 外缘只受外部背景影响，与基准结果一致。
  assert.equal(alphaAt(picked.data, 17, 5, 8), alphaAt(baseline, 17, 5, 8));
  assert.equal(alphaAt(picked.data, 17, 5, 7), alphaAt(baseline, 17, 5, 7));
});

test('只改变被点的洞：未选的白区与远离内缘的主体逐字节不变', () => {
  // 31 × 31 白底上有两个互不相连的甜甜圈：A 环 3–9（内白 5–7），B 环 17–23（内白 19–21）。
  const source = solid(31, 31, [255, 255, 255]);
  paintRect(source, 3, 3, 7, 7, [0, 0, 0]);
  paintRect(source, 5, 5, 3, 3, [255, 255, 255]);
  paintRect(source, 17, 17, 7, 7, [0, 0, 0]);
  paintRect(source, 19, 19, 3, 3, [255, 255, 255]);
  const baseline = cutoutWhiteBackground(source.data, 31, 31);

  const picked = cutoutWhiteBackgroundWithHoles(source.data, 31, 31, [{ x: 6, y: 6 }]);

  assert.deepEqual(picked.outcomes, ['filled']);
  assert.equal(alphaAt(picked.data, 31, 6, 6), 0, 'A 的内白被点掉');
  assert.equal(alphaAt(picked.data, 31, 20, 20), 255, 'B 的内白没被点，仍不透明');
  assert.deepEqual(rgbaAt(picked.data, 31, 20, 20), rgbaAt(baseline, 31, 20, 20));

  // B 的整圈与 A 的受影响范围之外，逐字节与基准一致。
  for (let y = 0; y < 31; y += 1) {
    for (let x = 0; x < 31; x += 1) {
      const nearA = x >= 3 && x <= 9 && y >= 3 && y <= 9;
      if (nearA) continue;
      assert.deepEqual(
        rgbaAt(picked.data, 31, x, y), rgbaAt(baseline, 31, x, y),
        `A 之外的点 (${x}, ${y}) 不应变化`
      );
    }
  }
});

test('点到主体、已透明处与原图外：不改像素，也不进入可撤销的有效点', () => {
  const source = donut();
  const baseline = cutoutWhiteBackground(source.data, 17, 17);

  // 黑环上的像素颜色不通过现有白底容差，不能自己扩大范围。
  const body = cutoutWhiteBackgroundWithHoles(source.data, 17, 17, [{ x: 5, y: 8 }]);
  assert.deepEqual(body.outcomes, ['not-background']);
  assert.deepEqual(body.data, baseline);

  // 画布角上的外部白底已经是背景，不是新的洞。
  const transparent = cutoutWhiteBackgroundWithHoles(source.data, 17, 17, [{ x: 0, y: 0 }]);
  assert.deepEqual(transparent.outcomes, ['transparent']);
  assert.deepEqual(transparent.data, baseline);

  // 超出原图或非整数坐标一律拒绝（不隐式取整）。
  const outside = cutoutWhiteBackgroundWithHoles(source.data, 17, 17, [
    { x: -1, y: 8 }, { x: 8, y: 17 }, { x: 8.5, y: 8 }
  ]);
  assert.deepEqual(outside.outcomes, ['outside', 'outside', 'outside']);
  assert.deepEqual(outside.data, baseline);
});

test('多个点按顺序生效，重复点同一个洞不重复补洞', () => {
  const source = solid(31, 31, [255, 255, 255]);
  paintRect(source, 3, 3, 7, 7, [0, 0, 0]);
  paintRect(source, 5, 5, 3, 3, [255, 255, 255]);
  paintRect(source, 17, 17, 7, 7, [0, 0, 0]);
  paintRect(source, 19, 19, 3, 3, [255, 255, 255]);

  const two = cutoutWhiteBackgroundWithHoles(source.data, 31, 31, [{ x: 6, y: 6 }, { x: 20, y: 20 }]);
  assert.deepEqual(two.outcomes, ['filled', 'filled']);
  assert.equal(alphaAt(two.data, 31, 6, 6), 0);
  assert.equal(alphaAt(two.data, 31, 20, 20), 0);

  // 第二次点同一个已补过的洞：结论是 transparent，结果与只点一次逐字节相同。
  const repeated = cutoutWhiteBackgroundWithHoles(source.data, 31, 31, [{ x: 6, y: 6 }, { x: 6, y: 6 }]);
  const once = cutoutWhiteBackgroundWithHoles(source.data, 31, 31, [{ x: 6, y: 6 }]);
  assert.deepEqual(repeated.outcomes, ['filled', 'transparent']);
  assert.deepEqual(repeated.data, once.data);
});

test('不传点的结果与普通白底抠图在带多个洞与彩色的样图上一致', () => {
  // 彩色主体 + 两个封闭白区：确认基准一致性不依赖纯黑白样图。
  const source = solid(21, 21, [255, 254, 252]);
  paintRect(source, 3, 3, 15, 15, [180, 60, 30]);
  paintRect(source, 6, 6, 3, 3, [255, 254, 252]);
  paintRect(source, 12, 12, 3, 3, [255, 254, 252]);

  const baseline = cutoutWhiteBackground(source.data, 21, 21);
  const picked = cutoutWhiteBackgroundWithHoles(source.data, 21, 21, []);

  assert.deepEqual(picked.outcomes, []);
  assert.deepEqual(picked.data, baseline);
});

test('厚主体：只改变洞附近的内缘，远处主体像素与基准一致', () => {
  // 25 × 25 白底，5–19 是 15px 厚黑环，环内 11–13 是 3 × 3 内部白色。
  const source = solid(25, 25, [255, 255, 255]);
  paintRect(source, 5, 5, 15, 15, [0, 0, 0]);
  paintRect(source, 11, 11, 3, 3, [255, 255, 255]);
  const baseline = cutoutWhiteBackground(source.data, 25, 25);

  const picked = cutoutWhiteBackgroundWithHoles(source.data, 25, 25, [{ x: 12, y: 12 }]);

  assert.deepEqual(picked.outcomes, ['filled']);
  // 距洞 1 与 2 的内缘像素发生变化：d=1→0，d=2→212。
  assert.equal(alphaAt(picked.data, 25, 10, 12), 0);
  assert.equal(alphaAt(picked.data, 25, 9, 12), 212);
  // 距洞 3 以外仍是实心主体，与基准相同（基准在 (8,12) 的 d=4）。
  assert.equal(alphaAt(picked.data, 25, 8, 12), 255);
  assert.deepEqual(
    [7, 8].map((x) => alphaAt(picked.data, 25, x, 12)),
    [7, 8].map((x) => alphaAt(baseline, 25, x, 12))
  );
});

test('非法尺寸与数据长度被拒绝', () => {
  const data = new Uint8ClampedArray(16);
  assert.throws(() => cutoutWhiteBackground(data, 0, 2), /尺寸/);
  assert.throws(() => cutoutWhiteBackground(data, 2.5, 2), /尺寸/);
  assert.throws(() => cutoutWhiteBackground(new Uint8ClampedArray(15), 2, 2), /长度/);
  assert.throws(() => estimateWhiteBackground(data, 0, 2), /尺寸/);
  assert.throws(() => estimateWhiteBackground(new Uint8ClampedArray(15), 2, 2), /长度/);
});

/** 40 × 40 白底 + 最外 1px 深灰导出边框 + 中央 12 × 12 深色主体（模拟真实导出的边框伪影）。 */
function framedSource() {
  const source = solid(40, 40, [252, 252, 252]);
  paintRect(source, 0, 0, 40, 1, [110, 110, 110]);
  paintRect(source, 0, 39, 40, 1, [110, 110, 110]);
  paintRect(source, 0, 0, 1, 40, [110, 110, 110]);
  paintRect(source, 39, 0, 1, 40, [110, 110, 110]);
  paintRect(source, 14, 14, 12, 12, [20, 30, 40]);
  return source;
}

test('1px 深色导出边框：背景估计不被拉暗，边框作为背景去掉', () => {
  const source = framedSource();

  // 边框是最外 1px，估计只采样它内侧的环像素，因此仍得到真实的白底。
  assert.deepEqual(estimateWhiteBackground(source.data, 40, 40), { r: 252, g: 252, b: 252 });

  const output = cutoutWhiteBackground(source.data, 40, 40);
  // 四个角与四条边的中点是边框伪影，必须一起变透明，否则裁边永远裁不掉。
  assert.deepEqual(
    [[0, 0], [20, 0], [39, 0], [0, 20], [39, 20], [0, 39], [20, 39], [39, 39]].map(
      ([x, y]) => alphaAt(output, 40, x, y)
    ),
    [0, 0, 0, 0, 0, 0, 0, 0]
  );
  // 中央主体不受影响。
  assert.equal(alphaAt(output, 40, 20, 20), 255);

  // 内容包围盒不再是整幅画布：边框透明后裁切才有意义。
  const cropped = cropToContent(output, 40, 40);
  assert.ok(cropped, '应能裁出内容');
  assert.ok(cropped.width < 40 && cropped.height < 40, `裁切后仍为 ${cropped.width} × ${cropped.height}`);
  // 12 × 12 主体经过收边 1 与软边 1.2 后剩下 10 × 10，从 (15, 15) 起：
  // 边框透明之后，内容包围盒终于等于主体本身而不是整幅画布。
  assert.deepEqual({ w: cropped.width, h: cropped.height, x: cropped.bounds.x, y: cropped.bounds.y },
    { w: 10, h: 10, x: 15, y: 15 });
});

test('1px 深色导出边框：均匀白底判定不把它当成非白底', () => {
  assert.equal(isUniformWhiteBackground(framedSource().data, 40, 40), true);
});

test('主体贴边：最外 1px 一律视为背景，主体边缘少 1px', () => {
  // 主体从第 0 列画到第 39 列：最外 1px 判为背景后，只有内部留得下。
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 0, 5, 20, 10, [0, 0, 0]);

  const output = cutoutWhiteBackground(source.data, 20, 20);

  assert.equal(alphaAt(output, 20, 0, 10), 0, '第 0 列是背景');
  assert.equal(alphaAt(output, 20, 19, 10), 0, '第 19 列是背景');
  // 收边 1 与软边 1.2 让第 1 列的 α 落在过渡带上，第 3 列以后才是实心主体。
  assert.ok(alphaAt(output, 20, 1, 10) < 255);
  assert.equal(alphaAt(output, 20, 3, 10), 255);
});
