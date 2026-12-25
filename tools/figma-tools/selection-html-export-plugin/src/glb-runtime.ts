/**
 * 离线 WebGL2 GLB 渲染运行时（#106）。
 *
 * 构建期由 esbuild 打成 IIFE 字符串注入 `src/generator.ts`，仅当导出稿包含至少一个
 * 已验证的 3D 模型时才内嵌进单文件 HTML。
 *
 * 约束：
 * - 零外部请求：所有 GLB 字节与附件来自 `#model-payload` 的 base64，贴图经 Blob /
 *   createImageBitmap 离线解码，绝不发起 http/https 请求；
 * - 相机、缩放与灯光按 Pigma `three_d.js` 的口径还原；
 * - 支持静态网格与蒙皮网格（rest-pose 蒙皮与节点世界矩阵），#107 可在此基础上接骨骼动画；
 * - 任何运行期异常（无 WebGL2、编译失败、贴图解码失败、GLB 损坏）都隐藏 canvas、保留预览图
 *   降级、显示可见诊断信息、置 `data-model-state="error"` 并回写 `#export-metadata` 的
 *   `complete=false`，绝不把预览图当成成功。
 */

type RuntimeLight = {
  type: 'sun' | 'point';
  on: boolean;
  color: string;
  intensity: number;
  azimuth: number;
  elevation: number;
  position: [number, number, number];
};

type RuntimeSettings = {
  rx: number;
  ry: number;
  rz: number;
  scale: number;
  fit: boolean;
  fitScale: number;
  fov: number;
  alpha: 'off' | 'cutout' | 'blend';
  lights: RuntimeLight[];
  ambient: number;
  ambientColor: string;
  rim: number;
  rimWidth: number;
  rimColor: string;
  env: number;
  envColor: string;
  envAzimuth: number;
  envElevation: number;
  specular: number;
  shininess: number;
  smooth: boolean;
  bare: string[];
  textures: Record<string, string>;
  resolution: number;
  animation: number;
  animTime: number;
  animSpeed: number;
};

type RuntimeModelEntry = {
  nodeId: string;
  name: string;
  file: string;
  glbBase64: string;
  files: Record<string, string>;
  settings: RuntimeSettings;
  animations: { index: number; name: string; duration: number }[];
};

const VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;

uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProjection;
uniform mat3 uNormalMatrix;

out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vUv;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(uNormalMatrix * aNormal);
  vUv = aUv;
  gl_Position = uProjection * uView * worldPos;
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUv;

uniform vec4 uBaseColor;
uniform int uHasTexture;
uniform sampler2D uBaseTexture;
uniform int uAlphaMode; // 0 = OPAQUE, 1 = MASK, 2 = BLEND
uniform float uAlphaCutoff;

uniform vec3 uCameraPos;
uniform vec3 uAmbientColor;
uniform float uAmbientIntensity;
uniform vec3 uEnvColor;
uniform vec3 uEnvDir;
uniform float uEnvIntensity;
uniform vec3 uRimColor;
uniform float uRimIntensity;
uniform float uRimPower;
uniform float uSpecular;
uniform float uShininess;

uniform int uLightCount;
uniform int uLightType[8];       // 0 = sun, 1 = point
uniform vec3 uLightVec[8];       // direction for sun, position for point
uniform vec3 uLightColor[8];
uniform float uLightIntensity[8];

out vec4 outColor;

vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
vec3 toSrgb(vec3 c) { return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); }

void main() {
  vec4 base = uBaseColor;
  if (uHasTexture == 1) {
    vec4 tex = texture(uBaseTexture, vUv);
    base = vec4(toLinear(tex.rgb) * uBaseColor.rgb, tex.a * uBaseColor.a);
  }
  if (uAlphaMode == 1 && base.a < uAlphaCutoff) discard;
  float outAlpha = uAlphaMode == 0 ? 1.0 : base.a;

  vec3 N = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 V = normalize(uCameraPos - vWorldPos);

  vec3 lit = base.rgb * uAmbientColor * uAmbientIntensity;

  // 环境补光（半球近似，让背光面保持层次）
  if (uEnvIntensity > 0.0) {
    float envFactor = clamp(dot(N, normalize(uEnvDir)) * 0.5 + 0.5, 0.0, 1.0);
    lit += base.rgb * uEnvColor * (uEnvIntensity * envFactor);
  }

  float specPower = mix(8.0, 128.0, clamp(uShininess, 0.0, 1.0));
  for (int i = 0; i < 8; i++) {
    if (i >= uLightCount) break;
    vec3 L = uLightType[i] == 1
      ? normalize(uLightVec[i] - vWorldPos)
      : normalize(uLightVec[i]);
    float ndotl = max(dot(N, L), 0.0);
    vec3 radiance = uLightColor[i] * uLightIntensity[i];
    lit += base.rgb * radiance * ndotl;
    if (ndotl > 0.0 && uSpecular > 0.0) {
      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), specPower) * uSpecular;
      lit += radiance * spec * 0.5;
    }
  }

  if (uRimIntensity > 0.0) {
    float rim = pow(1.0 - max(dot(N, V), 0.0), uRimPower);
    lit += uRimColor * (rim * uRimIntensity);
  }

  // 轻微 Reinhard 压制高光过曝，再转回 sRGB
  vec3 mapped = lit / (vec3(1.0) + lit * 0.25);
  vec3 srgb = clamp(toSrgb(mapped), 0.0, 1.0);
  outColor = vec4(srgb * outAlpha, outAlpha);
}
`;

// ---------- 数学工具（列主序 4×4 矩阵，与 Pigma / WebGL 一致） ----------

function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4Translation(x: number, y: number, z: number): Float32Array {
  const m = mat4Identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}

function mat4Scaling(x: number, y = x, z = x): Float32Array {
  const m = mat4Identity();
  m[0] = x; m[5] = y; m[10] = z;
  return m;
}

function mat4Rotation(axis: 'x' | 'y' | 'z', degrees: number): Float32Array {
  const rad = (degrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const m = mat4Identity();
  if (axis === 'x') { m[5] = c; m[6] = s; m[9] = -s; m[10] = c; }
  else if (axis === 'y') { m[0] = c; m[2] = -s; m[8] = s; m[10] = c; }
  else { m[0] = c; m[1] = s; m[4] = -s; m[5] = c; }
  return m;
}

function mat4FromTRS(t: number[] = [0, 0, 0], q: number[] = [0, 0, 0, 1], s: number[] = [1, 1, 1]): Float32Array {
  const [x, y, z, w] = q;
  const [sx, sy, sz] = s;
  return new Float32Array([
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0], t[1], t[2], 1
  ]);
}

function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function normalMatrixOf(m: Float32Array): Float32Array {
  // 对均匀缩放 + 旋转的 model 矩阵，左上 3×3 的逆转置就是归一化旋转；
  // 通用 3×3 逆转置避免非均匀缩放时法线变形。
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-12) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  det = 1 / det;
  // 转置后的伴随矩阵 = 逆转置（列主序）
  return new Float32Array([
    b01 * det, b11 * det, b21 * det,
    (-a22 * a01 + a02 * a21) * det, (a22 * a00 - a02 * a20) * det, (-a21 * a00 + a01 * a20) * det,
    (a12 * a01 - a02 * a11) * det, (-a12 * a00 + a02 * a10) * det, (a11 * a00 - a01 * a10) * det
  ]);
}

function sunDirection(azimuthDeg: number, elevationDeg: number): [number, number, number] {
  const a = (azimuthDeg * Math.PI) / 180;
  const e = (elevationDeg * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
}

function hexToLinearRgb(hex: string): [number, number, number] {
  const clean = /^#([\da-f]{6})$/i.exec(hex || '');
  if (!clean) return [1, 1, 1];
  const value = parseInt(clean[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  return [Math.pow(r, 2.2), Math.pow(g, 2.2), Math.pow(b, 2.2)];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

// ---------- 离线字节 / 图片解码 ----------

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function sniffMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
  return 'image/png';
}

async function decodeImageBytes(bytes: Uint8Array, mime: string): Promise<ImageBitmap | HTMLImageElement> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: mime || sniffMime(bytes) });
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      // 某些无头环境对 createImageBitmap 支持不全，退回 Image + Blob URL。
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('贴图解码失败'));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- glTF 2.0 解析与网格准备 ----------

const ACCESSOR_COMPONENTS: Record<string, number> = {
  SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16
};
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

function readComponent(view: DataView, offset: number, componentType: number, normalized: boolean): number {
  switch (componentType) {
    case 5120: { const v = view.getInt8(offset); return normalized ? Math.max(v / 127, -1) : v; }
    case 5121: { const v = view.getUint8(offset); return normalized ? v / 255 : v; }
    case 5122: { const v = view.getInt16(offset, true); return normalized ? Math.max(v / 32767, -1) : v; }
    case 5123: { const v = view.getUint16(offset, true); return normalized ? v / 65535 : v; }
    case 5125: return view.getUint32(offset, true);
    case 5126: return view.getFloat32(offset, true);
    default: throw new Error(`不支持的 accessor componentType: ${componentType}`);
  }
}

function readAccessorFloat(gltf: any, buffers: Uint8Array[], index: number): Float32Array {
  const acc = gltf.accessors[index];
  const comps = ACCESSOR_COMPONENTS[acc.type];
  const compSize = COMPONENT_BYTES[acc.componentType];
  const normalized = acc.normalized === true;
  const out = new Float32Array(acc.count * comps);
  if (acc.bufferView !== undefined) {
    const bv = gltf.bufferViews[acc.bufferView];
    const buf = buffers[bv.buffer];
    const stride = bv.byteStride || compSize * comps;
    const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < acc.count; i += 1) {
      const row = baseOffset + i * stride;
      for (let c = 0; c < comps; c += 1) {
        out[i * comps + c] = readComponent(view, row + c * compSize, acc.componentType, normalized);
      }
    }
  }
  if (acc.sparse && acc.sparse.count > 0) {
    const sp = acc.sparse;
    const iv = gltf.bufferViews[sp.indices.bufferView];
    const vv = gltf.bufferViews[sp.values.bufferView];
    const iBuf = buffers[iv.buffer];
    const vBuf = buffers[vv.buffer];
    const iView = new DataView(iBuf.buffer, iBuf.byteOffset, iBuf.byteLength);
    const vView = new DataView(vBuf.buffer, vBuf.byteOffset, vBuf.byteLength);
    const iSize = COMPONENT_BYTES[sp.indices.componentType];
    const iBase = (iv.byteOffset || 0) + (sp.indices.byteOffset || 0);
    const vBase = (vv.byteOffset || 0) + (sp.values.byteOffset || 0);
    for (let k = 0; k < sp.count; k += 1) {
      const targetIdx = readComponent(iView, iBase + k * iSize, sp.indices.componentType, false);
      for (let c = 0; c < comps; c += 1) {
        out[targetIdx * comps + c] = readComponent(vView, vBase + (k * comps + c) * compSize, acc.componentType, normalized);
      }
    }
  }
  return out;
}

function readAccessorUint32(gltf: any, buffers: Uint8Array[], index: number): Uint32Array {
  const acc = gltf.accessors[index];
  const floats = readAccessorFloat(gltf, buffers, index);
  const out = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i += 1) out[i] = floats[i] >>> 0;
  return out;
}

function computeFlatNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len; normals[i + 1] /= len; normals[i + 2] /= len;
  }
  return normals;
}

type RenderPart = {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  baseColor: [number, number, number, number];
  materialName: string;
  textureIndex: number; // -1 if none
  alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  alphaCutoff: number;
  doubleSided: boolean;
};

type ParsedRuntimeScene = {
  parts: RenderPart[];
  imageBytes: { bytes: Uint8Array; mime: string }[];
  center: [number, number, number];
  radius: number;
};

function parseGlbBinary(bytes: Uint8Array, files: Record<string, string>): ParsedRuntimeScene {
  if (bytes.byteLength < 20) throw new Error('GLB 数据过短');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('GLB 魔数无效');
  if (view.getUint32(4, true) !== 2) throw new Error('仅支持 glTF 2.0 GLB');

  let jsonBytes: Uint8Array | null = null;
  let bin: Uint8Array | null = null;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const len = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + len;
    if (end > bytes.byteLength) throw new Error('GLB 分块越界');
    if (type === 0x4e4f534a) jsonBytes = bytes.subarray(start, end);
    else if (type === 0x004e4942) bin = bytes.subarray(start, end);
    offset = end;
  }
  if (!jsonBytes) throw new Error('GLB 缺少 JSON 分块');
  const gltf = JSON.parse(new TextDecoder().decode(jsonBytes));

  const resolveUri = (uri: string): Uint8Array => {
    if (/^https?:\/\//i.test(uri) || uri.startsWith('//')) {
      throw new Error(`离线渲染禁止外链资源：${uri}`);
    }
    if (uri.startsWith('data:')) {
      const comma = uri.indexOf(',');
      if (comma < 0) throw new Error('无效的 data URI');
      return decodeBase64(uri.slice(comma + 1));
    }
    let decoded = uri;
    try { decoded = decodeURIComponent(uri); } catch { /* ignore */ }
    const b64 = files[uri] ?? files[decoded];
    if (!b64) throw new Error(`模型包缺少附件：${uri}`);
    return decodeBase64(b64);
  };

  const buffers: Uint8Array[] = (gltf.buffers || []).map((buf: any, idx: number) => {
    if (buf.uri === undefined) {
      if (idx !== 0 || !bin) throw new Error('GLB 缺少内嵌 BIN 分块');
      return bin.subarray(0, buf.byteLength);
    }
    return resolveUri(buf.uri).subarray(0, buf.byteLength);
  });

  // 节点世界矩阵
  const nodes: any[] = gltf.nodes || [];
  const localMatrices: Float32Array[] = nodes.map((node: any) => {
    if (Array.isArray(node.matrix) && node.matrix.length === 16) return new Float32Array(node.matrix);
    return mat4FromTRS(node.translation, node.rotation, node.scale);
  });
  const worldMatrices: Float32Array[] = nodes.map(() => mat4Identity());
  const visited = new Uint8Array(nodes.length);

  const traverse = (nodeIndex: number, parentWorld: Float32Array): void => {
    const world = mat4Multiply(parentWorld, localMatrices[nodeIndex]);
    worldMatrices[nodeIndex] = world;
    visited[nodeIndex] = 1;
    const children: number[] = nodes[nodeIndex].children || [];
    for (let i = 0; i < children.length; i += 1) traverse(children[i], world);
  };

  const sceneIndex = typeof gltf.scene === 'number' ? gltf.scene : 0;
  const sceneRoots: number[] = gltf.scenes && gltf.scenes[sceneIndex] && Array.isArray(gltf.scenes[sceneIndex].nodes)
    ? gltf.scenes[sceneIndex].nodes
    : nodes.map((_: unknown, i: number) => i);
  const rootId = mat4Identity();
  for (let i = 0; i < sceneRoots.length; i += 1) traverse(sceneRoots[i], rootId);
  for (let i = 0; i < nodes.length; i += 1) {
    if (!visited[i]) worldMatrices[i] = localMatrices[i];
  }

  // 预计算蒙皮关节矩阵
  const skins: Float32Array[][] = (gltf.skins || []).map((skin: any) => {
    const joints: number[] = skin.joints || [];
    const invBinds = skin.inverseBindMatrices !== undefined
      ? readAccessorFloat(gltf, buffers, skin.inverseBindMatrices)
      : null;
    return joints.map((jointNode: number, j: number) => {
      const inv = invBinds ? invBinds.subarray(j * 16, j * 16 + 16) : mat4Identity();
      return mat4Multiply(worldMatrices[jointNode], inv);
    });
  });

  // 图片字节
  const imageBytes: { bytes: Uint8Array; mime: string }[] = (gltf.images || []).map((img: any) => {
    if (img.bufferView !== undefined) {
      const bv = gltf.bufferViews[img.bufferView];
      const base = buffers[bv.buffer];
      const slice = base.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
      return { bytes: slice, mime: img.mimeType || sniffMime(slice) };
    }
    if (typeof img.uri === 'string') {
      const data = resolveUri(img.uri);
      return { bytes: data, mime: img.mimeType || sniffMime(data) };
    }
    throw new Error('GLB 图片缺少像素数据');
  });

  const textures: any[] = gltf.textures || [];
  const materials: any[] = gltf.materials || [];
  const meshes: any[] = gltf.meshes || [];
  const parts: RenderPart[] = [];

  for (let n = 0; n < nodes.length; n += 1) {
    const node = nodes[n];
    if (node.mesh === undefined) continue;
    const mesh = meshes[node.mesh];
    if (!mesh || !Array.isArray(mesh.primitives)) continue;
    const skinMats = node.skin !== undefined ? skins[node.skin] : null;
    const world = worldMatrices[n];
    const worldNormal = normalMatrixOf(world);

    for (let p = 0; p < mesh.primitives.length; p += 1) {
      const prim = mesh.primitives[p];
      const attrs = prim.attributes || {};
      if (attrs.POSITION === undefined) continue;
      const rawPos = readAccessorFloat(gltf, buffers, attrs.POSITION);
      const vertexCount = rawPos.length / 3;

      let indices: Uint32Array;
      const mode = prim.mode ?? 4;
      if (prim.indices !== undefined) {
        const rawIdx = readAccessorUint32(gltf, buffers, prim.indices);
        if (mode === 4) {
          indices = rawIdx;
        } else if (mode === 5) {
          const list: number[] = [];
          for (let k = 0; k + 2 < rawIdx.length; k += 1) {
            if (k % 2 === 0) list.push(rawIdx[k], rawIdx[k + 1], rawIdx[k + 2]);
            else list.push(rawIdx[k + 1], rawIdx[k], rawIdx[k + 2]);
          }
          indices = new Uint32Array(list);
        } else {
          const list: number[] = [];
          for (let k = 1; k + 1 < rawIdx.length; k += 1) list.push(rawIdx[0], rawIdx[k], rawIdx[k + 1]);
          indices = new Uint32Array(list);
        }
      } else {
        if (mode === 4) {
          indices = new Uint32Array(vertexCount);
          for (let k = 0; k < vertexCount; k += 1) indices[k] = k;
        } else if (mode === 5) {
          const list: number[] = [];
          for (let k = 0; k + 2 < vertexCount; k += 1) {
            if (k % 2 === 0) list.push(k, k + 1, k + 2);
            else list.push(k + 1, k, k + 2);
          }
          indices = new Uint32Array(list);
        } else {
          const list: number[] = [];
          for (let k = 1; k + 1 < vertexCount; k += 1) list.push(0, k, k + 1);
          indices = new Uint32Array(list);
        }
      }

      const rawNorm = attrs.NORMAL !== undefined
        ? readAccessorFloat(gltf, buffers, attrs.NORMAL)
        : computeFlatNormals(rawPos, indices);
      const uvs = attrs.TEXCOORD_0 !== undefined
        ? readAccessorFloat(gltf, buffers, attrs.TEXCOORD_0)
        : new Float32Array(vertexCount * 2);

      const positions = new Float32Array(rawPos.length);
      const normals = new Float32Array(rawNorm.length);

      if (skinMats && attrs.JOINTS_0 !== undefined && attrs.WEIGHTS_0 !== undefined) {
        const joints = readAccessorFloat(gltf, buffers, attrs.JOINTS_0);
        const weights = readAccessorFloat(gltf, buffers, attrs.WEIGHTS_0);
        for (let v = 0; v < vertexCount; v += 1) {
          const px = rawPos[v * 3], py = rawPos[v * 3 + 1], pz = rawPos[v * 3 + 2];
          const nx = rawNorm[v * 3], ny = rawNorm[v * 3 + 1], nz = rawNorm[v * 3 + 2];
          let ox = 0, oy = 0, oz = 0;
          let onx = 0, ony = 0, onz = 0;
          for (let k = 0; k < 4; k += 1) {
            const w = weights[v * 4 + k];
            if (w <= 0) continue;
            const jIdx = Math.round(joints[v * 4 + k]);
            const m = skinMats[jIdx];
            if (!m) continue;
            ox += (m[0] * px + m[4] * py + m[8] * pz + m[12]) * w;
            oy += (m[1] * px + m[5] * py + m[9] * pz + m[13]) * w;
            oz += (m[2] * px + m[6] * py + m[10] * pz + m[14]) * w;
            onx += (m[0] * nx + m[4] * ny + m[8] * nz) * w;
            ony += (m[1] * nx + m[5] * ny + m[9] * nz) * w;
            onz += (m[2] * nx + m[6] * ny + m[10] * nz) * w;
          }
          positions[v * 3] = ox; positions[v * 3 + 1] = oy; positions[v * 3 + 2] = oz;
          const nlen = Math.hypot(onx, ony, onz) || 1;
          normals[v * 3] = onx / nlen; normals[v * 3 + 1] = ony / nlen; normals[v * 3 + 2] = onz / nlen;
        }
      } else {
        for (let v = 0; v < vertexCount; v += 1) {
          const px = rawPos[v * 3], py = rawPos[v * 3 + 1], pz = rawPos[v * 3 + 2];
          positions[v * 3] = world[0] * px + world[4] * py + world[8] * pz + world[12];
          positions[v * 3 + 1] = world[1] * px + world[5] * py + world[9] * pz + world[13];
          positions[v * 3 + 2] = world[2] * px + world[6] * py + world[10] * pz + world[14];
          const nx = rawNorm[v * 3], ny = rawNorm[v * 3 + 1], nz = rawNorm[v * 3 + 2];
          const onx = worldNormal[0] * nx + worldNormal[3] * ny + worldNormal[6] * nz;
          const ony = worldNormal[1] * nx + worldNormal[4] * ny + worldNormal[7] * nz;
          const onz = worldNormal[2] * nx + worldNormal[5] * ny + worldNormal[8] * nz;
          const nlen = Math.hypot(onx, ony, onz) || 1;
          normals[v * 3] = onx / nlen; normals[v * 3 + 1] = ony / nlen; normals[v * 3 + 2] = onz / nlen;
        }
      }

      const mat = prim.material !== undefined ? materials[prim.material] : null;
      const pbr = mat && mat.pbrMetallicRoughness ? mat.pbrMetallicRoughness : {};
      const factor = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length === 4
        ? (pbr.baseColorFactor as [number, number, number, number])
        : ([1, 1, 1, 1] as [number, number, number, number]);
      let textureIndex = -1;
      if (pbr.baseColorTexture && typeof pbr.baseColorTexture.index === 'number') {
        const tex = textures[pbr.baseColorTexture.index];
        if (tex) {
          const src = tex.source ?? (tex.extensions && tex.extensions.EXT_texture_webp && tex.extensions.EXT_texture_webp.source);
          if (typeof src === 'number') textureIndex = src;
        }
      }
      const alphaMode: 'OPAQUE' | 'MASK' | 'BLEND' =
        mat && (mat.alphaMode === 'MASK' || mat.alphaMode === 'BLEND') ? mat.alphaMode : 'OPAQUE';
      parts.push({
        positions,
        normals,
        uvs,
        indices,
        baseColor: factor,
        materialName: (mat && typeof mat.name === 'string' && mat.name) || '',
        textureIndex,
        alphaMode,
        alphaCutoff: typeof mat?.alphaCutoff === 'number' ? mat.alphaCutoff : 0.5,
        doubleSided: mat?.doubleSided === true
      });
    }
  }

  if (parts.length === 0) throw new Error('GLB 没有可渲染的网格');

  // 包围球（用于 Pigma 居中与相机距离公式）
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < parts.length; i += 1) {
    const pos = parts[i].positions;
    for (let k = 0; k < pos.length; k += 3) {
      const x = pos[k], y = pos[k + 1], z = pos[k + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  let radiusSq = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const pos = parts[i].positions;
    for (let k = 0; k < pos.length; k += 3) {
      const dx = pos[k] - cx, dy = pos[k + 1] - cy, dz = pos[k + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > radiusSq) radiusSq = d2;
    }
  }
  const radius = Math.sqrt(radiusSq) || 1;
  return { parts, imageBytes, center: [cx, cy, cz], radius };
}

// ---------- WebGL2 编译与绘制 ----------

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('无法创建 WebGL 着色器');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || '着色器编译失败';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!program) throw new Error('无法创建 WebGL 程序');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || '着色器链接失败';
    gl.deleteProgram(program);
    throw new Error(log);
  }
  return program;
}

function uploadTexture(gl: WebGL2RenderingContext, image: ImageBitmap | HTMLImageElement): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('无法创建 WebGL 纹理');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

async function renderModelToCanvas(canvas: HTMLCanvasElement, entry: RuntimeModelEntry): Promise<void> {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true
  });
  if (!gl) throw new Error('浏览器不支持 WebGL2，无法渲染 3D 模型');

  const glbBytes = decodeBase64(entry.glbBase64);
  const scene = parseGlbBinary(glbBytes, entry.files || {});

  // 解码 GLB 内嵌贴图 + settings.textures 选用的附件贴图
  const glTextures: (WebGLTexture | null)[] = [];
  for (let i = 0; i < scene.imageBytes.length; i += 1) {
    const img = await decodeImageBytes(scene.imageBytes[i].bytes, scene.imageBytes[i].mime);
    try {
      glTextures.push(uploadTexture(gl, img));
    } finally {
      if ('close' in img && typeof img.close === 'function') img.close();
    }
  }
  const pickedTextures = new Map<string, WebGLTexture>();
  const settingsTextures = entry.settings.textures || {};
  for (const fileName of Object.values(settingsTextures)) {
    if (pickedTextures.has(fileName)) continue;
    const b64 = (entry.files || {})[fileName];
    if (!b64) throw new Error(`设置选用的贴图附件缺失：${fileName}`);
    const bytes = decodeBase64(b64);
    const img = await decodeImageBytes(bytes, sniffMime(bytes));
    try {
      pickedTextures.set(fileName, uploadTexture(gl, img));
    } finally {
      if ('close' in img && typeof img.close === 'function') img.close();
    }
  }

  const dpr = Math.min(window.devicePixelRatio || 1, Math.max(1, entry.settings.resolution || 2));
  const cssW = Math.max(1, canvas.clientWidth || parseFloat(canvas.dataset.width || '0') || 300);
  const cssH = Math.max(1, canvas.clientHeight || parseFloat(canvas.dataset.height || '0') || 300);
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));

  const program = createProgram(gl);
  gl.useProgram(program);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Pigma 相机与模型变换公式
  const s = entry.settings;
  const aspect = cssW / cssH;
  const fov = (clamp(s.fov ?? 40, 5, 120) * Math.PI) / 180;
  const narrow = aspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * aspect) : fov;
  const distance = 1.04 / Math.sin(narrow / 2);
  const renderScale = s.scale / (s.fit ? (s.scale || 100) : (s.fitScale || 100));
  const size = clamp(renderScale, 0.01, 10);
  const turn = mat4Multiply(
    mat4Rotation('z', s.rz || 0),
    mat4Multiply(mat4Rotation('x', s.rx || 0), mat4Rotation('y', s.ry || 0))
  );
  const fit = mat4Multiply(
    mat4Scaling(1 / scene.radius),
    mat4Translation(-scene.center[0], -scene.center[1], -scene.center[2])
  );
  const model = mat4Multiply(mat4Scaling(size), mat4Multiply(turn, fit));
  const view = mat4Translation(0, 0, -distance);
  const near = Math.max(0.01, distance - size * 1.2);
  const clipNear = Math.min(near, distance * 0.5);
  const clipFar = distance + size * 1.2 + 1;
  const projection = mat4Perspective(fov, aspect, clipNear, clipFar);
  const normalMat = normalMatrixOf(model);

  gl.uniformMatrix4fv(gl.getUniformLocation(program, 'uModel'), false, model);
  gl.uniformMatrix4fv(gl.getUniformLocation(program, 'uView'), false, view);
  gl.uniformMatrix4fv(gl.getUniformLocation(program, 'uProjection'), false, projection);
  gl.uniformMatrix3fv(gl.getUniformLocation(program, 'uNormalMatrix'), false, normalMat);
  gl.uniform3f(gl.getUniformLocation(program, 'uCameraPos'), 0, 0, distance);

  // 灯光
  const ambRgb = hexToLinearRgb(s.ambientColor || '#ffffff');
  gl.uniform3f(gl.getUniformLocation(program, 'uAmbientColor'), ambRgb[0], ambRgb[1], ambRgb[2]);
  gl.uniform1f(gl.getUniformLocation(program, 'uAmbientIntensity'), Math.max(0, (s.ambient ?? 35) / 100));

  const envRgb = hexToLinearRgb(s.envColor || '#ffffff');
  const envDir = sunDirection(s.envAzimuth ?? -30, s.envElevation ?? 55);
  gl.uniform3f(gl.getUniformLocation(program, 'uEnvColor'), envRgb[0], envRgb[1], envRgb[2]);
  gl.uniform3f(gl.getUniformLocation(program, 'uEnvDir'), envDir[0], envDir[1], envDir[2]);
  gl.uniform1f(gl.getUniformLocation(program, 'uEnvIntensity'), Math.max(0, (s.env ?? 20) / 100) * 0.6);

  const rimRgb = hexToLinearRgb(s.rimColor || '#ffffff');
  gl.uniform3f(gl.getUniformLocation(program, 'uRimColor'), rimRgb[0], rimRgb[1], rimRgb[2]);
  gl.uniform1f(gl.getUniformLocation(program, 'uRimIntensity'), Math.max(0, (s.rim ?? 0) / 100));
  gl.uniform1f(gl.getUniformLocation(program, 'uRimPower'), 1 + ((100 - clamp(s.rimWidth ?? 50, 0, 100)) / 100) * 5);

  gl.uniform1f(gl.getUniformLocation(program, 'uSpecular'), clamp(s.specular ?? 0.4, 0, 1));
  gl.uniform1f(gl.getUniformLocation(program, 'uShininess'), clamp(s.shininess ?? 0.5, 0, 1));

  const activeLights = (s.lights || []).filter(light => light && light.on !== false).slice(0, 8);
  const lightTypes = new Int32Array(8);
  const lightVecs = new Float32Array(24);
  const lightColors = new Float32Array(24);
  const lightIntensities = new Float32Array(8);
  for (let i = 0; i < activeLights.length; i += 1) {
    const light = activeLights[i];
    lightTypes[i] = light.type === 'point' ? 1 : 0;
    const vec = light.type === 'point'
      ? light.position
      : sunDirection(light.azimuth ?? -40, light.elevation ?? 35);
    lightVecs[i * 3] = vec[0]; lightVecs[i * 3 + 1] = vec[1]; lightVecs[i * 3 + 2] = vec[2];
    const rgb = hexToLinearRgb(light.color || '#ffffff');
    lightColors[i * 3] = rgb[0]; lightColors[i * 3 + 1] = rgb[1]; lightColors[i * 3 + 2] = rgb[2];
    lightIntensities[i] = Math.max(0, (light.intensity ?? 100) / 100);
  }
  gl.uniform1i(gl.getUniformLocation(program, 'uLightCount'), activeLights.length);
  gl.uniform1iv(gl.getUniformLocation(program, 'uLightType'), lightTypes);
  gl.uniform3fv(gl.getUniformLocation(program, 'uLightVec'), lightVecs);
  gl.uniform3fv(gl.getUniformLocation(program, 'uLightColor'), lightColors);
  gl.uniform1fv(gl.getUniformLocation(program, 'uLightIntensity'), lightIntensities);

  const uBaseColor = gl.getUniformLocation(program, 'uBaseColor');
  const uHasTexture = gl.getUniformLocation(program, 'uHasTexture');
  const uBaseTexture = gl.getUniformLocation(program, 'uBaseTexture');
  const uAlphaMode = gl.getUniformLocation(program, 'uAlphaMode');
  const uAlphaCutoff = gl.getUniformLocation(program, 'uAlphaCutoff');
  gl.uniform1i(uBaseTexture, 0);

  const bareSet = new Set(s.bare || []);
  const globalAlpha = s.alpha === 'off' ? 0 : s.alpha === 'blend' ? 2 : 1;

  // 不透明/裁切先画，半透明后画
  const ordered = [
    ...scene.parts.filter(p => p.alphaMode !== 'BLEND'),
    ...scene.parts.filter(p => p.alphaMode === 'BLEND')
  ];

  for (let i = 0; i < ordered.length; i += 1) {
    const part = ordered[i];
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, part.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, part.normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    const uvBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, part.uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);

    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.indices, gl.STATIC_DRAW);

    const chosenFile = settingsTextures[part.materialName] ?? settingsTextures['*'];
    let tex: WebGLTexture | null = null;
    if (chosenFile && pickedTextures.has(chosenFile)) {
      tex = pickedTextures.get(chosenFile) || null;
    } else if (!bareSet.has(part.materialName) && part.textureIndex >= 0) {
      tex = glTextures[part.textureIndex] || null;
    }

    if (tex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(uHasTexture, 1);
    } else {
      gl.uniform1i(uHasTexture, 0);
    }

    const bc = chosenFile ? [1, 1, 1, 1] : part.baseColor;
    gl.uniform4f(uBaseColor, bc[0], bc[1], bc[2], bc[3]);

    let mode = part.alphaMode === 'BLEND' ? 2 : part.alphaMode === 'MASK' ? 1 : 0;
    if (globalAlpha === 0) mode = 0;
    else if (globalAlpha === 2 && mode === 1) mode = 2;
    gl.uniform1i(uAlphaMode, mode);
    gl.uniform1f(uAlphaCutoff, part.alphaCutoff);

    if (part.doubleSided) gl.disable(gl.CULL_FACE);
    else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); }

    if (mode === 2) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    } else {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }

    gl.drawElements(gl.TRIANGLES, part.indices.length, gl.UNSIGNED_INT, 0);

    gl.bindVertexArray(null);
    gl.deleteBuffer(posBuf);
    gl.deleteBuffer(normBuf);
    gl.deleteBuffer(uvBuf);
    gl.deleteBuffer(idxBuf);
    gl.deleteVertexArray(vao);
  }
  gl.flush();
}

function recordRuntimeFailure(nodeId: string, name: string, reason: string): void {
  const metaNode = document.getElementById('export-metadata');
  if (!metaNode) return;
  try {
    const meta = JSON.parse(metaNode.textContent || '{}');
    meta.complete = false;
    if (Array.isArray(meta.modelLayers)) {
      for (let i = 0; i < meta.modelLayers.length; i += 1) {
        if (meta.modelLayers[i].id === nodeId) {
          meta.modelLayers[i].state = 'error';
          meta.modelLayers[i].reason = reason;
        }
      }
    }
    if (!Array.isArray(meta.runtimeIssues)) meta.runtimeIssues = [];
    meta.runtimeIssues.push({ kind: 'model', id: nodeId, name, reason });
    metaNode.textContent = JSON.stringify(meta, null, 2);
  } catch {
    // 元数据解析失败不影响界面诊断显示
  }
}

async function bootModels(): Promise<void> {
  const payloadNode = document.getElementById('model-payload');
  if (!payloadNode) return;
  let entries: RuntimeModelEntry[];
  try {
    entries = JSON.parse(payloadNode.textContent || '[]');
  } catch (error) {
    const reason = `模型载荷 JSON 无效：${error instanceof Error ? error.message : String(error)}`;
    const layers = document.querySelectorAll('[data-model="1"]');
    layers.forEach(layer => {
      layer.setAttribute('data-model-state', 'error');
      layer.setAttribute('data-model-error', reason);
      const diag = layer.querySelector('.model-diagnostic') as HTMLElement | null;
      if (diag) { diag.textContent = `3D 模型加载失败：${reason}`; diag.hidden = false; }
    });
    recordRuntimeFailure('*', 'model-payload', reason);
    return;
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const layer = document.querySelector(`[data-node-id="${CSS.escape(entry.nodeId)}"]`) as HTMLElement | null;
    if (!layer) continue;
    const canvas = layer.querySelector('canvas.model-canvas') as HTMLCanvasElement | null;
    const preview = layer.querySelector('.fill-image') as HTMLElement | null;
    const diag = layer.querySelector('.model-diagnostic') as HTMLElement | null;
    if (!canvas) continue;
    try {
      await renderModelToCanvas(canvas, entry);
      canvas.hidden = false;
      if (preview) preview.hidden = true;
      if (diag) diag.hidden = true;
      const hasAnimations = Array.isArray(entry.animations) && entry.animations.length > 0;
      layer.setAttribute('data-model-state', hasAnimations ? 'unplayed' : 'static');
      layer.removeAttribute('data-model-error');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      canvas.hidden = true;
      if (preview) preview.hidden = false;
      if (diag) {
        diag.textContent = `3D 模型降级（预览图）：${reason}`;
        diag.hidden = false;
      }
      layer.setAttribute('data-model-state', 'error');
      layer.setAttribute('data-model-error', reason);
      if (layer.getAttribute('data-hidden') !== '1') {
        recordRuntimeFailure(entry.nodeId, entry.name, reason);
      }
    }
  }
}

void bootModels();
