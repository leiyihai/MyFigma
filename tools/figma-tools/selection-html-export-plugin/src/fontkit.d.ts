/**
 * fontkit 3 没有自带 TypeScript 类型；这里只声明本插件实际用到的 API。
 * 字段名与 fontkit 的解析结果一致（见 node_modules/fontkit/dist）。
 */
declare module 'fontkit' {
  export type FontGlyph = {
    id: number;
    advanceWidth: number;
  };

  export type FontSubset = {
    includeGlyph(glyph: FontGlyph): number;
    mapping: Record<number, number>;
    encode(): Uint8Array;
  };

  export type Font = {
    familyName: string;
    subfamilyName: string;
    postscriptName: string;
    fullName?: string;
    numGlyphs: number;
    unitsPerEm: number;
    ascent?: number;
    descent?: number;
    lineGap?: number;
    directory: { tables: Record<string, unknown> };
    /** .ttc 集合才有：字体文件里的全部字面。 */
    fonts?: Font[];
    getFont?: (postscriptName: string) => Font | null;
    glyphForCodePoint(codePoint: number): FontGlyph;
    createSubset(): FontSubset;
    'OS/2'?: Record<string, unknown>;
    post?: Record<string, unknown>;
    head?: Record<string, unknown>;
  };

  export function create(buffer: Uint8Array): Font;
}
