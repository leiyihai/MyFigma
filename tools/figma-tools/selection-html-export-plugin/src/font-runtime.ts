/**
 * 字体运行时（UI 线程）：把构建期打包的字体字节按本屏实际用到的字符子集化，
 * 再以「family/style → base64」注入纯函数生成器。
 *
 * 构建期产物是一个 JSON：faces 描述每个字面属于哪个字体文件，blobs 按文件存 base64。
 * .ttc 里的多张字面共享同一份 blobs，不会重复打包字节。
 */
import {
  collectFontGroups,
  styleItalic,
  styleWeight,
  type EmbeddedFont,
  type FontFaceMeta,
  type FontTreeNode
} from './fonts';
import { decodeBase64, subsetFont } from './subset';

export type FontPackFace = FontFaceMeta & {
  /** 字体文件在 blobs 里的键（构建期用的是文件名）。 */
  file: string;
  /** .ttc 集合里用来选面的 PostScript 名；单字面字体可省略。 */
  postscriptName?: string;
};

export type FontPack = {
  faces: FontPackFace[];
  /** 文件名 → 原始字体字节的 base64。 */
  blobs: Record<string, string>;
};

export type FontSubsetFailure = { family: string; style: string; message: string };

export type PreparedFonts = {
  fonts: EmbeddedFont[];
  failures: FontSubsetFailure[];
};

export function emptyFontPack(): FontPack {
  return { faces: [], blobs: {} };
}

/** 读取构建期注入 UI 的字体包 JSON；内容损坏时退回空包，导出仍能完成。 */
export function parseFontPack(json: string): FontPack {
  if (!json) return emptyFontPack();
  try {
    const parsed = JSON.parse(json) as Partial<FontPack>;
    const faces = Array.isArray(parsed.faces)
      ? parsed.faces.filter(
          (face): face is FontPackFace =>
            Boolean(face) &&
            typeof face.family === 'string' &&
            typeof face.style === 'string' &&
            typeof face.file === 'string'
        )
      : [];
    const blobs =
      parsed.blobs && typeof parsed.blobs === 'object' && !Array.isArray(parsed.blobs)
        ? (parsed.blobs as Record<string, string>)
        : {};
    return { faces, blobs };
  } catch {
    return emptyFontPack();
  }
}

function findFace(pack: FontPack, group: FontFaceMeta): FontPackFace | null {
  return (
    pack.faces.find(face => face.family === group.family && face.style === group.style) ??
    pack.faces.find(face => face.family === group.family) ??
    null
  );
}

/**
 * 按字体分组做子集化。单个字面失败只记录失败并跳过：生成器拿不到该字面时，
 * 这些文本会自动退回系统字体名并进入 missingFonts，不会中断整次导出。
 */
export function prepareExportFonts(root: FontTreeNode, pack: FontPack): PreparedFonts {
  const fonts: EmbeddedFont[] = [];
  const failures: FontSubsetFailure[] = [];
  if (pack.faces.length === 0) return { fonts, failures };

  for (const group of collectFontGroups(root, pack.faces)) {
    const face = findFace(pack, group);
    if (!face) continue;
    const blob = pack.blobs[face.file];
    if (!blob) {
      failures.push({ family: group.family, style: group.style, message: `缺少字体文件 ${face.file} 的字节` });
      continue;
    }
    try {
      const subset = subsetFont(decodeBase64(blob), group.text, { postscriptName: face.postscriptName });
      fonts.push({
        family: group.family,
        style: group.style,
        fallback: group.fallback === true,
        weight: styleWeight(group.style),
        italic: styleItalic(group.style),
        base64: subset.base64
      });
    } catch (error) {
      failures.push({
        family: group.family,
        style: group.style,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return { fonts, failures };
}
