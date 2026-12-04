/**
 * 核心缝隙的数据契约。
 *
 * 这个模块只处理字节，不认识文件、不 import sharp、不碰画布：
 * 同一份核心要被 Node 命令行和 Figma 插件原样复用。
 */

/** RGBA8 像素字节：每像素 4 字节（行优先），宽高以像素计。 */
export type RgbaImage = {
  data: Uint8Array;
  width: number;
  height: number;
};

/** 估计出的背景色，sRGB 直通，不做色彩管理。 */
export type BackgroundColor = {
  r: number;
  g: number;
  b: number;
};

export type CutoutOptions = {
  /** 容差：与估计背景色逐通道最大差不超过此值仍判为背景。默认 24。 */
  tolerance?: number;
  /** 背景采样环宽度（像素）。只取最外这一圈，默认 3。 */
  ringWidth?: number;
  /**
   * 收边：把蒙版向内切掉多少**源图像素**。默认 0。
   *
   * 0–32 的范围与 0.5 步进是壳（命令行/插件）的产品约束，核心只要求 ≥ 0：
   * 核心是纯函数，值域越界属于调用方错误，不在这里静默夹取。
   */
  erode?: number;
  /** 软边宽度（像素）：α 从 0 到 1 的过渡长度。默认 1.2。 */
  softness?: number;
  /**
   * 去污染：用当前蒙版把边缘像素里混进去的背景色反算掉。默认开。
   *
   * 只影响 0<α<1 的边缘像素的 RGB，不改变蒙版本身；α=1 的像素原样透传，
   * 所以图标本体不会被洗色。插件高级区的开关与命令行的 `--no-decontaminate`
   * 都落到这一个布尔值上（关掉是为了做对照实验，不是常规用法）。
   */
  decontaminate?: boolean;
};

export type CutoutWarning =
  /** 主体像素接触画布最外圈：有被当成背景切掉的风险。 */
  | 'subject-touches-border'
  /** 采样环上的像素一致性偏低：背景可能有渐变/暗角，或根本不是均匀浅色。 */
  | 'background-not-uniform';

/** 处理报告：至少能回答"背景是什么颜色、留了多少主体、有多确信"。 */
export type CutoutReport = {
  background: BackgroundColor;
  /** 前景（α>0）像素占比，0–1。 */
  foregroundRatio: number;
  /** 置信度，0–1：采样环上落在背景容差内的像素占比。 */
  confidence: number;
  warnings: CutoutWarning[];
};

export type CutoutResult = {
  image: RgbaImage;
  report: CutoutReport;
};
