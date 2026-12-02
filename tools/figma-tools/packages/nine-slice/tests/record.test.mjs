import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSliceGeometry, nineSliceImageSize, scaleMargins
} from '../dist/record.js';

const margins = { left: 10, top: 8, right: 12, bottom: 6 };
const geometry = { schemaVersion: 1, margins, overlap: false, width: 100, height: 80 };

test('rejects invalid geometry instead of guessing margins', () => {
  assert.equal(parseSliceGeometry(null), undefined);
  assert.equal(parseSliceGeometry({ ...geometry, schemaVersion: 2 }), undefined);
  assert.equal(parseSliceGeometry({ ...geometry, margins: { ...margins, left: -1 } }), undefined);
  assert.equal(parseSliceGeometry({ ...geometry, width: 0 }), undefined);
});

test('uses valid original image dimensions or falls back to the recorded canvas', () => {
  assert.deepEqual(nineSliceImageSize(parseSliceGeometry({ ...geometry, imageSize: { width: 20, height: 40 } })),
    { width: 20, height: 40 });
  assert.deepEqual(nineSliceImageSize(parseSliceGeometry({ ...geometry, imageSize: { width: 20 } })),
    { width: 100, height: 80 });
});

test('margins scale between original image pixels and the component canvas', () => {
  const margins = { left: 4, top: 2, right: 6, bottom: 1 };
  assert.deepEqual(scaleMargins(margins, { width: 20, height: 20 }, { width: 120, height: 60 }),
    { left: 24, top: 6, right: 36, bottom: 3 });
  assert.deepEqual(scaleMargins(margins, { width: 20, height: 20 }, { width: 20, height: 20 }), margins);
  // A degenerate size never produces NaN/Infinity margins.
  assert.deepEqual(scaleMargins(margins, { width: 0, height: 20 }, { width: 120, height: 60 }),
    { left: 4, top: 6, right: 6, bottom: 3 });
});
