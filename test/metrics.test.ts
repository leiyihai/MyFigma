import test from 'node:test';
import assert from 'node:assert/strict';

import { assertMetric } from './support/metrics.ts';

test('assertMetric：失败信息包含指标名、实际值、要求值与差值', () => {
  assert.throws(
    () => assertMetric('IoU', 0.9312, { atLeast: 0.95 }),
    (error: Error) => {
      assert.match(error.message, /IoU/);
      assert.match(error.message, /0\.9312/);
      assert.match(error.message, /0\.9500/);
      assert.match(error.message, /0\.0188/);
      return true;
    },
  );
});

test('assertMetric：达标时不抛', () => {
  assert.doesNotThrow(() => assertMetric('IoU', 0.99, { atLeast: 0.95 }));
});
