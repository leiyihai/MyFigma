// #106 模型测试夹具：构造 Pigma pack、把 GLB 的 animations 去掉、造一个带贴图的小 GLB。
// 这些只是测试接缝的构造器，不参与产品运行时。
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const FIXTURES = path.join(__dirname, 'fixtures');
const REAL_GLB_PATH = path.join(FIXTURES, 'pigma-beeguardian.glb');

/** 真实 Figma 图层 188:206 的 `ligma/3d` 设置（probe2.json 原样）。 */
const REAL_SETTINGS = {
  v: 1,
  model: '5e211614-fe36-4ee2-a229-d05a0c11d27c',
  file: 'g1108_role_beeguardian_idle.glb',
  rx: 9.799999999999955,
  ry: 3.2000000000000455,
  rz: 0,
  scale: 239,
  fit: true,
  fitScale: 239,
  fov: 21,
  alpha: 'cutout',
  lights: [{ type: 'sun', on: true, color: '#ffffff', intensity: 100, size: 25, azimuth: -40, elevation: 35, position: [-1.2, 1, 0.6] }],
  ambient: 35,
  ambientColor: '#ffffff',
  rim: 0,
  rimWidth: 50,
  rimColor: '#ffffff',
  env: 20,
  envColor: '#ffffff',
  envAzimuth: -30,
  envElevation: 55,
  envSize: 50,
  envSoftness: 70,
  edge: 0,
  edgeWidth: 30,
  edgeColor: '#ffffff',
  glow: 0,
  glowSize: 40,
  quality: 'standard',
  softness: 35,
  specular: 40,
  shininess: 50,
  highlights: 'realistic',
  smooth: true,
  shading: 'smooth',
  bands: 3,
  shadowTint: 0,
  shadowColor: '#5b4b9e',
  pattern: 25,
  clayGloss: 35,
  clayLumps: 60,
  clayDetail: 60,
  warm: 100,
  warmColor: '#ffc861',
  cool: 100,
  coolColor: '#3a5bd0',
  ink: 100,
  inkWidth: 30,
  inkColor: '#1e1e1e',
  plain: 0,
  plainColor: '#d9d9d9',
  bare: [],
  metalness: 0,
  glass: 0,
  frost: 60,
  glassDensity: 60,
  refraction: 40,
  textures: {},
  resolution: 2,
  animation: 0,
  animTime: 1.2028657924529642,
  animSpeed: 0.5,
  animPlay: false,
  hash: 'c4cd468a1699829b8077dc8db43ca97eed06a16f',
  size: [1046, 1010]
};

function realGlb() {
  return fs.readFileSync(REAL_GLB_PATH);
}

/** 把文件列表打包成 Pigma 的 pack 结构（未 gzip）：4 字节 LE 头长 + JSON 头 + 文件字节。 */
function packBytes(main, files) {
  const entries = Array.isArray(files) ? files : Object.entries(files).map(([name, bytes]) => [name, bytes]);
  const header = Buffer.from(JSON.stringify({ main, files: entries.map(([name, bytes]) => [name, bytes.length]) }), 'utf8');
  const total = 4 + header.length + entries.reduce((sum, [, bytes]) => sum + bytes.length, 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(header.length, 0);
  header.copy(out, 4);
  let at = 4 + header.length;
  for (const [, bytes] of entries) {
    Buffer.from(bytes).copy(out, at);
    at += bytes.length;
  }
  return out;
}

/** 生成 Pigma 分块（base64 文本，按 chunkSize 切）。返回 { gzip, base64, chunks }。 */
function packModel(main, files, chunkSize = 60000) {
  const raw = packBytes(main, files);
  const gzip = zlib.gzipSync(raw);
  const base64 = gzip.toString('base64');
  const chunks = [];
  for (let at = 0; at < base64.length; at += chunkSize) chunks.push(base64.slice(at, at + chunkSize));
  return { gzip, base64, chunks, raw };
}

function realPack() {
  const glb = realGlb();
  return packModel('g1108_role_beeguardian_idle.glb', { 'g1108_role_beeguardian_idle.glb': glb });
}

function realModelSource(overrides = {}) {
  const packed = realPack();
  return {
    nodeId: '188:206',
    name: 'g1108_role_beeguardian_idle',
    settings: REAL_SETTINGS,
    chunks: packed.chunks,
    chunkCount: packed.chunks.length,
    ...overrides
  };
}

/** 重写 GLB：改 JSON 后重建 JSON 分块（4 字节空格填充）并保留 BIN。 */
function rewriteGlb(glb, mutate) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const binLength = glb.readUInt32LE(20 + jsonLength);
  const bin = glb.subarray(20 + jsonLength + 8, 20 + jsonLength + 8 + binLength);
  mutate(json);
  return composeGlb(json, bin);
}

function stripAnimations(glb = realGlb()) {
  return rewriteGlb(glb, json => { delete json.animations; });
}

function composeGlb(json, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binBuf = Buffer.concat([Buffer.from(bin), Buffer.alloc((4 - (bin.length % 4)) % 4, 0)]);
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); // 'glTF'
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonBuf.copy(out, 20);
  let at = 20 + jsonBuf.length;
  out.writeUInt32LE(binBuf.length, at);
  out.writeUInt32LE(0x004e4942, at + 4); // BIN
  binBuf.copy(out, at + 8);
  return out;
}

// ---------- 极小的 PNG 编码器（给自造 GLB 贴图用；不引第三方包） ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

/** 编一张 RGBA PNG；像素由 (x,y) => [r,g,b,a] 给出。 */
function encodePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const at = row + 1 + x * 4;
      raw[at] = r; raw[at + 1] = g; raw[at + 2] = b; raw[at + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/** 红绿蓝黄四象限的 32×32 贴图：贴图错误一眼能看出来。 */
function testPng(size = 32) {
  return encodePng(size, size, (x, y) => {
    const left = x < size / 2;
    const top = y < size / 2;
    if (left && top) return [230, 40, 40, 255];
    if (!left && top) return [40, 200, 60, 255];
    if (left && !top) return [40, 80, 230, 255];
    return [240, 210, 40, 255];
  });
}

// ---------- 自造小 GLB：一个带四色贴图的立方体 ----------

/**
 * 生成一个 36 索引 / 24 顶点的立方体 GLB。
 * animate=true 时给节点 0 加一个 1 秒的 rotation 通道（供 #107 用）。
 * alphaMode/doubleSided 可改，用来测材质还原。
 */
function buildCubeGlb(options = {}) {
  const { animate = false, withTexture = true, alphaMode = 'OPAQUE' } = options;
  const tex = testPng(32);
  // 6 个面，每个面 4 个顶点（position, normal, uv），各自用一块贴图像限。
  const faces = [
    // normal, four corners (CCW seen from outside), uv per corner
    [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], [[0, 1], [1, 1], [1, 0], [0, 0]]],
    [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]], [[0, 1], [1, 1], [1, 0], [0, 0]]],
    [[1, 0, 0], [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]], [[0, 1], [1, 1], [1, 0], [0, 0]]],
    [[-1, 0, 0], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]], [[0, 1], [1, 1], [1, 0], [0, 0]]],
    [[0, 1, 0], [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], [[0, 1], [1, 1], [1, 0], [0, 0]]],
    [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], [[0, 1], [1, 1], [1, 0], [0, 0]]]
  ];
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (let f = 0; f < faces.length; f += 1) {
    const [normal, corners, faceUv] = faces[f];
    for (let c = 0; c < 4; c += 1) {
      positions.push(corners[c][0], corners[c][1], corners[c][2]);
      normals.push(normal[0], normal[1], normal[2]);
      // 每个面取贴图的一个 2×2 象限，保证六面颜色不同。
      const quadrant = [0, 0, 1, 1, 2, 2][f] % 4;
      const [u, v] = faceUv[c];
      const su = (quadrant % 2) * 0.5;
      const sv = Math.floor(quadrant / 2) * 0.5;
      uvs.push(su + (u === 0 ? 0.01 : 0.49), sv + (v === 0 ? 0.01 : 0.49));
    }
    const base = f * 4;
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  const chunks = [];
  let byteLength = 0;
  const addView = (buffer, target) => {
    const padded = Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4, 0)]);
    const view = { buffer: 0, byteOffset: byteLength, byteLength: buffer.length };
    if (target) view.target = target;
    chunks.push(padded);
    byteLength += padded.length;
    return view;
  };
  const floatView = (values) => {
    const buf = Buffer.alloc(values.length * 4);
    for (let i = 0; i < values.length; i += 1) buf.writeFloatLE(values[i], i * 4);
    return buf;
  };
  const json = {
    asset: { version: '2.0', generator: 'selection-html-export #106 test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'cube', mesh: 0, children: animate ? [1] : [1] }, { name: 'child', translation: [0, 0.0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{
      name: 'quadrant',
      pbrMetallicRoughness: withTexture
        ? { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 }
        : { baseColorFactor: [0.9, 0.25, 0.2, 1], metallicFactor: 0, roughnessFactor: 0.8 },
      alphaMode: withTexture ? alphaMode : 'OPAQUE',
      doubleSided: true
    }],
    textures: withTexture ? [{ source: 0, sampler: 0 }] : [],
    images: withTexture ? [{ name: 'quadrants', mimeType: 'image/png' }] : [],
    samplers: withTexture ? [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }] : [],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 24, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' }
    ],
    bufferViews: [],
    buffers: [{ byteLength: 0 }]
  };

  json.bufferViews.push(addView(floatView(positions), 34962));
  json.bufferViews.push(addView(floatView(normals), 34962));
  json.bufferViews.push(addView(floatView(uvs), 34962));
  const indexBuf = Buffer.alloc(indices.length * 2);
  for (let i = 0; i < indices.length; i += 1) indexBuf.writeUInt16LE(indices[i], i * 2);
  json.bufferViews.push(addView(indexBuf, 34963));
  if (withTexture) {
    json.images[0].bufferView = json.bufferViews.length;
    json.bufferViews.push(addView(tex));
  }
  if (animate) {
    const times = [0, 1];
    const rotations = [0, 0, 0, 1, 0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)]; // 绕 Y 转 45°
    json.accessors.push({ bufferView: json.bufferViews.length, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] });
    json.bufferViews.push(addView(floatView(times)));
    json.accessors.push({ bufferView: json.bufferViews.length, componentType: 5126, count: 2, type: 'VEC4' });
    json.bufferViews.push(addView(floatView(rotations)));
    json.animations = [{
      name: 'cube-turn',
      samplers: [{ input: 4, output: 5, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }]
    }];
  }
  if (options.multiClip) {
    const tAcc = json.accessors.length;
    json.accessors.push({ bufferView: json.bufferViews.length, componentType: 5126, count: 3, type: 'SCALAR', min: [0], max: [1] });
    json.bufferViews.push(addView(floatView([0, 0.5, 1])));

    // clip 0: walk — STEP scale
    const sAcc = json.accessors.length;
    json.accessors.push({ bufferView: json.bufferViews.length, componentType: 5126, count: 3, type: 'VEC3' });
    json.bufferViews.push(addView(floatView([1, 1, 1, 0.6, 0.6, 0.6, 1, 1, 1])));

    // clip 1: hero_idle — CUBICSPLINE translation + LINEAR rotation + STEP scale
    const trAcc = json.accessors.length;
    // 3 keyframes × 3 (inTangent, value, outTangent) × 3 (vec3) = 27 floats
    json.accessors.push({ bufferView: json.bufferViews.length, componentType: 5126, count: 9, type: 'VEC3' });
    json.bufferViews.push(addView(floatView([
      0, 0, 0,  -0.5, 0, 0,  0, 0, 0,
      0, 0, 0,   0.5, 0.3, 0,  0, 0, 0,
      0, 0, 0,  -0.5, 0, 0,  0, 0, 0
    ])));

    const rotAcc = json.accessors.length;
    json.accessors.push({ bufferView: json.bufferViews.length, componentType: 5126, count: 3, type: 'VEC4' });
    json.bufferViews.push(addView(floatView([
      0, 0, 0, 1,
      0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4),
      0, 0, 0, 1
    ])));

    json.animations = [
      {
        name: 'walk',
        samplers: [{ input: tAcc, output: sAcc, interpolation: 'STEP' }],
        channels: [{ sampler: 0, target: { node: 0, path: 'scale' } }]
      },
      {
        name: 'hero_idle',
        samplers: [
          { input: tAcc, output: trAcc, interpolation: 'CUBICSPLINE' },
          { input: tAcc, output: rotAcc, interpolation: 'LINEAR' },
          { input: tAcc, output: sAcc, interpolation: 'STEP' }
        ],
        channels: [
          { sampler: 0, target: { node: 0, path: 'translation' } },
          { sampler: 1, target: { node: 0, path: 'rotation' } },
          { sampler: 2, target: { node: 0, path: 'scale' } }
        ]
      }
    ];
  }
  json.buffers[0].byteLength = byteLength;
  const bin = Buffer.concat(chunks);
  return composeGlb(json, bin);
}

module.exports = {
  REAL_GLB_PATH,
  REAL_SETTINGS,
  realGlb,
  packBytes,
  packModel,
  realPack,
  realModelSource,
  rewriteGlb,
  stripAnimations,
  composeGlb,
  encodePng,
  testPng,
  buildCubeGlb
};
