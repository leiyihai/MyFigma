import type { Margins, Size } from './index.js';

/** Geometry stored in each plugin's own record; margins use image pixels. */
export type SliceGeometry = {
  schemaVersion: 1;
  margins: Margins;
  overlap: boolean;
  width: number;
  height: number;
  imageSize?: Size;
};

export function validMargins(value: unknown): value is Margins {
  if (!value || typeof value !== 'object') return false;
  const margins = value as Partial<Margins>;
  return [margins.left, margins.top, margins.right, margins.bottom]
    .every(item => typeof item === 'number' && Number.isFinite(item) && item >= 0);
}

function validSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1_000_000;
}

export function parseSliceGeometry(value: unknown): SliceGeometry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Partial<SliceGeometry>;
  if (record.schemaVersion !== 1 || !validMargins(record.margins) || typeof record.overlap !== 'boolean' ||
      !validSize(record.width) || !validSize(record.height)) return undefined;
  const imageSize = record.imageSize;
  return {
    schemaVersion: 1, margins: record.margins, overlap: record.overlap,
    width: record.width, height: record.height,
    ...(imageSize && validSize(imageSize.width) && validSize(imageSize.height)
      ? { imageSize: { width: imageSize.width, height: imageSize.height } } : {})
  };
}

/** Size of the pixels the recorded margins are expressed in. */
export function nineSliceImageSize(record: SliceGeometry): Size {
  return record.imageSize ?? { width: record.width, height: record.height };
}

/** Convert margins between the original image space and the component canvas. */
export function scaleMargins(margins: Margins, from: Size, to: Size): Margins {
  const scaleX = from.width > 0 && to.width > 0 ? to.width / from.width : 1;
  const scaleY = from.height > 0 && to.height > 0 ? to.height / from.height : 1;
  return {
    left: margins.left * scaleX, top: margins.top * scaleY,
    right: margins.right * scaleX, bottom: margins.bottom * scaleY
  };
}
