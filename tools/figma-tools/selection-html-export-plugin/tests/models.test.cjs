// #106：Pigma GLB 模型包（base64 分块 → gzip → pack → GLB）的纯函数校验与解析。
// 真实 fixture 取自 Figma 图层 188:206 的共享插件数据（probe2 已核对）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const {
  parseGlb,
  readPack,
  prepareModelSource,
  normalizeModelSettings,
  chooseAnimation,
  gunzipAtMost,
  base64ToBytes,
  bytesToBase64,
  MODEL_LIMITS,
  ModelError
} = require('../dist/models.cjs');
const {
  realGlb,
  REAL_SETTINGS,
  realModelSource,
  packModel,
  packBytes,
  rewriteGlb,
  stripAnimations,
  composeGlb,
  buildCubeGlb
} = require('./model-fixtures.cjs');

function glbParts(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const binStart = 20 + jsonLength + 8;
  return { json, binStart };
}

function imageBytes(glb, imageIndex) {
  const { json, binStart } = glbParts(glb);
  const view = json.bufferViews[json.images[imageIndex].bufferView];
  const at = binStart + (view.byteOffset ?? 0);
  return glb.subarray(at, at + view.byteLength);
}

test('真实目标 GLB：animations=1（idle ≈ 1.3667s）、3 张内嵌 PNG、3 个材质、6 套蒙皮', () => {
  const parsed = parseGlb(realGlb());
  assert.deepEqual(parsed.counts.animations, 1);
  assert.deepEqual(parsed.animations, [{
    index: 0,
    name: 'g1108_role_beeguardian_idle',
    duration: 1.366667,
    channels: 126,
    paths: ['translation', 'rotation']
  }]);
  assert.equal(parsed.counts.nodes, 90);
  assert.equal(parsed.counts.meshes, 10);
  assert.equal(parsed.counts.materials, 3);
  assert.equal(parsed.counts.textures, 3);
  assert.equal(parsed.counts.images, 3);
  assert.equal(parsed.counts.skins, 6);
  assert.equal(parsed.counts.triangles, 5626);
  assert.equal(parsed.counts.accessors, 192);
  assert.equal(parsed.images.length, 3);
  for (const image of parsed.images) {
    assert.equal(image.source, 'bufferView', '真实贴图必须内嵌在 GLB 的 BIN 里');
    assert.equal(image.mimeType, 'image/png');
    assert.ok(image.bytes.length > 1000);
  }
  assert.deepEqual(parsed.images.map(image => image.name), [
    'g1108_role_beeguardian_body.png',
    'g1108_role_beeguardian_head.png',
    'g1108_role_beeguardian_sword.png'
  ]);
  assert.equal(parsed.attachments.size, 0);
  const materials = parsed.json.materials;
  assert.equal(materials.length, 3);
  for (const material of materials) {
    assert.equal(material.alphaMode, 'MASK');
    assert.equal(material.doubleSided, true);
    assert.ok(material.pbrMetallicRoughness.baseColorTexture);
  }
});

test('真实模型分块 → prepareModelSource 成功：设置规整、GLB 字节一致、不含附件', async () => {
  const source = realModelSource();
  const result = await prepareModelSource(source);
  assert.equal(result.ok, true, result.ok ? '' : result.failure.reason);
  const model = result.model;
  assert.equal(model.nodeId, '188:206');
  assert.equal(model.file, 'g1108_role_beeguardian_idle.glb');
  assert.equal(model.glbBase64, realGlb().toString('base64'));
  assert.deepEqual(model.files, {});
  assert.equal(model.counts.images, 3);
  assert.equal(model.counts.materials, 3);
  assert.equal(model.animations.length, 1);
  assert.equal(model.animations[0].name, 'g1108_role_beeguardian_idle');
  assert.ok(Math.abs(model.animations[0].duration - 1.3666666667) < 1e-5);
  assert.equal(model.settings.fov, 21);
  assert.equal(model.settings.scale, 239);
  assert.equal(model.settings.fit, true);
  assert.equal(model.settings.alpha, 'cutout');
  assert.equal(model.settings.rx, 9.799999999999955);
  assert.equal(model.settings.lights.length, 1);
  assert.equal(model.settings.lights[0].type, 'sun');
  // Pigma 的 specular/shininess 是 0–100 的整数，规整成 shader 用的 0–1。
  assert.ok(Math.abs(model.settings.specular - 0.4) < 1e-9);
  assert.ok(Math.abs(model.settings.shininess - 0.5) < 1e-9);
});

test('去掉 animations 的真实 GLB：解析通过且动画摘要为空（可作 static）', async () => {
  const staticGlb = stripAnimations();
  assert.equal(parseGlb(staticGlb).animations.length, 0);
  const packed = packModel('g1108_role_beeguardian_idle.glb', { 'g1108_role_beeguardian_idle.glb': staticGlb });
  const result = await prepareModelSource(realModelSource({ chunks: packed.chunks, chunkCount: packed.chunks.length }));
  assert.equal(result.ok, true, result.ok ? '' : result.failure.reason);
  assert.deepEqual(result.model.animations, []);
});

test('分块不齐：缺整块 / 缺中间块 / 空块 / 数量不符都报 missing', async () => {
  const source = realModelSource();
  const cases = [
    [{ chunks: [] }, /没有收到任何/],
    [{ chunks: source.chunks.slice(0, 2) }, /声明 15 块，只收到 2 块/],
    [{ chunks: source.chunks.map((chunk, index) => (index === 4 ? '' : chunk)) }, /第 4 块.*缺失或为空/],
    [{ chunks: source.chunks.slice(0, 5) }, /声明 15 块，只收到 5 块/]
  ];
  for (const [overrides, pattern] of cases) {
    const result = await prepareModelSource({ ...source, ...overrides });
    assert.equal(result.ok, false);
    assert.equal(result.failure.category, 'missing');
    assert.match(result.failure.reason, pattern);
  }
});

test('分块大小可以不是 60000：任意切块只要拼回合法 base64 就通过', async () => {
  const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb() }, 250);
  assert.ok(packed.chunks.length > 3);
  const result = await prepareModelSource({
    nodeId: 'n', name: 'cube', settings: { ...REAL_SETTINGS, file: 'cube.glb' },
    chunks: packed.chunks, chunkCount: packed.chunks.length
  });
  assert.equal(result.ok, true, result.ok ? '' : result.failure.reason);
  assert.equal(result.model.counts.images, 1);
  assert.equal(result.model.counts.materials, 1);
});

test('损坏的 base64 / gzip / pack：都报 parse，不抛异常', async () => {
  const source = realModelSource();
  const badBase64 = source.chunks.slice();
  badBase64[0] = '!!!!' + badBase64[0].slice(4);
  let result = await prepareModelSource({ ...source, chunks: badBase64 });
  assert.equal(result.ok, false);
  assert.equal(result.failure.category, 'parse');
  assert.match(result.failure.reason, /base64/);

  const garbage = Buffer.from('this is not gzip at all').toString('base64');
  result = await prepareModelSource({ ...source, chunks: [garbage], chunkCount: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.failure.category, 'parse');
  assert.match(result.failure.reason, /gzip 解压失败/);

  const truncated = source.chunks.join('').slice(0, 400);
  result = await prepareModelSource({ ...source, chunks: [truncated], chunkCount: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.failure.category, 'parse');
});

test('pack 头校验：头长越界、JSON 无效、大小之和不符、主文件缺失、重复文件名', () => {
  const raw = Buffer.from(packBytes('main.glb', { 'main.glb': Buffer.from([1, 2, 3, 4]) }));
  assert.equal(readPack(raw).files.get('main.glb').length, 4);

  const badLength = Buffer.from(raw);
  badLength.writeUInt32LE(raw.length + 100, 0);
  assert.throws(() => readPack(badLength), error => error instanceof ModelError && error.category === 'parse' && /头长度无效/.test(error.message));

  const badJson = Buffer.from(raw);
  badJson[4] = 0x21; // '!'：JSON 解析失败
  assert.throws(() => readPack(badJson), error => error instanceof ModelError && error.category === 'parse' && /JSON 无效/.test(error.message));

  const extra = Buffer.concat([raw, Buffer.from([9])]);
  assert.throws(() => readPack(extra), error => /大小之和与包长不一致/.test(error.message));

  const header = Buffer.from(JSON.stringify({ main: 'missing.glb', files: [['main.glb', 4]] }));
  const noMain = Buffer.alloc(4 + header.length + 4);
  noMain.writeUInt32LE(header.length, 0);
  header.copy(noMain, 4);
  assert.throws(() => readPack(noMain), error => /主文件.*不在文件清单/.test(error.message));

  const dupHeader = Buffer.from(JSON.stringify({ main: 'a', files: [['a', 2], ['a', 2]] }));
  const dup = Buffer.alloc(4 + dupHeader.length + 4);
  dup.writeUInt32LE(dupHeader.length, 0);
  dupHeader.copy(dup, 4);
  assert.throws(() => readPack(dup), error => /重复文件名/.test(error.message));
});

test('资源上限：base64 过长 / 解压超过上限 / accessor 数量超限都报 resource', async () => {
  const source = realModelSource();
  let result = await prepareModelSource(source, { limits: { maxBase64Chars: 1000 } });
  assert.equal(result.ok, false);
  assert.equal(result.failure.category, 'resource');
  assert.match(result.failure.reason, /上限/);

  result = await prepareModelSource(source, { limits: { maxPackBytes: 1000 } });
  assert.equal(result.ok, false);
  assert.equal(result.failure.category, 'resource');
  assert.match(result.failure.reason, /解压后超过/);

  const glb = buildCubeGlb();
  const parsedResult = (() => { try { parseGlb(glb, { limits: { maxAccessorCount: 2 } }); return null; } catch (error) { return error; } })();
  assert.ok(parsedResult instanceof ModelError);
  assert.equal(parsedResult.category, 'resource');
  assert.match(parsedResult.message, /accessor/);
});

test('gunzipAtMost 在输出超限时中止（防 zip bomb）', async () => {
  const gz = zlib.gzipSync(Buffer.alloc(100000, 7));
  await assert.rejects(() => gunzipAtMost(gz, 1000), error => error instanceof ModelError && error.category === 'resource' && /超过/.test(error.message));
  assert.equal((await gunzipAtMost(gz, 100000)).length, 100000);
});

test('base64 往返（含大字节）保持原样，非法 base64 抛 parse', () => {
  const bytes = new Uint8Array(70000);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 37) & 255;
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
  assert.throws(() => base64ToBytes('not base64!!'), error => error instanceof ModelError && error.category === 'parse');
  assert.throws(() => base64ToBytes(''), error => error instanceof ModelError && error.category === 'missing');
});

test('附件只能从图层包 files 解析：缺失报 resource，提供后成功并随模型输出', async () => {
  const original = realGlb();
  const png = imageBytes(original, 0);
  const external = rewriteGlb(original, json => {
    json.images[0] = { name: 'body.png', uri: 'textures/body.png' };
  });
  assert.throws(() => parseGlb(external), error => error instanceof ModelError && error.category === 'resource' && /附件在模型包里缺失.*textures\/body\.png/.test(error.message));

  const packed = packModel('model.glb', { 'model.glb': external, 'textures/body.png': png });
  const source = { nodeId: 'x', name: '附件模型', settings: { ...REAL_SETTINGS, file: 'model.glb' }, chunks: packed.chunks, chunkCount: packed.chunks.length };
  const result = await prepareModelSource(source);
  assert.equal(result.ok, true, result.ok ? '' : result.failure.reason);
  assert.deepEqual(Object.keys(result.model.files), ['textures/body.png']);
  assert.equal(result.model.files['textures/body.png'], png.toString('base64'));
});

test('外链 URI（http/https/协议相对）一律禁止，即使给了 files 也不回退', () => {
  for (const uri of ['https://example.com/a.png', 'http://example.com/a.png', '//cdn.example.com/a.png']) {
    const external = rewriteGlb(realGlb(), json => { json.images[0] = { uri }; });
    assert.throws(
      () => parseGlb(external, { files: new Map([['a.png', Buffer.from([1, 2, 3])]]) }),
      error => error instanceof ModelError && error.category === 'resource' && /外链 URI/.test(error.message),
      uri
    );
  }
  const bufferExternal = rewriteGlb(realGlb(), json => { json.buffers[0].uri = 'https://example.com/model.bin'; });
  assert.throws(() => parseGlb(bufferExternal), error => /外链 URI/.test(error.message));
});

test('settings.textures 选用的附件缺失报 resource；存在则随文件输出', async () => {
  const glb = buildCubeGlb();
  const base = { nodeId: 'x', name: 'cube', chunks: packModel('cube.glb', { 'cube.glb': glb }).chunks };
  let result = await prepareModelSource({ ...base, settings: { ...REAL_SETTINGS, file: 'cube.glb', textures: { '*': 'picked.png' } } });
  assert.equal(result.ok, false);
  assert.equal(result.failure.category, 'resource');
  assert.match(result.failure.reason, /选用的贴图.*picked\.png/);

  // 用同样的图片字节作为包内附件。
  const png = require('./model-fixtures.cjs').testPng(8);
  const packed = packModel('cube.glb', { 'cube.glb': glb, 'picked.png': png });
  result = await prepareModelSource({
    nodeId: 'x', name: 'cube', settings: { ...REAL_SETTINGS, file: 'cube.glb', textures: { '*': 'picked.png' } },
    chunks: packed.chunks, chunkCount: packed.chunks.length
  });
  assert.equal(result.ok, true, result.ok ? '' : result.failure.reason);
  assert.equal(result.model.files['picked.png'], png.toString('base64'));
});

test('贴图/材质结构校验：无像素的图片报 resource；指到不存在的纹理/材质引用报 parse', () => {
  const noPixels = rewriteGlb(realGlb(), json => { json.images[0] = { name: 'body.png' }; });
  assert.throws(() => parseGlb(noPixels), error => error instanceof ModelError && error.category === 'resource' && /没有可用的像素数据/.test(error.message));

  const badSource = rewriteGlb(realGlb(), json => { json.textures[0].source = 99; });
  assert.throws(() => parseGlb(badSource), error => error instanceof ModelError && error.category === 'parse' && /textures\[0\]\.source/.test(error.message));

  const badMaterial = rewriteGlb(realGlb(), json => { json.materials[0].pbrMetallicRoughness.baseColorTexture.index = 99; });
  assert.throws(() => parseGlb(badMaterial), error => error instanceof ModelError && error.category === 'parse' && /baseColorTexture/.test(error.message));

  const noTexture = rewriteGlb(realGlb(), json => { delete json.textures[0].source; });
  assert.throws(() => parseGlb(noTexture), error => error instanceof ModelError && error.category === 'resource' && /没有图片源/.test(error.message));
});

test('GLB 头/JSON/BIN/accessor/节点校验：坏文件都有明确 parse 原因', () => {
  const glb = realGlb();
  const cases = [];
  const badMagic = Buffer.from(glb); badMagic.writeUInt32LE(0x12345678, 0);
  cases.push([badMagic, /魔数/]);
  const badVersion = Buffer.from(glb); badVersion.writeUInt32LE(3, 4);
  cases.push([badVersion, /版本/]);
  const badLength = Buffer.from(glb); badLength.writeUInt32LE(glb.length - 4, 8);
  cases.push([badLength, /声明长度/]);
  const badJson = Buffer.from(glb); badJson[20] = 0x21; // JSON 首字符改成 '!'
  cases.push([badJson, /JSON 分块无法解析|JSON 分块不是对象|JSON 分块/]);
  const badAccessor = rewriteGlb(glb, json => { json.accessors[0].byteOffset = 99999999; json.accessors[0].bufferView = 0; });
  cases.push([badAccessor, /accessors\[0\] 超出 bufferView 范围/]);
  const badNodeMesh = rewriteGlb(glb, json => { json.nodes[0].mesh = 99; });
  cases.push([badNodeMesh, /nodes\[0\]\.mesh/]);
  const badScene = rewriteGlb(glb, json => { json.scenes[0].nodes = [1234]; });
  cases.push([badScene, /scenes\[0\]\.nodes/]);
  const cycle = rewriteGlb(glb, json => { json.nodes[0].children = [0]; });
  cases.push([cycle, /循环/]);
  const noAsset = rewriteGlb(glb, json => { delete json.asset; });
  cases.push([noAsset, /glTF 2\.0/]);
  for (const [bytes, pattern] of cases) {
    assert.throws(() => parseGlb(bytes), error => error instanceof ModelError && error.category === 'parse' && pattern.test(error.message), String(pattern));
  }

  // 只有 JSON 分块、没有 BIN：buffer 没有 uri 时必须报缺二进制。
  const jsonLength = glb.readUInt32LE(12);
  const jsonOnly = Buffer.alloc(20 + jsonLength);
  glb.copy(jsonOnly, 0, 0, 20 + jsonLength);
  jsonOnly.writeUInt32LE(jsonOnly.length, 8);
  assert.throws(() => parseGlb(jsonOnly), error => error instanceof ModelError && error.category === 'parse' && /缺少内嵌 BIN/.test(error.message));
});

test('动画结构校验：坏 sampler 报 parse；不支持的通道报 resource；空 animations = 静态', () => {
  const badSampler = rewriteGlb(realGlb(), json => { json.animations[0].channels[0].sampler = 999; });
  assert.throws(() => parseGlb(badSampler), error => error instanceof ModelError && error.category === 'parse' && /channels\[0\]\.sampler/.test(error.message));

  const badInterpolation = rewriteGlb(realGlb(), json => { json.animations[0].samplers[0].interpolation = 'MAGIC'; });
  assert.throws(() => parseGlb(badInterpolation), error => error instanceof ModelError && error.category === 'parse' && /插值方式/.test(error.message));

  const badTarget = rewriteGlb(realGlb(), json => { json.animations[0].channels[0].target.path = 'weights'; });
  assert.throws(() => parseGlb(badTarget), error => error instanceof ModelError && error.category === 'resource' && /weights/.test(error.message));

  const badCount = rewriteGlb(realGlb(), json => { json.animations[0].samplers[0].output = 999; });
  assert.throws(() => parseGlb(badCount), error => error instanceof ModelError && error instanceof ModelError && /sampler\.output/.test(error.message));

  const noAnimations = rewriteGlb(realGlb(), json => { json.animations = []; });
  assert.deepEqual(parseGlb(noAnimations).animations, []);
});

test('小 GLB（四色贴图立方体）通过全部校验；带动画版本给出 1 秒动画摘要', () => {
  const plain = parseGlb(buildCubeGlb());
  assert.equal(plain.counts.triangles, 12);
  assert.equal(plain.images.length, 1);
  assert.equal(plain.images[0].source, 'bufferView');
  assert.equal(plain.animations.length, 0);
  const animated = parseGlb(buildCubeGlb({ animate: true }));
  assert.equal(animated.animations.length, 1);
  assert.equal(animated.animations[0].name, 'cube-turn');
  assert.equal(animated.animations[0].duration, 1);
  assert.equal(animated.animations[0].channels, 1);
  assert.deepEqual(animated.animations[0].paths, ['rotation']);
});

test('normalizeModelSettings：无 model 字段抛错，缺省值/范围按 Pigma 口径填', () => {
  assert.throws(() => normalizeModelSettings(null), error => error instanceof ModelError && error.category === 'parse');
  assert.throws(() => normalizeModelSettings({ file: 'x.glb' }), error => /model 字段/.test(error.message));
  const settings = normalizeModelSettings({ model: 'm', fov: 400, alpha: 'bogus', lights: [] });
  assert.equal(settings.fov, 120);
  assert.equal(settings.alpha, 'cutout');
  assert.equal(settings.lights.length, 1);
  assert.equal(settings.lights[0].type, 'sun');
  assert.equal(settings.spf, undefined);
  assert.equal(settings.metalness, 0);
});

test('chooseAnimation：有效索引优先，否则 idle/待机，再否则 0；无动画返回 -1', () => {
  const animations = [
    { index: 0, name: 'walk', duration: 1, channels: 1, paths: ['rotation'] },
    { index: 1, name: 'hero_idle_loop', duration: 2, channels: 1, paths: ['rotation'] }
  ];
  assert.equal(chooseAnimation(animations, 0), 0);
  assert.equal(chooseAnimation(animations, 1), 1);
  assert.equal(chooseAnimation(animations, 5), 1);
  assert.equal(chooseAnimation([{ index: 0, name: 'walk', duration: 1, channels: 1, paths: [] }], -1), 0);
  assert.equal(chooseAnimation([], 0), -1);
  assert.equal(chooseAnimation([{ index: 0, name: '待机', duration: 1, channels: 1, paths: [] }], -1), 0);
});

test('MODEL_LIMITS 是明确的资源上限（防 zip bomb / 超大模型）', () => {
  assert.equal(MODEL_LIMITS.maxBase64Chars, 32 * 1024 * 1024);
  assert.equal(MODEL_LIMITS.maxPackBytes, 64 * 1024 * 1024);
  assert.equal(MODEL_LIMITS.maxFiles, 256);
  assert.ok(MODEL_LIMITS.maxGlbBytes <= 48 * 1024 * 1024);
});
