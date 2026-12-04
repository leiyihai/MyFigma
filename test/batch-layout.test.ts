import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  batchExitCode,
  isAutoDeliverable,
  planPlacement,
} from '../src/batch/layout.ts';

/** 判定结果只是两个布尔，测试里用名字说话，避免到处写对象字面量。 */
const AUTO = { supported: true, autoProcessable: true };
const LOWCONF = { supported: true, autoProcessable: false };
const UNSUPPORTED = { supported: false, autoProcessable: false };

test('归置：可信的图进成品目录，命名 <原名>__cutout.png，不带调试图', () => {
  const placement = planPlacement('icon.png', AUTO);

  assert.deepEqual(placement, {
    kind: 'product',
    relativeOutput: `icon__cutout.png`,
    relativeDebug: null,
  });
});

test('归置：低置信度的图落 _review/，命名 <原名>__lowconf.png 并附一张 __debug.png', () => {
  const placement = planPlacement('icon.png', LOWCONF);

  assert.deepEqual(placement, {
    kind: 'review',
    relativeOutput: path.join('_review', 'icon__lowconf.png'),
    relativeDebug: path.join('_review', 'icon__debug.png'),
  });
});

test('归置：不支持的图（深色背景）不产出成品，只留一张 __debug.png 进 _review/', () => {
  const placement = planPlacement('dark.png', UNSUPPORTED);

  assert.deepEqual(placement, {
    kind: 'skipped',
    relativeOutput: null,
    relativeDebug: path.join('_review', 'dark__debug.png'),
  });
});

test('归置：递归时保留子目录结构，_review/ 跟着源文件所在目录走', () => {
  const product = planPlacement(path.join('icons', 'rpg', 'sword.png'), AUTO);
  assert.equal(product.relativeOutput, path.join('icons', 'rpg', 'sword__cutout.png'));

  const review = planPlacement(path.join('icons', 'rpg', 'shield.png'), LOWCONF);
  assert.equal(review.relativeOutput, path.join('icons', 'rpg', '_review', 'shield__lowconf.png'));
  assert.equal(review.relativeDebug, path.join('icons', 'rpg', '_review', 'shield__debug.png'));

  const unsupported = planPlacement(path.join('icons', 'rpg', 'dark.png'), UNSUPPORTED);
  assert.equal(unsupported.kind, 'skipped');
  assert.equal(unsupported.relativeOutput, null);
  assert.equal(unsupported.relativeDebug, path.join('icons', 'rpg', '_review', 'dark__debug.png'));
});

test('归置：只去掉最后一个扩展名，名字里的点保留', () => {
  assert.equal(planPlacement('image.v2.png', AUTO).relativeOutput, 'image.v2__cutout.png');
  assert.equal(planPlacement('image.v2.png', AUTO).kind, 'product');
});

test('归置：不同子目录里的同名图不会互相覆盖', () => {
  const first = planPlacement(path.join('a', 'icon.png'), AUTO);
  const second = planPlacement(path.join('b', 'icon.png'), AUTO);

  assert.notEqual(first.relativeOutput, second.relativeOutput);
});

test('可自动交付 = supported 且 autoProcessable；两者缺一都进 _review/', () => {
  assert.equal(isAutoDeliverable(AUTO), true);
  assert.equal(isAutoDeliverable(LOWCONF), false);
  assert.equal(isAutoDeliverable(UNSUPPORTED), false);
});

test('退出码：全部成功 0；有低置信度或跳过 1；参数/IO 致命错误 2', () => {
  assert.equal(batchExitCode({ succeeded: 7, review: 0, skipped: 0 }), 0);
  assert.equal(batchExitCode({ succeeded: 6, review: 1, skipped: 0 }), 1);
  assert.equal(batchExitCode({ succeeded: 6, review: 0, skipped: 1 }), 1);
  assert.equal(batchExitCode({ succeeded: 5, review: 1, skipped: 1 }), 1);
  assert.equal(batchExitCode({ succeeded: 0, review: 0, skipped: 0 }), 0, '空目录不算失败');
  assert.equal(batchExitCode({ succeeded: 6, review: 0, skipped: 1 }, true), 2, '致命错误压过其它');
  assert.equal(batchExitCode({ succeeded: 0, review: 0, skipped: 0 }, true), 2);
});
