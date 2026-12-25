/**
 * Pigma GLB 模型包的纯函数校验与解析（#106）。
 *
 * Pigma 把一个模型放进图层的共享插件数据（namespace `ligma`）：
 * - `3d`：渲染设置 JSON（`model`／`file`／`rx`／`ry`／`rz`／`fov`／`scale`／`fit`／灯光…）；
 * - `3d-model`：base64 分块数；
 * - `3d-model-i`：整个 gzip 包的 base64 文本块。
 *
 * gzip 包 = 4 字节 LE 头长 + UTF-8 JSON 头 `{ main, files: [[name, size], ...] }`
 *          + 各文件原始字节顺序拼接。
 *
 * 这个模块只做纯数据工作：不读文件、不访问 Figma、不碰 DOM。UI 线程（浏览器）
 * 与 Node 测试共用同一份实现；gzip 解压走 Web 标准的 DecompressionStream。
 */

export type ModelIssueCategory = 'missing' | 'parse' | 'resource' | 'animation' | 'runtime';

export type ModelIssue = {
  nodeId: string;
  name: string;
  category: ModelIssueCategory;
  reason: string;
};

export type ModelAnimationSummary = {
  index: number;
  name: string;
  duration: number;
  channels: number;
  paths: string[];
};

export type ModelLimits = {
  /** 分块拼起来的 base64 字符上限（约 32 MiB → 24 MiB gzip）。 */
  maxBase64Chars: number;
  maxGzipBytes: number;
  /** gzip 解压后的 pack 总字节上限。 */
  maxPackBytes: number;
  maxGlbBytes: number;
  maxFiles: number;
  maxImages: number;
  maxImageBytes: number;
  maxTextures: number;
  maxMaterials: number;
  maxNodes: number;
  maxMeshes: number;
  maxSkins: number;
  maxScenes: number;
  maxAccessors: number;
  maxBufferViews: number;
  maxBuffers: number;
  maxAnimations: number;
  maxChannels: number;
  maxTriangles: number;
  /** 单个 accessor 的元素数上限，避免稀疏/超大 accessor 把运行时内存吃光。 */
  maxAccessorCount: number;
};

export const MODEL_LIMITS: ModelLimits = {
  maxBase64Chars: 32 * 1024 * 1024,
  maxGzipBytes: 24 * 1024 * 1024,
  maxPackBytes: 64 * 1024 * 1024,
  maxGlbBytes: 48 * 1024 * 1024,
  maxFiles: 256,
  maxImages: 64,
  maxImageBytes: 16 * 1024 * 1024,
  maxTextures: 256,
  maxMaterials: 256,
  maxNodes: 4096,
  maxMeshes: 1024,
  maxSkins: 256,
  maxScenes: 64,
  maxAccessors: 8192,
  maxBufferViews: 16384,
  maxBuffers: 64,
  maxAnimations: 128,
  maxChannels: 4096,
  maxTriangles: 2000000,
  maxAccessorCount: 4000000
};

/** 校验失败时统一抛这个错误：带分类与可读原因，UI 直接写进报告。 */
export class ModelError extends Error {
  category: ModelIssueCategory;
  constructor(category: ModelIssueCategory, message: string) {
    super(message);
    this.name = 'ModelError';
    this.category = category;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 纯 JS base64（不依赖 Buffer，浏览器 / Node 通用）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const step = 0x8000;
  for (let at = 0; at < bytes.length; at += step) {
    out += String.fromCharCode.apply(null, bytes.subarray(at, at + step) as unknown as number[]);
  }
  return btoa(out);
}

const BASE64_TEXT = /^[A-Za-z0-9+/]*={0,2}$/;

export function base64ToBytes(text: string, what = '模型数据'): Uint8Array {
  if (typeof text !== 'string' || text.length === 0) {
    throw new ModelError('missing', `${what}为空`);
  }
  if (text.length % 4 !== 0 || !BASE64_TEXT.test(text)) {
    throw new ModelError('parse', `${what}不是有效的 base64`);
  }
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new ModelError('parse', `${what}无法按 base64 解码`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * gzip 解压，并在解压过程中卡住输出上限（防 zip bomb）。
 * 用 Web 标准 DecompressionStream；浏览器与 Node 18+ 都可用。
 */
export async function gunzipAtMost(gzipBytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new ModelError('parse', '当前环境不支持 DecompressionStream，无法解压模型包');
  }
  let stream: ReadableStream<Uint8Array>;
  try {
    stream = new Blob([gzipBytes as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  } catch (error) {
    throw new ModelError('parse', `模型包 gzip 解压失败：${errorText(error)}`);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let result: ReadableStreamReadResult<Uint8Array>;
    try {
      result = await reader.read();
    } catch (error) {
      throw new ModelError('parse', `模型包 gzip 解压失败：${errorText(error)}`);
    }
    if (result.done) break;
    const value = result.value;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* 已经超限，取消失败不影响结论 */ }
      throw new ModelError('resource', `模型包解压后超过 ${formatBytes(maxBytes)} 上限`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

export type PackContents = {
  main: string;
  files: Map<string, Uint8Array>;
};

/** 解析已解压的 pack：4 字节头长 + JSON 头 + 文件字节，大小必须严丝合缝。 */
export function readPack(bytes: Uint8Array, limits: ModelLimits = MODEL_LIMITS): PackContents {
  if (bytes.byteLength > limits.maxPackBytes) {
    throw new ModelError('resource', `模型包解压后超过 ${formatBytes(limits.maxPackBytes)} 上限`);
  }
  if (bytes.byteLength < 4) throw new ModelError('parse', '模型包头缺失');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(0, true);
  if (headerLength === 0 || headerLength > bytes.byteLength - 4) {
    throw new ModelError('parse', `模型包头长度无效：${headerLength}`);
  }
  if (headerLength > limits.maxPackBytes) {
    throw new ModelError('resource', '模型包头超过大小上限');
  }
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)));
  } catch (error) {
    throw new ModelError('parse', `模型包头 JSON 无效：${errorText(error)}`);
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    throw new ModelError('parse', '模型包头不是对象');
  }
  const record = header as { main?: unknown; files?: unknown };
  if (typeof record.main !== 'string' || record.main.length === 0) {
    throw new ModelError('parse', '模型包头缺少主文件名');
  }
  if (!Array.isArray(record.files) || record.files.length === 0) {
    throw new ModelError('parse', '模型包头没有文件清单');
  }
  if (record.files.length > limits.maxFiles) {
    throw new ModelError('resource', `模型包文件数 ${record.files.length} 超过 ${limits.maxFiles} 上限`);
  }
  const files = new Map<string, Uint8Array>();
  let at = 4 + headerLength;
  for (let i = 0; i < record.files.length; i += 1) {
    const entry = record.files[i];
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new ModelError('parse', `模型包文件清单第 ${i} 项格式无效`);
    }
    const [name, size] = entry as [unknown, unknown];
    if (typeof name !== 'string' || name.length === 0) {
      throw new ModelError('parse', `模型包文件清单第 ${i} 项缺少文件名`);
    }
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      throw new ModelError('parse', `模型包文件「${name}」的大小无效`);
    }
    if (files.has(name)) throw new ModelError('parse', `模型包文件清单有重复文件名「${name}」`);
    if (at + size > bytes.byteLength) {
      throw new ModelError('parse', `模型包文件「${name}」的字节超出包尾`);
    }
    files.set(name, bytes.subarray(at, at + size));
    at += size;
  }
  if (at !== bytes.byteLength) {
    throw new ModelError('parse', `模型包文件大小之和与包长不一致（多出 ${bytes.byteLength - at} 字节）`);
  }
  if (!files.has(record.main)) {
    throw new ModelError('parse', `模型包头声明的主文件「${record.main}」不在文件清单里`);
  }
  if ((files.get(record.main) as Uint8Array).byteLength === 0) {
    throw new ModelError('parse', `模型主文件「${record.main}」为空`);
  }
  return { main: record.main, files };
}

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export type ParsedImage = {
  index: number;
  name: string;
  mimeType: string;
  /** bufferView = 嵌在 GLB 的 BIN 里；data-uri = 图片自己的 data URI；file = 来自模型包附件。 */
  source: 'bufferView' | 'data-uri' | 'file';
  bytes: Uint8Array;
};

export type ParsedModelCounts = {
  scenes: number;
  nodes: number;
  meshes: number;
  materials: number;
  textures: number;
  images: number;
  accessors: number;
  skins: number;
  animations: number;
  triangles: number;
};

export type ParsedModel = {
  /** glTF JSON（校验通过；生成器不再把它写进报告）。 */
  json: Record<string, unknown>;
  bin: Uint8Array | null;
  buffers: Uint8Array[];
  images: ParsedImage[];
  /** GLB 之外的附件（来自图层包的 files），供离线运行时解析 URI。 */
  attachments: Map<string, Uint8Array>;
  animations: ModelAnimationSummary[];
  counts: ParsedModelCounts;
};

const GLTF_BYTE = 5120;
const GLTF_UNSIGNED_BYTE = 5121;
const GLTF_SHORT = 5122;
const GLTF_UNSIGNED_SHORT = 5123;
const GLTF_UNSIGNED_INT = 5125;
const GLTF_FLOAT = 5126;

const GLTF_TRIANGLES = 4;
const GLTF_TRIANGLE_STRIP = 5;
const GLTF_TRIANGLE_FAN = 6;

const COMPONENT_SIZE: Record<number, number> = {
  [GLTF_BYTE]: 1,
  [GLTF_UNSIGNED_BYTE]: 1,
  [GLTF_SHORT]: 2,
  [GLTF_UNSIGNED_SHORT]: 2,
  [GLTF_UNSIGNED_INT]: 4,
  [GLTF_FLOAT]: 4
};
const ACCESSOR_COMPONENTS: Record<string, number> = {
  SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16
};
const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
};
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

function isObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value: unknown, what: string): any[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ModelError('parse', `${what} 不是数组`);
  return value;
}

function indexOf(value: unknown, length: number, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= length) {
    throw new ModelError('parse', `${what} 引用了不存在的索引：${String(value)}`);
  }
  return value;
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'image/webp';
  return null;
}

function mimeFromName(name: string): string | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(name);
  return match ? (MIME_BY_EXTENSION[match[1].toLowerCase()] ?? null) : null;
}

function decodeDataUri(uri: string, what: string, maxBytes: number): { mime: string; bytes: Uint8Array } {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new ModelError('parse', `${what} 的 data URI 格式无效`);
  const meta = uri.slice(5, comma);
  const data = uri.slice(comma + 1);
  if (!/;base64$/i.test(meta)) throw new ModelError('parse', `${what} 的 data URI 只支持 base64 编码`);
  if (data.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    throw new ModelError('resource', `${what} 的 data URI 超过 ${formatBytes(maxBytes)} 上限`);
  }
  const bytes = base64ToBytes(data, what);
  if (bytes.byteLength > maxBytes) throw new ModelError('resource', `${what} 超过 ${formatBytes(maxBytes)} 上限`);
  return { mime: meta.replace(/;base64$/i, '') || 'application/octet-stream', bytes };
}

function isForbiddenUri(uri: string): boolean {
  return /^https?:\/\//i.test(uri) || uri.startsWith('//');
}

function hasOtherScheme(uri: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(uri);
  return !!match && match[1].toLowerCase() !== 'data';
}

export type GlbOptions = {
  /** 图层包 files：GLB 的外部 URI 与设置里选用的贴图只从这里解析。 */
  files?: ReadonlyMap<string, Uint8Array>;
  limits?: Partial<ModelLimits>;
};

/**
 * 严格解析并校验 GLB（glTF 2.0 二进制）。
 * 抛 ModelError（category 区分 parse / resource）；返回已解析的 buffers、images 与动画摘要。
 */
export function parseGlb(bytes: Uint8Array, options: GlbOptions = {}): ParsedModel {
  const limits: ModelLimits = { ...MODEL_LIMITS, ...(options.limits ?? {}) };
  const files = options.files ?? new Map<string, Uint8Array>();

  if (bytes.byteLength > limits.maxGlbBytes) {
    throw new ModelError('resource', `GLB 文件 ${formatBytes(bytes.byteLength)} 超过 ${formatBytes(limits.maxGlbBytes)} 上限`);
  }
  if (bytes.byteLength < 20) throw new ModelError('parse', 'GLB 文件过短');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new ModelError('parse', 'GLB 魔数不是 glTF');
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION) throw new ModelError('parse', `不支持的 GLB 版本 ${version}（仅 glTF 2.0）`);
  const declaredLength = view.getUint32(8, true);
  if (declaredLength !== bytes.byteLength) {
    throw new ModelError('parse', `GLB 声明长度 ${declaredLength} 与实际字节 ${bytes.byteLength} 不一致`);
  }

  let jsonBytes: Uint8Array | null = null;
  let bin: Uint8Array | null = null;
  let offset = 12;
  let chunkIndex = 0;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) throw new ModelError('parse', 'GLB 分块头越界');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    if (length % 4 !== 0) throw new ModelError('parse', 'GLB 分块长度未按 4 字节对齐');
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.byteLength) throw new ModelError('parse', 'GLB 分块越界');
    if (chunkIndex === 0 && type !== CHUNK_JSON) throw new ModelError('parse', 'GLB 第一个分块必须是 JSON');
    if (type === CHUNK_JSON) {
      if (jsonBytes) throw new ModelError('parse', 'GLB 有两个 JSON 分块');
      jsonBytes = bytes.subarray(start, end);
    } else if (type === CHUNK_BIN) {
      if (bin) throw new ModelError('parse', 'GLB 有两个 BIN 分块');
      bin = bytes.subarray(start, end);
    }
    offset = end;
    chunkIndex += 1;
  }
  if (offset !== bytes.byteLength) throw new ModelError('parse', 'GLB 分块没有严丝合缝地铺满文件');
  if (!jsonBytes) throw new ModelError('parse', 'GLB 缺少 JSON 分块');

  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch (error) {
    throw new ModelError('parse', `GLB 的 JSON 分块无法解析：${errorText(error)}`);
  }
  if (!isObject(json)) throw new ModelError('parse', 'GLB 的 JSON 分块不是对象');
  const asset = json.asset;
  if (!isObject(asset) || typeof asset.version !== 'string' || !asset.version.startsWith('2.')) {
    throw new ModelError('parse', '不是 glTF 2.0 模型（asset.version 缺失或不是 2.x）');
  }
  const required = asArray(json.extensionsRequired, 'extensionsRequired');
  for (const name of required) {
    if (
      typeof name === 'string' &&
      /draco|meshopt|basisu|KHR_texture_basisu/i.test(name)
    ) {
      throw new ModelError('resource', `需要不支持的 glTF 扩展：${name}`);
    }
  }

  const buffersJson = asArray(json.buffers, 'buffers');
  const bufferViews = asArray(json.bufferViews, 'bufferViews');
  const accessors = asArray(json.accessors, 'accessors');
  const imagesJson = asArray(json.images, 'images');
  const texturesJson = asArray(json.textures, 'textures');
  const materialsJson = asArray(json.materials, 'materials');
  const meshesJson = asArray(json.meshes, 'meshes');
  const nodesJson = asArray(json.nodes, 'nodes');
  const skinsJson = asArray(json.skins, 'skins');
  const scenesJson = asArray(json.scenes, 'scenes');
  const animationsJson = asArray(json.animations, 'animations');

  const checkCount = (value: unknown, max: number, what: string): void => {
    if (!Array.isArray(value) || value.length > max) {
      throw new ModelError('resource', `${what} 数量 ${Array.isArray(value) ? value.length : '?'} 超过 ${max} 上限`);
    }
  };
  checkCount(buffersJson, limits.maxBuffers, 'buffers');
  checkCount(bufferViews, limits.maxBufferViews, 'bufferViews');
  checkCount(accessors, limits.maxAccessors, 'accessors');
  checkCount(imagesJson, limits.maxImages, 'images');
  checkCount(texturesJson, limits.maxTextures, 'textures');
  checkCount(materialsJson, limits.maxMaterials, 'materials');
  checkCount(meshesJson, limits.maxMeshes, 'meshes');
  checkCount(nodesJson, limits.maxNodes, 'nodes');
  checkCount(skinsJson, limits.maxSkins, 'skins');
  checkCount(scenesJson, limits.maxScenes, 'scenes');
  checkCount(animationsJson, limits.maxAnimations, 'animations');

  if (buffersJson.length === 0) throw new ModelError('parse', 'GLB 没有 buffers');

  const attachments = new Map<string, Uint8Array>();

  /** 只允许 data URI 或图层包 files 里的相对附件；外链一律禁止。 */
  const resolveUri = (uri: string, what: string, maxBytes: number): Uint8Array => {
    if (isForbiddenUri(uri)) {
      throw new ModelError('resource', `${what} 使用了外链 URI（离线导出禁止 http/https/协议相对地址）：${uri.slice(0, 120)}`);
    }
    if (uri.startsWith('data:')) return decodeDataUri(uri, what, maxBytes).bytes;
    if (hasOtherScheme(uri)) {
      throw new ModelError('resource', `${what} 使用了不支持的 URI 协议：${uri.slice(0, 120)}`);
    }
    let name = uri;
    try { name = decodeURIComponent(uri); } catch { /* 保留原样 */ }
    const found = files.get(uri) ?? files.get(name);
    if (!found) {
      throw new ModelError('resource', `${what} 引用的附件在模型包里缺失：${uri}`);
    }
    if (found.byteLength > maxBytes) {
      throw new ModelError('resource', `附件「${uri}」${formatBytes(found.byteLength)} 超过 ${formatBytes(maxBytes)} 上限`);
    }
    attachments.set(uri, found);
    return found;
  };

  // ---- buffers ----
  const buffers: Uint8Array[] = [];
  for (let i = 0; i < buffersJson.length; i += 1) {
    const buffer = buffersJson[i];
    if (!isObject(buffer)) throw new ModelError('parse', `buffers[${i}] 不是对象`);
    if (typeof buffer.byteLength !== 'number' || !Number.isSafeInteger(buffer.byteLength) || buffer.byteLength < 0) {
      throw new ModelError('parse', `buffers[${i}].byteLength 无效`);
    }
    if (buffer.byteLength > limits.maxGlbBytes * 2) {
      throw new ModelError('resource', `buffers[${i}] 超过大小上限`);
    }
    let data: Uint8Array | null = null;
    if (buffer.uri === undefined) {
      if (i !== 0 || !bin) throw new ModelError('parse', 'GLB 的 buffer 没有 uri，但缺少内嵌 BIN 分块');
      data = bin;
    } else if (typeof buffer.uri === 'string') {
      data = resolveUri(buffer.uri, `buffers[${i}]`, limits.maxGlbBytes * 2);
    } else {
      throw new ModelError('parse', `buffers[${i}].uri 无效`);
    }
    if (!data || data.byteLength < buffer.byteLength) {
      throw new ModelError('parse', `buffers[${i}] 的实际字节少于声明的 byteLength`);
    }
    buffers.push(data.subarray(0, buffer.byteLength));
  }

  // ---- bufferViews ----
  type ViewInfo = { buffer: number; byteOffset: number; byteLength: number; byteStride: number };
  const views: ViewInfo[] = [];
  for (let i = 0; i < bufferViews.length; i += 1) {
    const item = bufferViews[i];
    if (!isObject(item)) throw new ModelError('parse', `bufferViews[${i}] 不是对象`);
    const buffer = indexOf(item.buffer, buffers.length, `bufferViews[${i}].buffer`);
    const byteOffset = item.byteOffset ?? 0;
    if (!Number.isSafeInteger(byteOffset) || byteOffset < 0) throw new ModelError('parse', `bufferViews[${i}].byteOffset 无效`);
    if (!Number.isSafeInteger(item.byteLength) || item.byteLength <= 0) throw new ModelError('parse', `bufferViews[${i}].byteLength 无效`);
    if (byteOffset + item.byteLength > buffers[buffer].byteLength) {
      throw new ModelError('parse', `bufferViews[${i}] 超出 buffer 范围`);
    }
    let stride = 0;
    if (item.byteStride !== undefined) {
      if (!Number.isSafeInteger(item.byteStride) || item.byteStride < 4 || item.byteStride > 252 || item.byteStride % 4 !== 0) {
        throw new ModelError('parse', `bufferViews[${i}].byteStride 无效`);
      }
      stride = item.byteStride;
    }
    views.push({ buffer, byteOffset, byteLength: item.byteLength, byteStride: stride });
  }

  // ---- accessors ----
  type AccessorInfo = { index: number; componentType: number; type: string; count: number; components: number; normalized: boolean };
  const accessorInfos: AccessorInfo[] = [];
  for (let i = 0; i < accessors.length; i += 1) {
    const item = accessors[i];
    if (!isObject(item)) throw new ModelError('parse', `accessors[${i}] 不是对象`);
    const componentType = item.componentType;
    const type = item.type;
    if (typeof componentType !== 'number' || !(componentType in COMPONENT_SIZE)) {
      throw new ModelError('parse', `accessors[${i}].componentType 无效`);
    }
    if (typeof type !== 'string' || !(type in ACCESSOR_COMPONENTS)) {
      throw new ModelError('parse', `accessors[${i}].type 无效`);
    }
    if (!Number.isSafeInteger(item.count) || item.count < 0) throw new ModelError('parse', `accessors[${i}].count 无效`);
    if (item.count > limits.maxAccessorCount) {
      throw new ModelError('resource', `accessors[${i}].count=${item.count} 超过 ${limits.maxAccessorCount} 上限`);
    }
    const components = ACCESSOR_COMPONENTS[type];
    const size = COMPONENT_SIZE[componentType] * components;
    const normalized = item.normalized === true;
    if (item.bufferView !== undefined) {
      const viewIndex = indexOf(item.bufferView, views.length, `accessors[${i}].bufferView`);
      const viewInfo = views[viewIndex];
      const byteOffset = item.byteOffset ?? 0;
      if (!Number.isSafeInteger(byteOffset) || byteOffset < 0) throw new ModelError('parse', `accessors[${i}].byteOffset 无效`);
      if (item.count > 0) {
        const stride = viewInfo.byteStride || size;
        const last = byteOffset + (item.count - 1) * stride + size;
        if (last > viewInfo.byteLength) throw new ModelError('parse', `accessors[${i}] 超出 bufferView 范围`);
        if ((viewInfo.byteOffset + byteOffset) % COMPONENT_SIZE[componentType] !== 0) {
          throw new ModelError('parse', `accessors[${i}] 没有按组件大小对齐`);
        }
      }
    }
    if (item.sparse !== undefined) {
      const sparse = item.sparse;
      if (!isObject(sparse) || !Number.isSafeInteger(sparse.count) || sparse.count < 0 || sparse.count > item.count) {
        throw new ModelError('parse', `accessors[${i}].sparse 无效`);
      }
      if (sparse.count > 0) {
        const indices = sparse.indices;
        const values = sparse.values;
        if (!isObject(indices) || !isObject(values)) throw new ModelError('parse', `accessors[${i}].sparse 缺少 indices/values`);
        if (![GLTF_UNSIGNED_BYTE, GLTF_UNSIGNED_SHORT, GLTF_UNSIGNED_INT].includes(indices.componentType)) throw new ModelError('parse', `accessors[${i}].sparse.indices 类型无效`);
        const iv = views[indexOf(indices.bufferView, views.length, `accessors[${i}].sparse.indices.bufferView`)];
        const vv = views[indexOf(values.bufferView, views.length, `accessors[${i}].sparse.values.bufferView`)];
        const isize = COMPONENT_SIZE[indices.componentType];
        if ((indices.byteOffset ?? 0) + sparse.count * isize > iv.byteLength) throw new ModelError('parse', `accessors[${i}].sparse.indices 越界`);
        if ((values.byteOffset ?? 0) + sparse.count * size > vv.byteLength) throw new ModelError('parse', `accessors[${i}].sparse.values 越界`);
      }
    }
    accessorInfos.push({ index: i, componentType, type, count: item.count, components, normalized });
  }

  /** 读取 accessor 的全部 float 值（只用于动画时间轴等 FLOAT accessor）。 */
  const readFloats = (accessorIndex: number): Float32Array => {
    const item = accessors[accessorIndex];
    const info = accessorInfos[accessorIndex];
    if (info.componentType !== GLTF_FLOAT) throw new ModelError('parse', `accessors[${accessorIndex}] 不是 FLOAT`);
    const out = new Float32Array(info.count * info.components);
    if (item.bufferView === undefined) return out;
    const viewInfo = views[item.bufferView];
    const base = buffers[viewInfo.buffer];
    const data = new DataView(base.buffer, base.byteOffset + viewInfo.byteOffset + (item.byteOffset ?? 0));
    const stride = viewInfo.byteStride || info.components * 4;
    for (let i = 0; i < info.count; i += 1) {
      for (let c = 0; c < info.components; c += 1) {
        out[i * info.components + c] = data.getFloat32(i * stride + c * 4, true);
      }
    }
    return out;
  };

  // ---- images ----
  const images: ParsedImage[] = [];
  let totalImageBytes = 0;
  for (let i = 0; i < imagesJson.length; i += 1) {
    const image = imagesJson[i];
    if (!isObject(image)) throw new ModelError('parse', `images[${i}] 不是对象`);
    let data: Uint8Array | null = null;
    let source: ParsedImage['source'] = 'bufferView';
    let mime = typeof image.mimeType === 'string' ? image.mimeType : '';
    if (image.bufferView !== undefined) {
      const viewIndex = indexOf(image.bufferView, views.length, `images[${i}].bufferView`);
      const viewInfo = views[viewIndex];
      if (viewInfo.byteStride) throw new ModelError('parse', `images[${i}] 的 bufferView 不能交错`);
      const base = buffers[viewInfo.buffer];
      data = base.subarray(viewInfo.byteOffset, viewInfo.byteOffset + viewInfo.byteLength);
    } else if (typeof image.uri === 'string') {
      source = image.uri.startsWith('data:') ? 'data-uri' : 'file';
      if (image.uri.startsWith('data:')) {
        const decoded = decodeDataUri(image.uri, `images[${i}]`, limits.maxImageBytes);
        data = decoded.bytes;
        if (!mime) mime = decoded.mime;
      } else {
        data = resolveUri(image.uri, `images[${i}]`, limits.maxImageBytes);
        if (!mime) mime = mimeFromName(image.uri) ?? '';
      }
    }
    if (!data || data.byteLength === 0) {
      throw new ModelError('resource', `images[${i}] 没有可用的像素数据${image.uri ? `（${String(image.uri).slice(0, 80)}）` : ''}`);
    }
    if (data.byteLength > limits.maxImageBytes) {
      throw new ModelError('resource', `images[${i}] 的贴图 ${formatBytes(data.byteLength)} 超过 ${formatBytes(limits.maxImageBytes)} 上限`);
    }
    totalImageBytes += data.byteLength;
    if (totalImageBytes > limits.maxImageBytes * 4) {
      throw new ModelError('resource', '贴图总大小超过上限');
    }
    const sniffed = sniffImageMime(data);
    if (!sniffed) {
      throw new ModelError('resource', `images[${i}] 的贴图格式不是 PNG/JPEG/WebP${mime ? `（声明 ${mime}）` : ''}`);
    }
    if (mime && !SUPPORTED_IMAGE_MIME.has(mime.toLowerCase())) {
      throw new ModelError('resource', `images[${i}] 声明了不支持的图片类型：${mime}`);
    }
    images.push({
      index: i,
      name: typeof image.name === 'string' ? image.name : `image ${i}`,
      mimeType: sniffed,
      source,
      bytes: data
    });
  }

  // ---- textures ----
  for (let i = 0; i < texturesJson.length; i += 1) {
    const texture = texturesJson[i];
    if (!isObject(texture)) throw new ModelError('parse', `textures[${i}] 不是对象`);
    let sourceIndex = texture.source;
    const ext = isObject(texture.extensions) ? texture.extensions.EXT_texture_webp : undefined;
    if (sourceIndex === undefined && isObject(ext)) sourceIndex = ext.source;
    if (sourceIndex === undefined) {
      throw new ModelError('resource', `textures[${i}] 没有图片源`);
    }
    const source = indexOf(sourceIndex, images.length, `textures[${i}].source`);
    if (!images[source]) throw new ModelError('resource', `textures[${i}] 引用的图片 ${source} 没有像素数据`);
  }

  // ---- materials ----
  for (let i = 0; i < materialsJson.length; i += 1) {
    const material = materialsJson[i];
    if (!isObject(material)) throw new ModelError('parse', `materials[${i}] 不是对象`);
    if (material.alphaMode !== undefined && !['OPAQUE', 'MASK', 'BLEND'].includes(material.alphaMode)) {
      throw new ModelError('parse', `materials[${i}].alphaMode 无效：${String(material.alphaMode)}`);
    }
    if (material.alphaCutoff !== undefined && (typeof material.alphaCutoff !== 'number' || !Number.isFinite(material.alphaCutoff))) {
      throw new ModelError('parse', `materials[${i}].alphaCutoff 无效`);
    }
    if (material.pbrMetallicRoughness !== undefined) {
      const pbr = material.pbrMetallicRoughness;
      if (!isObject(pbr)) throw new ModelError('parse', `materials[${i}].pbrMetallicRoughness 不是对象`);
      if (pbr.baseColorFactor !== undefined) {
        if (!Array.isArray(pbr.baseColorFactor) || pbr.baseColorFactor.length !== 4 || !pbr.baseColorFactor.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) {
          throw new ModelError('parse', `materials[${i}].baseColorFactor 无效`);
        }
      }
      if (pbr.baseColorTexture !== undefined) {
        const info = pbr.baseColorTexture;
        if (!isObject(info)) throw new ModelError('parse', `materials[${i}].baseColorTexture 不是对象`);
        const textureIndex = indexOf(info.index, texturesJson.length, `materials[${i}].baseColorTexture.index`);
        if (info.index === undefined || !texturesJson[textureIndex]) {
          throw new ModelError('resource', `materials[${i}] 的 baseColorTexture 引用了不存在的纹理`);
        }
        if (info.texCoord !== undefined && info.texCoord !== 0) {
          throw new ModelError('resource', `materials[${i}] 使用了不支持的纹理坐标 TEXCOORD_${info.texCoord}`);
        }
      }
    }
  }

  // ---- meshes ----
  let triangles = 0;
  const attrType = (accessorIndex: unknown, what: string): AccessorInfo => {
    const index = indexOf(accessorIndex, accessors.length, what);
    return accessorInfos[index];
  };
  for (let i = 0; i < meshesJson.length; i += 1) {
    const mesh = meshesJson[i];
    if (!isObject(mesh) || !Array.isArray(mesh.primitives) || mesh.primitives.length === 0) {
      throw new ModelError('parse', `meshes[${i}] 缺少 primitives`);
    }
    for (let p = 0; p < mesh.primitives.length; p += 1) {
      const primitive = mesh.primitives[p];
      const what = `meshes[${i}].primitives[${p}]`;
      if (!isObject(primitive) || !isObject(primitive.attributes)) throw new ModelError('parse', `${what} 缺少 attributes`);
      const attributes = primitive.attributes;
      if (attributes.POSITION === undefined) throw new ModelError('parse', `${what} 缺少 POSITION`);
      const position = attrType(attributes.POSITION, `${what}.attributes.POSITION`);
      if (position.type !== 'VEC3' || position.componentType !== GLTF_FLOAT) throw new ModelError('parse', `${what} 的 POSITION 不是 FLOAT VEC3`);
      if (attributes.NORMAL !== undefined) {
        const normal = attrType(attributes.NORMAL, `${what}.attributes.NORMAL`);
        if (normal.type !== 'VEC3' || normal.componentType !== GLTF_FLOAT) throw new ModelError('parse', `${what} 的 NORMAL 不是 FLOAT VEC3`);
        if (normal.count !== position.count) throw new ModelError('parse', `${what} 的 NORMAL 数量与 POSITION 不一致`);
      }
      if (attributes.TEXCOORD_0 !== undefined) {
        const uv = attrType(attributes.TEXCOORD_0, `${what}.attributes.TEXCOORD_0`);
        if (uv.type !== 'VEC2') throw new ModelError('parse', `${what} 的 TEXCOORD_0 不是 VEC2`);
        if (![GLTF_FLOAT, GLTF_UNSIGNED_BYTE, GLTF_UNSIGNED_SHORT].includes(uv.componentType)) throw new ModelError('parse', `${what} 的 TEXCOORD_0 组件类型不支持`);
      }
      if (attributes.JOINTS_0 !== undefined) {
        const joints = attrType(attributes.JOINTS_0, `${what}.attributes.JOINTS_0`);
        if (joints.type !== 'VEC4' || ![GLTF_UNSIGNED_BYTE, GLTF_UNSIGNED_SHORT].includes(joints.componentType)) throw new ModelError('parse', `${what} 的 JOINTS_0 类型不支持`);
      }
      if (attributes.WEIGHTS_0 !== undefined) {
        const weights = attrType(attributes.WEIGHTS_0, `${what}.attributes.WEIGHTS_0`);
        if (weights.type !== 'VEC4' || ![GLTF_FLOAT, GLTF_UNSIGNED_BYTE, GLTF_UNSIGNED_SHORT].includes(weights.componentType)) throw new ModelError('parse', `${what} 的 WEIGHTS_0 类型不支持`);
      }
      if (primitive.material !== undefined) indexOf(primitive.material, materialsJson.length, `${what}.material`);
      const mode = primitive.mode ?? GLTF_TRIANGLES;
      if (mode !== GLTF_TRIANGLES && mode !== GLTF_TRIANGLE_STRIP && mode !== GLTF_TRIANGLE_FAN) {
        throw new ModelError('resource', `${what} 的图元模式 ${String(mode)} 不是三角形（仅支持 TRIANGLES/STRIP/FAN）`);
      }
      let count = position.count;
      if (primitive.indices !== undefined) {
        const indices = attrType(primitive.indices, `${what}.indices`);
        if (indices.type !== 'SCALAR' || ![GLTF_UNSIGNED_BYTE, GLTF_UNSIGNED_SHORT, GLTF_UNSIGNED_INT].includes(indices.componentType)) {
          throw new ModelError('parse', `${what} 的 indices 不是无符号整型标量`);
        }
        count = indices.count;
        if (mode === GLTF_TRIANGLES && count % 3 !== 0) throw new ModelError('parse', `${what} 的索引数 ${count} 不是 3 的倍数`);
      } else {
        if (mode === GLTF_TRIANGLES && count % 3 !== 0) throw new ModelError('parse', `${what} 的顶点数 ${count} 不是 3 的倍数`);
      }
      if (count < 3) throw new ModelError('parse', `${what} 没有三角形`);
      if (mode === GLTF_TRIANGLES) triangles += count / 3;
      else triangles += Math.max(0, count - 2);
      if (triangles > limits.maxTriangles) throw new ModelError('resource', '三角形总数超过上限');
    }
  }
  if (triangles === 0) throw new ModelError('resource', '模型没有可渲染的三角形几何');

  // ---- nodes ----
  for (let i = 0; i < nodesJson.length; i += 1) {
    const node = nodesJson[i];
    if (!isObject(node)) throw new ModelError('parse', `nodes[${i}] 不是对象`);
    if (node.mesh !== undefined) indexOf(node.mesh, meshesJson.length, `nodes[${i}].mesh`);
    if (node.skin !== undefined) indexOf(node.skin, skinsJson.length, `nodes[${i}].skin`);
    if (node.children !== undefined) {
      if (!Array.isArray(node.children) || node.children.length > limits.maxNodes) throw new ModelError('parse', `nodes[${i}].children 无效`);
      for (const child of node.children) indexOf(child, nodesJson.length, `nodes[${i}].children`);
    }
    if (node.matrix !== undefined) {
      if (!Array.isArray(node.matrix) || node.matrix.length !== 16 || !node.matrix.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) {
        throw new ModelError('parse', `nodes[${i}].matrix 无效`);
      }
    }
    if (node.translation !== undefined && (!Array.isArray(node.translation) || node.translation.length !== 3)) throw new ModelError('parse', `nodes[${i}].translation 无效`);
    if (node.rotation !== undefined && (!Array.isArray(node.rotation) || node.rotation.length !== 4)) throw new ModelError('parse', `nodes[${i}].rotation 无效`);
    if (node.scale !== undefined && (!Array.isArray(node.scale) || node.scale.length !== 3)) throw new ModelError('parse', `nodes[${i}].scale 无效`);
  }
  // 节点层级循环检查（Three.js / Pigma 都会在环上死循环）。
  const nodeState = new Uint8Array(nodesJson.length);
  const visitNode = (index: number): void => {
    if (nodeState[index] === 1) throw new ModelError('parse', '节点层级存在循环');
    if (nodeState[index] === 2) return;
    nodeState[index] = 1;
    for (const child of (nodesJson[index].children ?? []) as number[]) visitNode(child);
    nodeState[index] = 2;
  };
  for (let i = 0; i < nodesJson.length; i += 1) visitNode(i);

  // ---- skins ----
  for (let i = 0; i < skinsJson.length; i += 1) {
    const skin = skinsJson[i];
    if (!isObject(skin) || !Array.isArray(skin.joints) || skin.joints.length === 0) {
      throw new ModelError('parse', `skins[${i}].joints 无效`);
    }
    for (const joint of skin.joints) indexOf(joint, nodesJson.length, `skins[${i}].joints`);
    if (skin.inverseBindMatrices !== undefined) {
      const info = attrType(skin.inverseBindMatrices, `skins[${i}].inverseBindMatrices`);
      if (info.type !== 'MAT4' || info.componentType !== GLTF_FLOAT) throw new ModelError('parse', `skins[${i}].inverseBindMatrices 不是 FLOAT MAT4`);
      if (info.count < skin.joints.length) throw new ModelError('parse', `skins[${i}].inverseBindMatrices 数量不足`);
    }
  }

  // ---- scenes ----
  for (let i = 0; i < scenesJson.length; i += 1) {
    const scene = scenesJson[i];
    if (!isObject(scene)) throw new ModelError('parse', `scenes[${i}] 不是对象`);
    if (scene.nodes !== undefined) {
      if (!Array.isArray(scene.nodes)) throw new ModelError('parse', `scenes[${i}].nodes 无效`);
      for (const node of scene.nodes) indexOf(node, nodesJson.length, `scenes[${i}].nodes`);
    }
  }

  // ---- animations ----
  const animations: ModelAnimationSummary[] = [];
  let totalChannels = 0;
  for (let a = 0; a < animationsJson.length; a += 1) {
    const animation = animationsJson[a];
    if (!isObject(animation)) throw new ModelError('parse', `animations[${a}] 不是对象`);
    if (!Array.isArray(animation.channels) || animation.channels.length === 0) throw new ModelError('parse', `animations[${a}] 没有 channels`);
    if (!Array.isArray(animation.samplers) || animation.samplers.length === 0) throw new ModelError('parse', `animations[${a}] 没有 samplers`);
    totalChannels += animation.channels.length;
    if (totalChannels > limits.maxChannels) throw new ModelError('resource', `动画通道总数超过 ${limits.maxChannels} 上限`);
    let duration = 0;
    let channels = 0;
    const paths = new Set<string>();
    for (let c = 0; c < animation.channels.length; c += 1) {
      const channel = animation.channels[c];
      const what = `animations[${a}].channels[${c}]`;
      if (!isObject(channel)) throw new ModelError('parse', `${what} 不是对象`);
      indexOf(channel.sampler, animation.samplers.length, `${what}.sampler`);
      if (!isObject(channel.target)) throw new ModelError('parse', `${what}.target 无效`);
      indexOf(channel.target.node, nodesJson.length, `${what}.target.node`);
      const path = channel.target.path;
      if (path !== 'translation' && path !== 'rotation' && path !== 'scale') {
        throw new ModelError('resource', `${what} 的动画路径「${String(path)}」暂不支持（仅 translation/rotation/scale）`);
      }
      paths.add(path);
      const sampler = animation.samplers[channel.sampler];
      if (!isObject(sampler)) throw new ModelError('parse', `${what} 的 sampler 无效`);
      const interpolation = sampler.interpolation ?? 'LINEAR';
      if (!['LINEAR', 'STEP', 'CUBICSPLINE'].includes(interpolation)) {
        throw new ModelError('parse', `${what} 的插值方式无效：${String(interpolation)}`);
      }
      const input = attrType(sampler.input, `${what}.sampler.input`);
      if (input.type !== 'SCALAR' || input.componentType !== GLTF_FLOAT) throw new ModelError('parse', `${what} 的时间轴不是 FLOAT SCALAR`);
      if (input.count === 0) throw new ModelError('parse', `${what} 的时间轴为空`);
      const output = attrType(sampler.output, `${what}.sampler.output`);
      const wantedType = path === 'rotation' ? 'VEC4' : 'VEC3';
      if (output.type !== wantedType || output.componentType !== GLTF_FLOAT) throw new ModelError('parse', `${what} 的输出不是 FLOAT ${wantedType}`);
      if (output.count !== input.count * (interpolation === 'CUBICSPLINE' ? 3 : 1)) {
        throw new ModelError('parse', `${what} 的输出数量与输入时间点不匹配`);
      }
      const times = readFloats(sampler.input);
      for (let k = 0; k < times.length; k += 1) {
        if (!Number.isFinite(times[k]) || times[k] < 0) throw new ModelError('parse', `${what} 的时间轴包含无效时间`);
        if (times[k] > duration) duration = times[k];
      }
      channels += 1;
    }
    animations.push({
      index: a,
      name: typeof animation.name === 'string' && animation.name.trim() ? animation.name : `动画 ${a + 1}`,
      duration: Math.round(duration * 1e6) / 1e6,
      channels,
      paths: [...paths]
    });
  }

  return {
    json: json as Record<string, unknown>,
    bin,
    buffers,
    images,
    attachments,
    animations,
    counts: {
      scenes: scenesJson.length,
      nodes: nodesJson.length,
      meshes: meshesJson.length,
      materials: materialsJson.length,
      textures: texturesJson.length,
      images: imagesJson.length,
      accessors: accessors.length,
      skins: skinsJson.length,
      animations: animationsJson.length,
      triangles
    }
  };
}

export type NormalizedLight = {
  type: 'sun' | 'point';
  on: boolean;
  color: string;
  intensity: number;
  size: number;
  azimuth: number;
  elevation: number;
  position: [number, number, number];
};

/** 和 Pigma settingsOf 同口径的渲染设置（默认值、夹取范围来自 Pigma 的 DEFAULTS）。 */
export type ModelSettings = {
  model: string;
  file?: string;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
  fit: boolean;
  fitScale: number;
  fov: number;
  alpha: 'off' | 'cutout' | 'blend';
  lights: NormalizedLight[];
  ambient: number;
  ambientColor: string;
  rim: number;
  rimWidth: number;
  rimColor: string;
  env: number;
  envColor: string;
  envAzimuth: number;
  envElevation: number;
  envSize: number;
  envSoftness: number;
  quality: 'standard' | 'enhanced';
  specular: number;
  shininess: number;
  highlights: 'realistic' | 'stylized';
  shading: string;
  smooth: boolean;
  metalness: number;
  glass: number;
  bare: string[];
  textures: Record<string, string>;
  resolution: number;
  animation: number;
  animTime: number;
  animSpeed: number;
  animPlay: boolean;
  size?: [number, number];
  [key: string]: unknown;
};

const DEFAULT_LIGHT: NormalizedLight = {
  type: 'sun', on: true, color: '#ffffff', intensity: 100, size: 25,
  azimuth: -40, elevation: 35, position: [-1.2, 1, 0.6]
};

function clampValue(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function hexColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value : fallback;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeLight(value: unknown): NormalizedLight {
  const record = isObject(value) ? value : {};
  const position = Array.isArray(record.position) && record.position.length === 3 && record.position.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))
    ? (record.position.map((v: number) => clampValue(v, -20, 20)) as [number, number, number])
    : [...DEFAULT_LIGHT.position] as [number, number, number];
  return {
    type: record.type === 'point' ? 'point' : 'sun',
    on: record.on !== false,
    color: hexColor(record.color, '#ffffff'),
    intensity: clampValue(finiteNumber(record.intensity, 100), 0, 1000),
    size: clampValue(finiteNumber(record.size, 0), 0, 100),
    azimuth: clampValue(finiteNumber(record.azimuth, -40), -180, 180),
    elevation: clampValue(finiteNumber(record.elevation, 35), -90, 90),
    position
  };
}

/**
 * 校验并规整 Pigma 的 `3d` 设置 JSON。
 * 只要求它是个带 `model` 字符串的对象；其余字段按 Pigma 的默认值与范围夹取。
 */
export function normalizeModelSettings(value: unknown): ModelSettings {
  if (!isObject(value)) throw new ModelError('parse', '模型设置不是 JSON 对象');
  if (typeof value.model !== 'string' || value.model.length === 0) {
    throw new ModelError('parse', '模型设置缺少 model 字段');
  }
  const alpha = value.alpha === 'off' || value.alpha === 'blend' || value.alpha === 'cutout' ? value.alpha : 'cutout';
  const lights = Array.isArray(value.lights) && value.lights.length > 0
    ? value.lights.slice(0, 8).map(normalizeLight)
    : [{ ...DEFAULT_LIGHT }];
  const bare = Array.isArray(value.bare) ? value.bare.filter((entry: unknown): entry is string => typeof entry === 'string') : [];
  const textures: Record<string, string> = {};
  if (isObject(value.textures)) {
    for (const [key, file] of Object.entries(value.textures)) {
      if (typeof file === 'string' && file.length > 0) textures[key] = file;
    }
  }
  const animation = Number.isInteger(value.animation) && value.animation >= -1 ? value.animation : -1;
  const animTime = finiteNumber(value.animTime, 0);
  const settings: ModelSettings = {
    ...value,
    model: value.model,
    rx: finiteNumber(value.rx, 12),
    ry: finiteNumber(value.ry, -28),
    rz: finiteNumber(value.rz, 0),
    scale: finiteNumber(value.scale, 100),
    fit: typeof value.fit === 'boolean' ? value.fit : true,
    fitScale: finiteNumber(value.fitScale, 100),
    fov: clampValue(finiteNumber(value.fov, 40), 5, 120),
    alpha,
    lights,
    ambient: finiteNumber(value.ambient, 35),
    ambientColor: hexColor(value.ambientColor, '#ffffff'),
    rim: finiteNumber(value.rim, 0),
    rimWidth: clampValue(finiteNumber(value.rimWidth, 50), 0, 100),
    rimColor: hexColor(value.rimColor, '#ffffff'),
    env: finiteNumber(value.env, 20),
    envColor: hexColor(value.envColor, '#ffffff'),
    envAzimuth: finiteNumber(value.envAzimuth, -30),
    envElevation: finiteNumber(value.envElevation, 55),
    envSize: clampValue(finiteNumber(value.envSize, 50), 0, 100),
    envSoftness: clampValue(finiteNumber(value.envSoftness, 70), 0, 100),
    quality: value.quality === 'enhanced' || value.quality === 'raytraced' ? 'enhanced' : 'standard',
    specular: clampValue(finiteNumber(value.specular, 40), 0, 100) / 100,
    shininess: clampValue(finiteNumber(value.shininess, 50), 0, 100) / 100,
    highlights: value.highlights === 'stylized' ? 'stylized' : 'realistic',
    shading: typeof value.shading === 'string' ? value.shading : 'smooth',
    smooth: value.smooth !== false,
    metalness: clampValue(finiteNumber(value.metalness, 0), 0, 100) / 100,
    glass: clampValue(finiteNumber(value.glass, 0), 0, 100) / 100,
    bare,
    textures,
    resolution: finiteNumber(value.resolution, 2),
    animation,
    animTime: animTime >= 0 ? animTime : 0,
    animSpeed: clampValue(finiteNumber(value.animSpeed, 1), 0.1, 4),
    animPlay: value.animPlay === true
  };
  if (Array.isArray(value.size) && value.size.length === 2 && value.size.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) {
    settings.size = [value.size[0], value.size[1]];
  }
  return settings;
}

/** 决定要摆哪个动画：有有效的 settings.animation 用它，否则优先名字像待机的，再否则第 0 个。 */
export function chooseAnimation(animations: ModelAnimationSummary[], preferred: number): number {
  if (animations.length === 0) return -1;
  if (Number.isInteger(preferred) && preferred >= 0 && preferred < animations.length) return preferred;
  const idle = animations.findIndex(animation => /idle|待机/i.test(animation.name));
  return idle >= 0 ? idle : 0;
}

export type ModelSource = {
  nodeId: string;
  name: string;
  /** 主线程从 `ligma/3d` 读出的原始 JSON（这里是已 JSON.parse 的值）。 */
  settings: unknown;
  /** `3d-model-i` 的 base64 分块，按 i 升序。 */
  chunks: string[];
  /** `3d-model` 声明的分块数（可选，用于与 chunks.length 交叉校验）。 */
  chunkCount?: number;
};

/** UI 端校验通过、准备交给生成器的最小模型输入（精简设置 + GLB + 附件）。 */
export type PreparedModel = {
  nodeId: string;
  name: string;
  settings: ModelSettings;
  glbBase64: string;
  /** 图层包里的附件（GLB 的外部 URI / settings.textures 选用的贴图）：文件名 → base64。 */
  files: Record<string, string>;
  animations: ModelAnimationSummary[];
  counts: ParsedModelCounts;
  /** GLB 主文件名（pack 头里的 main）。 */
  file: string;
};

export type PrepareResult =
  | { ok: true; model: PreparedModel }
  | { ok: false; failure: ModelIssue };

/**
 * 从 UI 收到的模型分块 → 解压、校验 pack 与 GLB → 生成器要的 PreparedModel。
 * 一切失败都收成带分类的 ModelIssue，方便逐层报告；不抛出。
 */
export async function prepareModelSource(source: ModelSource, options: { limits?: Partial<ModelLimits> } = {}): Promise<PrepareResult> {
  const limits: ModelLimits = { ...MODEL_LIMITS, ...(options.limits ?? {}) };
  const fail = (category: ModelIssueCategory, reason: string): PrepareResult => ({
    ok: false,
    failure: { nodeId: source.nodeId, name: source.name, category, reason }
  });
  try {
    const settings = normalizeModelSettings(source.settings);
    const chunks = source.chunks;
    if (!Array.isArray(chunks) || chunks.length === 0) {
      return fail('missing', '模型数据缺失：没有收到任何 `3d-model-i` 分块');
    }
    if (source.chunkCount !== undefined && source.chunkCount !== chunks.length) {
      return fail('missing', `模型分块不齐：声明 ${source.chunkCount} 块，只收到 ${chunks.length} 块`);
    }
    let text = '';
    for (let i = 0; i < chunks.length; i += 1) {
      if (typeof chunks[i] !== 'string' || chunks[i].length === 0) {
        return fail('missing', `模型第 ${i} 块（3d-model-${i}）缺失或为空`);
      }
      text += chunks[i];
    }
    if (text.length > limits.maxBase64Chars) {
      return fail('resource', `模型 base64 文本 ${formatBytes(text.length)} 超过 ${formatBytes(limits.maxBase64Chars)} 上限`);
    }
    const gzipBytes = base64ToBytes(text, '模型数据');
    if (gzipBytes.byteLength > limits.maxGzipBytes) {
      return fail('resource', `模型压缩包 ${formatBytes(gzipBytes.byteLength)} 超过 ${formatBytes(limits.maxGzipBytes)} 上限`);
    }
    const unpacked = await gunzipAtMost(gzipBytes, limits.maxPackBytes);
    const pack = readPack(unpacked, limits);
    const glb = pack.files.get(pack.main) as Uint8Array;
    if (glb.byteLength > limits.maxGlbBytes) {
      return fail('resource', `模型主文件「${pack.main}」${formatBytes(glb.byteLength)} 超过 ${formatBytes(limits.maxGlbBytes)} 上限`);
    }
    const parsed = parseGlb(glb, { files: pack.files, limits });

    const files: Record<string, string> = {};
    for (const [name, bytes] of parsed.attachments) files[name] = bytesToBase64(bytes);
    for (const [key, fileName] of Object.entries(settings.textures)) {
      const bytes = pack.files.get(fileName);
      if (!bytes) {
        return fail('resource', `设置里为「${key}」选用的贴图附件在模型包里缺失：${fileName}`);
      }
      files[fileName] = bytesToBase64(bytes);
    }
    if (parsed.images.length === 0 && Object.keys(settings.textures).length === 0) {
      // 没有贴图也可以渲染纯色材质；不视作失败。
    }

    return {
      ok: true,
      model: {
        nodeId: source.nodeId,
        name: source.name,
        settings,
        glbBase64: bytesToBase64(glb),
        files,
        animations: parsed.animations,
        counts: parsed.counts,
        file: pack.main
      }
    };
  } catch (error) {
    if (error instanceof ModelError) return fail(error.category, error.message);
    return fail('parse', `模型解析失败：${errorText(error)}`);
  }
}
