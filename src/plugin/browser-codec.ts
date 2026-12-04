/**
 * 浏览器编解码：跑在 `figma.showUI(__html__)` 的 UI iframe 里。
 *
 * 插件主线程没有 DOM/canvas，只有这里才能用 `createImageBitmap` / `getImageData` /
 * `toBlob`。`src/plugin/browser-codec.ts` 与测试里的 sharp 编解码实现同一个 Codec 接口，
 * 所以自动模式的编排代码不需要知道自己跑在浏览器还是 Node 里。
 */

import type { Codec } from './contract.ts';
import type { RgbaImage } from '../core/types.ts';

/** 按魔术字节判格式，不信任扩展名（素材来源混杂，命名不可靠）。 */
function mimeOf(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  // Figma 的图片来源只有 PNG/JPEG/GIF；认不出时交给浏览器按 PNG 试一次。
  return 'image/png';
}

function canvasFor(width: number, height: number): {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法创建 2D 画布');
  return { canvas, context };
}

type LoadedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  release(): void;
};

/**
 * 把 Blob 变成可绘制的图。
 *
 * 优先 `createImageBitmap`（快、不占 DOM）；某些 Figma 版本或格式会失败，
 * 退回 `<img>` + blob URL。两条路的像素都经 canvas 读回，对上层的 Codec 无差别。
 */
async function loadImage(blob: Blob): Promise<LoadedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // 走下面的 <img> 回退。
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const element = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('浏览器无法解码这张图片'));
      image.src = url;
    });
    return {
      source: element,
      width: element.naturalWidth,
      height: element.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function decode(bytes: Uint8Array): Promise<RgbaImage> {
  const blob = new Blob([bytes], { type: mimeOf(bytes) });
  const loaded = await loadImage(blob);
  try {
    const { canvas, context } = canvasFor(loaded.width, loaded.height);
    context.drawImage(loaded.source, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return {
      data: new Uint8Array(pixels),
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    loaded.release();
  }
}

async function encodePng(image: RgbaImage): Promise<Uint8Array> {
  const { canvas, context } = canvasFor(image.width, image.height);
  context.putImageData(
    new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
    0,
    0,
  );
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('PNG 编码失败'));
    }, 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/** UI iframe 里的 Codec 实现。 */
export function createCanvasCodec(): Codec {
  return { decode, encodePng };
}
