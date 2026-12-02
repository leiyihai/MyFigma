import type { Margins, Size } from '../../packages/nine-slice/src/index';
import { parseSliceGeometry, validMargins, type SliceGeometry } from '../../packages/nine-slice/src/record';

// Figma plugin data is scoped to the importer. Keep its own existing key and
// layout/override fields; historical shared data is deliberately not consulted.
export const NINE_SLICE_RECORD_KEY = 'myfigma.nineSlice.v1';
export type NineSliceRecord = SliceGeometry & {
  project?: Margins;
  current: Margins;
  override: boolean;
};

export function parseNineSliceRecord(raw: string | null | undefined): NineSliceRecord | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Partial<NineSliceRecord>;
  const geometry = parseSliceGeometry(value);
  if (!geometry) return undefined;
  const project = validMargins(record.project) ? record.project : undefined;
  const current = validMargins(record.current) ? record.current : geometry.margins;
  // Records from older releases only stored manual margins; treat them as an
  // override so an incremental import never silently replaces the designer's values.
  const override = typeof record.override === 'boolean' ? record.override : project === undefined;
  return {
    ...geometry, margins: current, project, current, override
  };
}

export function createNineSliceRecord(
  current: Margins,
  size: Size,
  options: { project?: Margins; overlap?: boolean; override?: boolean; imageSize?: Size } = {}
): NineSliceRecord {
  return {
    schemaVersion: 1,
    margins: current,
    overlap: options.overlap === true,
    width: size.width,
    height: size.height,
    ...(options.imageSize === undefined ? {} : { imageSize: options.imageSize }),
    ...(options.project === undefined ? {} : { project: options.project }),
    current,
    override: options.override === true
  };
}
