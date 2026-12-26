/**
 * 离线 PixiJS v8 + 精选 pixi-filters v6 特效运行时（ADR-0004）。
 *
 * 构建期打包成单段 IIFE 字符串并按需内联进导出稿，不产生外部请求：
 * - 静态注册 browser 扩展与高级混合模式，离线 file:// 环境直接可用；
 * - 默认开启高 DPI 清晰度（Filter.defaultOptions.resolution = 'inherit'）；
 * - 关闭 Assets Web Worker（file:// 下 data:/blob: URL 在 worker 中易受限）；
 * - 暴露 `window.PIXI`（含 6 个精选滤镜的顶层挂载与 `PIXI.filters` 命名空间）及 `window.PIXI_FILTERS`。
 */
import 'pixi.js/browser';
import 'pixi.js/advanced-blend-modes';
import * as PIXI from 'pixi.js';
import { AdvancedBloomFilter } from 'pixi-filters/advanced-bloom';
import { DropShadowFilter } from 'pixi-filters/drop-shadow';
import { GlowFilter } from 'pixi-filters/glow';
import { KawaseBlurFilter } from 'pixi-filters/kawase-blur';
import { RGBSplitFilter } from 'pixi-filters/rgb-split';
import { ShockwaveFilter } from 'pixi-filters/shockwave';
import { OpticalGlowFilter, createOpticalLightController } from './optical-light-engine';

PIXI.Filter.defaultOptions.resolution = 'inherit';
PIXI.Assets.setPreferences({ preferWorkers: false });

const curatedFilters = {
  AdvancedBloomFilter,
  GlowFilter,
  KawaseBlurFilter,
  RGBSplitFilter,
  ShockwaveFilter,
  DropShadowFilter
};

const api = Object.assign({}, PIXI, curatedFilters, {
  OpticalGlowFilter,
  filters: Object.assign({}, curatedFilters, { OpticalGlowFilter })
});

const target = globalThis as Record<string, unknown>;
target.PIXI = api;
target.PIXI_FILTERS = curatedFilters;
target.__CREATE_OPTICAL_LIGHT_CONTROLLER__ = createOpticalLightController;
