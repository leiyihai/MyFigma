/**
 * 动态光感层引擎（ADR-0005）：
 * 基于 PixiJS v8 WebGL2 + GLSL ES 3.0 的多阶反平方衰减光学辉光（Oniric 风格）引擎，
 * 专用于对交互原型稿中显式登记的「动态发光体」（Pixi 动效画布／容器与 DOM 动画节点）
 * 施加多阶辉光、核白外彩双色偏移、镜头拉丝与边缘微色散，绝不按全屏明度误伤静态 UI 与文字。
 *
 * 关键不变量：
 * - 懒初始化：未登记任何动态发光体时不创建 WebGL 上下文，静态导出稿零开销；
 * - 零空耗休眠：无活跃发光体、关闭开关或切到隐藏屏时清空画布并停止 rAF；
 * - 按唯一语义 id 幂等管理：重复登记自动覆盖更新，防止二次迭代叠双层。
 */
import * as PIXI from 'pixi.js';
import { KawaseBlurFilter } from 'pixi-filters/kawase-blur';

export type OpticalPresetName = 'subtle' | 'gacha' | 'cinematic';

export type OpticalLightConfig = {
  enabled: boolean;
  preset: OpticalPresetName;
  intensity: number;
  spread: number;
  falloff: number;
  streakIntensity: number;
  streakLength: number;
  streakAngle: number;
  chromatic: number;
  coreMix: number;
};

export type OpticalRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  visible?: boolean;
  alpha?: number;
  scale?: number;
};

export type EmitterMode = 'auto' | 'texture' | 'shape' | 'canvas';
export type EmitterShape = 'rounded' | 'ellipse' | 'radial';

export type EmitterRegisterOptions = {
  target: Element | HTMLCanvasElement | string | OpticalRect | (() => OpticalRect | null);
  mode?: EmitterMode;
  shape?: EmitterShape;
  color?: string | number;
  intensity?: number;
  padding?: number;
  radius?: number;
  pulseSpeed?: number;
  pulseAmp?: number;
  screen?: number;
  dynamicEnergy?: number | (() => number);
};

export type EmitterPulseOptions = EmitterRegisterOptions & {
  duration?: number;
};

export type EmitterSummary = {
  id: string;
  kind: 'persistent' | 'pulse';
  mode: string;
  color: string;
  intensity: number;
  screen: number;
  active: boolean;
};

export type VfxBridgeHost = {
  getActiveScreen: () => {
    index: number;
    name: string;
    screen: HTMLElement | null;
    stage: HTMLElement | null;
    lightMount: HTMLElement | null;
    width: number;
    height: number;
  };
  getLayerRect: (ref: unknown) => {
    el: HTMLElement;
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
    assetVar: string | null;
  } | null;
  loadImage: (ref: unknown) => Promise<HTMLImageElement>;
  onStageChange: (listener: (detail: { index: number; width: number; height: number }) => void) => () => void;
  onScreenChange: (listener: (detail: { index: number }) => void) => () => void;
};

export const OPTICAL_LIGHT_PRESETS: Record<OpticalPresetName, Omit<OpticalLightConfig, 'enabled' | 'preset'>> = {
  subtle: {
    intensity: 0.72,
    spread: 1.0,
    falloff: 1.35,
    streakIntensity: 0.14,
    streakLength: 0.35,
    streakAngle: 0,
    chromatic: 0.18,
    coreMix: 0.08
  },
  gacha: {
    intensity: 1.15,
    spread: 1.35,
    falloff: 1.1,
    streakIntensity: 0.36,
    streakLength: 0.65,
    streakAngle: -12,
    chromatic: 0.38,
    coreMix: 0.14
  },
  cinematic: {
    intensity: 1.32,
    spread: 1.55,
    falloff: 0.95,
    streakIntensity: 0.58,
    streakLength: 0.95,
    streakAngle: 0,
    chromatic: 0.52,
    coreMix: 0.16
  }
};

const COMPOSITE_FRAGMENT = `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform sampler2D uOct1;
uniform sampler2D uOct2;
uniform sampler2D uOct3;
uniform sampler2D uOct4;

uniform highp vec4 uInputSize;
uniform highp vec4 uOutputFrame;
uniform highp vec4 uInputClamp;

uniform float uIntensity;
uniform float uFalloff;
uniform float uStreakIntensity;
uniform float uStreakLength;
uniform float uStreakCos;
uniform float uStreakSin;
uniform float uChromatic;
uniform float uCoreMix;

vec3 sampleClamped(sampler2D tex, vec2 uv) {
  return texture(tex, clamp(uv, uInputClamp.xy, uInputClamp.zw)).rgb;
}

void main() {
  vec2 uv = vTextureCoord;
  vec3 core = texture(uTexture, uv).rgb;
  vec3 o1 = texture(uOct1, uv).rgb;
  vec3 o2 = texture(uOct2, uv).rgb;
  vec3 o3 = texture(uOct3, uv).rgb;
  vec3 o4 = texture(uOct4, uv).rgb;

  // 4 阶反平方物理衰减权重：falloff 越大核心越紧致，越小外晕越宽阔柔和。
  float w1 = 1.00;
  float w2 = pow(0.62, uFalloff);
  float w3 = pow(0.38, uFalloff);
  float w4 = pow(0.22, uFalloff);
  float norm = 1.0 / max(w1 + w2 + w3 + w4, 0.001);
  vec3 halo = (o1 * w1 + o2 * w2 + o3 * w3 + o4 * w4) * norm;

  // 边缘微色散：只作用于中远阶辉光，绝不破坏 DOM 主体与小字锐度。
  if (uChromatic > 0.001) {
    vec2 chromaDir = vec2(uStreakCos, uStreakSin) * (uChromatic * 5.5) * uInputSize.zw;
    vec3 ca;
    ca.r = sampleClamped(uOct2, uv + chromaDir).r * 0.65 + sampleClamped(uOct3, uv + chromaDir * 1.8).r * 0.35;
    ca.g = o2.g * 0.65 + o3.g * 0.35;
    ca.b = sampleClamped(uOct2, uv - chromaDir).b * 0.65 + sampleClamped(uOct3, uv - chromaDir * 1.8).b * 0.35;
    halo = mix(halo, halo * 0.55 + ca * 0.65, clamp(uChromatic, 0.0, 1.0) * 0.6);
  }

  // 镜头定向拉丝（Anamorphic Streaks）：沿设定角度做 7 抽头对称指数衰减采样。
  vec3 streak = vec3(0.0);
  if (uStreakIntensity > 0.001 && uStreakLength > 0.001) {
    vec2 dir = vec2(uStreakCos, uStreakSin) * uInputSize.zw;
    float stepPx = mix(6.0, 26.0, clamp(uStreakLength, 0.0, 1.5));
    float weights[4];
    weights[0] = 0.34;
    weights[1] = 0.25;
    weights[2] = 0.16;
    weights[3] = 0.09;
    vec3 acc = vec3(0.0);
    for (int i = 1; i <= 4; i++) {
      float dist = float(i) * stepPx;
      vec2 off = dir * dist;
      vec3 pos = sampleClamped(uOct1, uv + off) * 0.6 + sampleClamped(uOct2, uv + off * 1.5) * 0.4;
      vec3 neg = sampleClamped(uOct1, uv - off) * 0.6 + sampleClamped(uOct2, uv - off * 1.5) * 0.4;
      acc += (pos + neg) * weights[i - 1];
    }
    streak = acc * uStreakIntensity;
  }

  // 核白外彩双色偏移：大幅压低本体实心核遮罩以保持 DOM 暗线锐利，多阶外晕与拉丝向外自然散射。
  vec3 outerHalo = max(halo - core * 0.22, vec3(0.0));
  vec3 combined = (core * uCoreMix + outerHalo * 1.65 + streak) * uIntensity;
  float luma = dot(combined, vec3(0.2126, 0.7152, 0.0722));
  vec3 coolWhite = vec3(0.92, 0.97, 1.0);
  float hotFactor = smoothstep(0.45, 1.85, luma);
  vec3 satHalo = mix(vec3(luma), combined, 1.18);
  vec3 shifted = mix(satHalo, coolWhite * luma, hotFactor * 0.48);

  // 软高光压顶，避免死白溢出；输出合法预乘 alpha（供外层 mix-blend-mode: screen 叠加）。
  vec3 mapped = shifted / (1.0 + shifted * 0.38);
  mapped = max(mapped, vec3(0.0));
  float alpha = clamp(max(mapped.r, max(mapped.g, mapped.b)), 0.0, 1.0);
  finalColor = vec4(min(mapped, vec3(alpha)), alpha);
}
`;

/**
 * 4 阶多尺度反平方光学辉光滤镜（PixiJS v8 多 Pass Filter）。
 * 使用 TexturePool 借还同尺寸纹理，零额外分配；四个 Kawase 阶梯级联出平滑长尾。
 */
export class OpticalGlowFilter extends PIXI.Filter {
  private readonly oct1 = new KawaseBlurFilter({ strength: 2.2, quality: 2, clamp: true });
  private readonly oct2 = new KawaseBlurFilter({ strength: 5.5, quality: 3, clamp: true });
  private readonly oct3 = new KawaseBlurFilter({ strength: 12.0, quality: 3, clamp: true });
  private readonly oct4 = new KawaseBlurFilter({ strength: 24.0, quality: 4, clamp: true });
  private readonly combine: PIXI.Filter;
  private _spread = 1.0;

  constructor(config?: Partial<OpticalLightConfig>) {
    super({ compatibleRenderers: PIXI.RendererType.WEBGL, resources: {} });
    this.combine = PIXI.Filter.from({
      gl: { vertex: PIXI.defaultFilterVert, fragment: COMPOSITE_FRAGMENT },
      resources: {
        uOct1: PIXI.Texture.EMPTY.source,
        uOct2: PIXI.Texture.EMPTY.source,
        uOct3: PIXI.Texture.EMPTY.source,
        uOct4: PIXI.Texture.EMPTY.source,
        lightUniforms: {
          uIntensity: { value: 0.72, type: 'f32' },
          uFalloff: { value: 1.35, type: 'f32' },
          uStreakIntensity: { value: 0.14, type: 'f32' },
          uStreakLength: { value: 0.35, type: 'f32' },
          uStreakCos: { value: 1.0, type: 'f32' },
          uStreakSin: { value: 0.0, type: 'f32' },
          uChromatic: { value: 0.18, type: 'f32' },
          uCoreMix: { value: 0.08, type: 'f32' }
        }
      }
    });
    this.padding = 0;
    this.resolution = 'inherit';
    if (config) this.syncConfig(config);
  }

  public syncConfig(cfg: Partial<OpticalLightConfig>): void {
    const uniforms = (this.combine.resources as Record<string, { uniforms: Record<string, number> }>).lightUniforms.uniforms;
    if (typeof cfg.intensity === 'number') uniforms.uIntensity = Math.max(0, cfg.intensity);
    if (typeof cfg.falloff === 'number') uniforms.uFalloff = Math.max(0.3, cfg.falloff);
    if (typeof cfg.streakIntensity === 'number') uniforms.uStreakIntensity = Math.max(0, cfg.streakIntensity);
    if (typeof cfg.streakLength === 'number') uniforms.uStreakLength = Math.max(0, cfg.streakLength);
    if (typeof cfg.streakAngle === 'number') {
      const rad = (cfg.streakAngle * Math.PI) / 180;
      uniforms.uStreakCos = Math.cos(rad);
      uniforms.uStreakSin = Math.sin(rad);
    }
    if (typeof cfg.chromatic === 'number') uniforms.uChromatic = Math.max(0, cfg.chromatic);
    if (typeof cfg.coreMix === 'number') uniforms.uCoreMix = Math.max(0, cfg.coreMix);
    if (typeof cfg.spread === 'number') {
      this._spread = Math.max(0.25, cfg.spread);
      this.oct1.strength = 2.2 * this._spread;
      this.oct2.strength = 5.5 * this._spread;
      this.oct3.strength = 12.0 * this._spread;
      this.oct4.strength = 24.0 * this._spread;
    }
  }

  public override apply(
    filterManager: PIXI.FilterSystem,
    input: PIXI.Texture,
    output: PIXI.RenderSurface,
    clearMode: boolean
  ): void {
    const t1 = PIXI.TexturePool.getSameSizeTexture(input);
    const t2 = PIXI.TexturePool.getSameSizeTexture(input);
    const t3 = PIXI.TexturePool.getSameSizeTexture(input);
    const t4 = PIXI.TexturePool.getSameSizeTexture(input);
    try {
      this.oct1.apply(filterManager, input, t1, true);
      this.oct2.apply(filterManager, t1, t2, true);
      this.oct3.apply(filterManager, t2, t3, true);
      this.oct4.apply(filterManager, t3, t4, true);

      const res = this.combine.resources as Record<string, unknown>;
      res.uOct1 = t1.source;
      res.uOct2 = t2.source;
      res.uOct3 = t3.source;
      res.uOct4 = t4.source;
      this.combine.blendMode = this.blendMode;
      filterManager.applyFilter(this.combine, input, output, clearMode);
    } finally {
      PIXI.TexturePool.returnTexture(t1);
      PIXI.TexturePool.returnTexture(t2);
      PIXI.TexturePool.returnTexture(t3);
      PIXI.TexturePool.returnTexture(t4);
    }
  }
}

function parseColorNumber(color: string | number | undefined): number {
  if (typeof color === 'number' && Number.isFinite(color)) return color & 0xffffff;
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(hex)) {
      const expanded = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      return parseInt(expanded, 16);
    }
    if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16);
  }
  return 0xffd98a;
}

function formatHexColor(num: number): string {
  return '#' + (num & 0xffffff).toString(16).padStart(6, '0');
}

/** 三段物理 Juice 脉冲包络（蓄力 → 爆发过冲 → 阻尼余韵），全程非 linear。 */
function juiceEnvelope(progress: number): { energy: number; scale: number } {
  const t = Math.max(0, Math.min(1, progress));
  if (t < 0.14) {
    const u = t / 0.14;
    return { energy: 0.35 * u * u, scale: 1 - 0.06 * u };
  }
  if (t < 0.36) {
    const u = (t - 0.14) / 0.22;
    const inv = 1 - u;
    const easeOut = 1 - inv * inv * inv;
    return { energy: 0.35 + 1.0 * easeOut, scale: 0.94 + 0.15 * easeOut };
  }
  const u = (t - 0.36) / 0.64;
  const inv = 1 - u;
  const decay = inv * inv * inv;
  return { energy: 1.35 * decay, scale: 1.0 + 0.09 * decay };
}

type InternalEmitter = {
  id: string;
  kind: 'persistent' | 'pulse';
  options: EmitterRegisterOptions;
  resolvedMode: 'texture' | 'shape' | 'canvas';
  colorNum: number;
  colorHex: string;
  screenIndex: number;
  createdAt: number;
  duration: number;
  sprite: PIXI.Sprite | null;
  graphics: PIXI.Graphics | null;
  graphicsKey: string;
  canvasTexture: PIXI.Texture | null;
  textureReady: boolean;
  textureLoading: boolean;
  screenEl: HTMLElement | null;
  lastRect: OpticalRect | null;
};

function createRadialGlowTexture(): PIXI.Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.28, 'rgba(255,255,255,0.72)');
    grad.addColorStop(0.65, 'rgba(255,255,255,0.2)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return PIXI.Texture.from(canvas);
}

export function createOpticalLightController(host: VfxBridgeHost) {
  const config: OpticalLightConfig = {
    enabled: true,
    preset: 'subtle',
    ...OPTICAL_LIGHT_PRESETS.subtle
  };

  const emitters = new Map<string, InternalEmitter>();
  const listeners = new Set<() => void>();
  const textureCache = new Map<string, PIXI.Texture>();

  let app: PIXI.Application | null = null;
  let appInitPromise: Promise<void> | null = null;
  let emitterRoot: PIXI.Container | null = null;
  let glowFilter: OpticalGlowFilter | null = null;
  let radialTexture: PIXI.Texture | null = null;
  let mountedScreenIndex = -1;
  let rafId = 0;
  let highlightedId: string | null = null;
  let highlightBox: HTMLDivElement | null = null;
  let activatedOnce = false;

  const notify = (): void => {
    listeners.forEach(fn => {
      try { fn(); } catch { /* ignore listener errors */ }
    });
  };

  const stopLoop = (): void => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const clearCanvas = (): void => {
    if (!app || !emitterRoot) return;
    emitterRoot.visible = false;
    if (glowFilter) glowFilter.enabled = false;
    try {
      app.render();
    } catch {
      // renderer already destroyed or context lost
    }
    emitterRoot.visible = true;
  };

  const mountToActiveScreen = (): void => {
    if (!app) return;
    const active = host.getActiveScreen();
    if (!active || !active.lightMount) return;
    if (app.canvas.parentElement !== active.lightMount) {
      active.lightMount.appendChild(app.canvas);
    }
    mountedScreenIndex = active.index;
    const w = Math.max(1, Math.round(active.width));
    const h = Math.max(1, Math.round(active.height));
    if (app.renderer.width !== w || app.renderer.height !== h) {
      app.renderer.resize(w, h);
    }
    app.stage.filterArea = app.screen;
  };

  const ensureApp = (): Promise<void> => {
    if (app) return Promise.resolve();
    if (appInitPromise) return appInitPromise;
    appInitPromise = (async () => {
      const active = host.getActiveScreen();
      const width = Math.max(1, Math.round(active?.width || 800));
      const height = Math.max(1, Math.round(active?.height || 600));
      const nextApp = new PIXI.Application();
      await nextApp.init({
        width,
        height,
        backgroundAlpha: 0,
        preference: 'webgl',
        antialias: true,
        autoStart: false,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        autoDensity: true
      });
      nextApp.canvas.style.width = '100%';
      nextApp.canvas.style.height = '100%';
      nextApp.canvas.style.display = 'block';
      nextApp.canvas.style.pointerEvents = 'none';

      const root = new PIXI.Container();
      const filter = new OpticalGlowFilter(config);
      nextApp.stage.addChild(root);
      nextApp.stage.filters = [filter];
      nextApp.stage.filterArea = nextApp.screen;

      app = nextApp;
      emitterRoot = root;
      glowFilter = filter;
      radialTexture = createRadialGlowTexture();
      mountToActiveScreen();
    })().catch(() => {
      appInitPromise = null;
    });
    return appInitPromise;
  };

  const disposeEmitterVisuals = (entry: InternalEmitter): void => {
    if (entry.sprite) {
      entry.sprite.removeFromParent();
      entry.sprite.destroy({ children: false, texture: false });
      entry.sprite = null;
    }
    if (entry.graphics) {
      entry.graphics.removeFromParent();
      entry.graphics.destroy();
      entry.graphics = null;
    }
    if (entry.canvasTexture) {
      entry.canvasTexture.destroy(false);
      entry.canvasTexture = null;
    }
  };

  const resolveRect = (entry: InternalEmitter): OpticalRect | null => {
    const target = entry.options.target;
    if (!target) return null;
    if (typeof target === 'function') return target();
    if (typeof HTMLCanvasElement !== 'undefined' && target instanceof HTMLCanvasElement) {
      const active = host.getActiveScreen();
      return { x: 0, y: 0, width: active.width, height: active.height, visible: true, alpha: 1 };
    }
    if (typeof target === 'object' && 'x' in target && 'width' in target && !(target instanceof Element)) {
      return target as OpticalRect;
    }
    const info = host.getLayerRect(target);
    if (!info) return null;
    const style = info.el ? getComputedStyle(info.el) : null;
    const cssOpacity = style ? parseFloat(style.opacity) : 1;
    const visible = info.visible && (!style || (style.display !== 'none' && style.visibility !== 'hidden' && cssOpacity > 0.01));
    return {
      x: info.x,
      y: info.y,
      width: info.width,
      height: info.height,
      visible,
      alpha: Number.isFinite(cssOpacity) ? cssOpacity : 1
    };
  };

  const ensureEmitterTexture = (entry: InternalEmitter): void => {
    if (entry.textureReady || entry.textureLoading || entry.resolvedMode !== 'texture') return;
    const target = entry.options.target;
    if (typeof target !== 'string' && !(target instanceof Element)) {
      entry.resolvedMode = 'shape';
      return;
    }
    const info = host.getLayerRect(target);
    const cacheKey = info?.assetVar || null;
    if (!cacheKey) {
      entry.resolvedMode = 'shape';
      return;
    }
    const cached = textureCache.get(cacheKey);
    if (cached) {
      entry.textureReady = true;
      if (entry.sprite) entry.sprite.texture = cached;
      return;
    }
    entry.textureLoading = true;
    void host
      .loadImage(target)
      .then(img => {
        entry.textureLoading = false;
        const tex = PIXI.Texture.from(img);
        textureCache.set(cacheKey, tex);
        entry.textureReady = true;
        if (emitters.get(entry.id) === entry && entry.sprite) {
          entry.sprite.texture = tex;
        }
      })
      .catch(() => {
        entry.textureLoading = false;
        entry.resolvedMode = 'shape';
      });
  };

  const isEntryOnScreen = (entry: InternalEmitter, active: ReturnType<VfxBridgeHost['getActiveScreen']>): boolean => {
    if (!active) return false;
    if (entry.screenEl) return entry.screenEl === active.screen;
    return entry.screenIndex === active.index;
  };

  const updateHighlightBox = (): void => {
    if (!highlightedId) {
      if (highlightBox) highlightBox.remove();
      highlightBox = null;
      return;
    }
    const entry = emitters.get(highlightedId);
    const active = host.getActiveScreen();
    if (!entry || !active?.stage || !isEntryOnScreen(entry, active)) {
      if (highlightBox) highlightBox.remove();
      highlightBox = null;
      return;
    }
    const rect = entry.lastRect || resolveRect(entry);
    if (!rect) return;
    if (!highlightBox) {
      highlightBox = document.createElement('div');
      highlightBox.className = 'vfx-light-highlight';
      highlightBox.style.cssText =
        'position:absolute;pointer-events:none;z-index:9999;border:2px dashed #80caff;' +
        'box-shadow:0 0 0 1px rgba(0,0,0,0.6),0 0 14px rgba(128,202,255,0.65);border-radius:6px;';
    }
    if (highlightBox.parentElement !== active.stage) active.stage.appendChild(highlightBox);
    highlightBox.style.left = rect.x + 'px';
    highlightBox.style.top = rect.y + 'px';
    highlightBox.style.width = Math.max(8, rect.width) + 'px';
    highlightBox.style.height = Math.max(8, rect.height) + 'px';
  };

  const hasActiveOnCurrentScreen = (): boolean => {
    if (!config.enabled) return false;
    const active = host.getActiveScreen();
    if (!active) return false;
    for (const entry of emitters.values()) {
      if (isEntryOnScreen(entry, active)) return true;
    }
    return false;
  };

  const renderFrame = (now: number): void => {
    rafId = 0;
    if (!config.enabled || document.visibilityState === 'hidden') {
      clearCanvas();
      return;
    }
    if (!app || !emitterRoot || !glowFilter) return;
    const active = host.getActiveScreen();
    if (!active || !active.lightMount) return;
    if (mountedScreenIndex !== active.index) mountToActiveScreen();

    glowFilter.syncConfig(config);
    const expired: string[] = [];
    let visibleCount = 0;

    for (const entry of emitters.values()) {
      if (!isEntryOnScreen(entry, active)) {
        if (entry.sprite) entry.sprite.visible = false;
        if (entry.graphics) entry.graphics.visible = false;
        continue;
      }

      let envelopeEnergy = 1;
      let envelopeScale = 1;
      if (entry.kind === 'pulse') {
        const progress = (now - entry.createdAt) / Math.max(60, entry.duration);
        if (progress >= 1) {
          expired.push(entry.id);
          continue;
        }
        const env = juiceEnvelope(progress);
        envelopeEnergy = env.energy;
        envelopeScale = env.scale;
      } else if (entry.options.pulseSpeed && entry.options.pulseSpeed > 0) {
        const amp = Math.min(0.85, Math.max(0, entry.options.pulseAmp ?? 0.22));
        const wave = 0.5 + 0.5 * Math.sin(((now - entry.createdAt) / 1000) * entry.options.pulseSpeed * Math.PI * 2);
        envelopeEnergy = 1 - amp + amp * 2 * wave;
      }

      if (typeof entry.options.dynamicEnergy === 'function') {
        const custom = Number(entry.options.dynamicEnergy());
        if (Number.isFinite(custom)) envelopeEnergy *= Math.max(0, custom);
      } else if (typeof entry.options.dynamicEnergy === 'number' && Number.isFinite(entry.options.dynamicEnergy)) {
        envelopeEnergy *= Math.max(0, entry.options.dynamicEnergy);
      }

      const rect = resolveRect(entry);
      entry.lastRect = rect;
      if (!rect || rect.visible === false || rect.width <= 0 || rect.height <= 0 || envelopeEnergy <= 0.004) {
        if (entry.sprite) entry.sprite.visible = false;
        if (entry.graphics) entry.graphics.visible = false;
        continue;
      }

      const alpha = Math.max(0, Math.min(2, (rect.alpha ?? 1) * (entry.options.intensity ?? 1) * envelopeEnergy));
      if (alpha <= 0.004) {
        if (entry.sprite) entry.sprite.visible = false;
        if (entry.graphics) entry.graphics.visible = false;
        continue;
      }
      visibleCount += 1;
      const pad = entry.options.padding ?? 0;
      const drawW = (rect.width + pad * 2) * envelopeScale * (rect.scale ?? 1);
      const drawH = (rect.height + pad * 2) * envelopeScale * (rect.scale ?? 1);
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;

      if (entry.resolvedMode === 'canvas' && entry.options.target instanceof HTMLCanvasElement) {
        if (!entry.canvasTexture) {
          entry.canvasTexture = PIXI.Texture.from(entry.options.target);
        } else {
          entry.canvasTexture.source.update();
        }
        if (!entry.sprite) {
          entry.sprite = new PIXI.Sprite(entry.canvasTexture);
          entry.sprite.blendMode = 'add';
          emitterRoot.addChild(entry.sprite);
        }
        entry.sprite.visible = true;
        entry.sprite.position.set(0, 0);
        entry.sprite.width = active.width;
        entry.sprite.height = active.height;
        entry.sprite.alpha = Math.min(1, alpha);
        entry.sprite.tint = 0xffffff;
      } else if (entry.resolvedMode === 'texture') {
        ensureEmitterTexture(entry);
        if (!entry.sprite) {
          entry.sprite = new PIXI.Sprite(radialTexture || PIXI.Texture.WHITE);
          entry.sprite.anchor.set(0.5);
          entry.sprite.blendMode = 'add';
          emitterRoot.addChild(entry.sprite);
        }
        entry.sprite.visible = true;
        entry.sprite.position.set(cx, cy);
        entry.sprite.width = drawW;
        entry.sprite.height = drawH;
        entry.sprite.tint = entry.colorNum;
        entry.sprite.alpha = Math.min(1, alpha);
      } else {
        const shape = entry.options.shape || 'rounded';
        if (shape === 'radial') {
          if (!entry.sprite) {
            entry.sprite = new PIXI.Sprite(radialTexture || PIXI.Texture.WHITE);
            entry.sprite.anchor.set(0.5);
            entry.sprite.blendMode = 'add';
            emitterRoot.addChild(entry.sprite);
          }
          entry.sprite.visible = true;
          entry.sprite.position.set(cx, cy);
          entry.sprite.width = drawW * 1.45;
          entry.sprite.height = drawH * 1.45;
          entry.sprite.tint = entry.colorNum;
          entry.sprite.alpha = Math.min(1, alpha);
        } else {
          if (!entry.graphics) {
            entry.graphics = new PIXI.Graphics();
            entry.graphics.blendMode = 'add';
            emitterRoot.addChild(entry.graphics);
          }
          entry.graphics.visible = true;
          const halfW = drawW / 2;
          const halfH = drawH / 2;
          const rad = Math.min(entry.options.radius ?? 10, halfW, halfH);
          const nextKey = `${shape}:${Math.round(drawW)}:${Math.round(drawH)}:${Math.round(rad)}:${entry.colorNum}`;
          if (entry.graphicsKey !== nextKey) {
            entry.graphicsKey = nextKey;
            entry.graphics.clear();
            if (shape === 'ellipse') {
              entry.graphics.ellipse(0, 0, halfW, halfH).fill({ color: entry.colorNum, alpha: 1 });
            } else {
              entry.graphics.roundRect(-halfW, -halfH, drawW, drawH, rad).fill({ color: entry.colorNum, alpha: 1 });
            }
          }
          entry.graphics.alpha = Math.min(1, alpha);
          entry.graphics.position.set(cx, cy);
        }
      }
    }

    if (expired.length > 0) {
      for (const id of expired) {
        const gone = emitters.get(id);
        if (gone) disposeEmitterVisuals(gone);
        emitters.delete(id);
      }
      notify();
    }

    if (visibleCount > 0) {
      glowFilter.enabled = true;
      app.render();
    } else {
      clearCanvas();
    }
    updateHighlightBox();

    if (hasActiveOnCurrentScreen()) {
      rafId = requestAnimationFrame(renderFrame);
    }
  };

  const kickLoop = (): void => {
    if (!hasActiveOnCurrentScreen()) {
      stopLoop();
      clearCanvas();
      return;
    }
    void ensureApp().then(() => {
      if (!rafId && hasActiveOnCurrentScreen()) {
        rafId = requestAnimationFrame(renderFrame);
      }
    });
  };

  const detectMode = (opts: EmitterRegisterOptions): 'texture' | 'shape' | 'canvas' => {
    if (opts.mode && opts.mode !== 'auto') return opts.mode;
    if (typeof HTMLCanvasElement !== 'undefined' && opts.target instanceof HTMLCanvasElement) return 'canvas';
    if (typeof opts.target === 'string' || opts.target instanceof Element) {
      const rect = host.getLayerRect(opts.target);
      if (rect && rect.assetVar) return 'texture';
    }
    return 'shape';
  };

  const upsert = (id: string, kind: 'persistent' | 'pulse', opts: EmitterPulseOptions): string => {
    const key = String(id || '').trim();
    if (!key) throw new Error('动态发光体必须提供非空唯一 id');
    activatedOnce = true;
    const prev = emitters.get(key);
    if (prev) disposeEmitterVisuals(prev);
    const colorNum = parseColorNumber(opts.color);
    const active = host.getActiveScreen();
    const explicitScreen = typeof opts.screen === 'number' && opts.screen > 0 ? opts.screen : 0;
    const screenIndex = explicitScreen || active?.index || 1;
    const entry: InternalEmitter = {
      id: key,
      kind,
      options: opts,
      resolvedMode: detectMode(opts),
      colorNum,
      colorHex: formatHexColor(colorNum),
      screenIndex,
      screenEl: explicitScreen ? null : (active?.screen || null),
      createdAt: performance.now(),
      duration: kind === 'pulse' ? Math.max(80, Number(opts.duration) || 620) : 0,
      sprite: null,
      graphics: null,
      graphicsKey: '',
      canvasTexture: null,
      textureReady: false,
      textureLoading: false,
      lastRect: null
    };
    emitters.set(key, entry);
    notify();
    kickLoop();
    return key;
  };

  host.onStageChange(() => {
    if (app) mountToActiveScreen();
    updateHighlightBox();
    if (hasActiveOnCurrentScreen()) kickLoop();
  });

  host.onScreenChange(() => {
    if (app) mountToActiveScreen();
    updateHighlightBox();
    kickLoop();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stopLoop();
    else kickLoop();
  });

  const controller = {
    presets: Object.freeze({ ...OPTICAL_LIGHT_PRESETS }),
    isActivated: () => activatedOnce || emitters.size > 0,
    isRunning: () => rafId !== 0,
    getConfig: (): OpticalLightConfig => ({ ...config }),
    configure: (patch: Partial<OpticalLightConfig>): OpticalLightConfig => {
      activatedOnce = true;
      if (patch && typeof patch === 'object') {
        if (patch.preset && patch.preset in OPTICAL_LIGHT_PRESETS) {
          config.preset = patch.preset;
          Object.assign(config, OPTICAL_LIGHT_PRESETS[patch.preset]);
        }
        if (typeof patch.enabled === 'boolean') config.enabled = patch.enabled;
        if (typeof patch.intensity === 'number') config.intensity = Math.max(0, Math.min(3, patch.intensity));
        if (typeof patch.spread === 'number') config.spread = Math.max(0.25, Math.min(3, patch.spread));
        if (typeof patch.falloff === 'number') config.falloff = Math.max(0.3, Math.min(3, patch.falloff));
        if (typeof patch.streakIntensity === 'number') config.streakIntensity = Math.max(0, Math.min(1.5, patch.streakIntensity));
        if (typeof patch.streakLength === 'number') config.streakLength = Math.max(0, Math.min(1.5, patch.streakLength));
        if (typeof patch.streakAngle === 'number') config.streakAngle = Math.max(-90, Math.min(90, patch.streakAngle));
        if (typeof patch.chromatic === 'number') config.chromatic = Math.max(0, Math.min(1.5, patch.chromatic));
        if (typeof patch.coreMix === 'number') config.coreMix = Math.max(0, Math.min(1.5, patch.coreMix));
      }
      if (glowFilter) glowFilter.syncConfig(config);
      notify();
      kickLoop();
      return { ...config };
    },
    setPreset: (name: OpticalPresetName): OpticalLightConfig => {
      if (!(name in OPTICAL_LIGHT_PRESETS)) return { ...config };
      return controller.configure({ preset: name });
    },
    setEnabled: (enabled: boolean): OpticalLightConfig => controller.configure({ enabled: Boolean(enabled) }),
    register: (id: string, opts: EmitterRegisterOptions): string => upsert(id, 'persistent', opts),
    pulse: (id: string, opts: EmitterPulseOptions): string => upsert(id, 'pulse', opts),
    unregister: (id: string): boolean => {
      const entry = emitters.get(id);
      if (!entry) return false;
      disposeEmitterVisuals(entry);
      emitters.delete(id);
      if (highlightedId === id) {
        highlightedId = null;
        updateHighlightBox();
      }
      notify();
      kickLoop();
      return true;
    },
    clear: (): void => {
      for (const entry of emitters.values()) disposeEmitterVisuals(entry);
      emitters.clear();
      highlightedId = null;
      updateHighlightBox();
      stopLoop();
      clearCanvas();
      notify();
    },
    list: (): EmitterSummary[] => {
      const active = host.getActiveScreen();
      return [...emitters.values()].map(entry => ({
        id: entry.id,
        kind: entry.kind,
        mode: entry.resolvedMode,
        color: entry.colorHex,
        intensity: entry.options.intensity ?? 1,
        screen: entry.screenIndex,
        active: config.enabled && isEntryOnScreen(entry, active)
      }));
    },
    highlight: (id: string | null): void => {
      highlightedId = id ? String(id) : null;
      updateHighlightBox();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };

  return controller;
}
