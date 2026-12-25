// #106／#107：生成器与报告在 3D 模型层上的接缝测试（无动画 static / 有动画 playing / 失败降级 / 隐藏层）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateExport } = require('../dist/generator.cjs');
const { prepareModelSource } = require('../dist/models.cjs');
const { META } = require('./sample-export.cjs');
const {
  REAL_SETTINGS,
  realModelSource,
  packModel,
  stripAnimations,
  rewriteGlb,
  realGlb,
  buildCubeGlb,
  testPng
} = require('./model-fixtures.cjs');

function makeModelFrame(overrides = {}) {
  return {
    id: '157:7632',
    name: '召唤秘阵',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 1280,
    h: 720,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.08, g: 0.08, b: 0.1 }, opacity: 1 },
    fills: [{ type: 'SOLID', color: { r: 0.08, g: 0.08, b: 0.1 }, opacity: 1 }],
    children: [
      {
        id: '188:206',
        name: 'g1108_role_beeguardian_idle',
        kind: 'IMAGE',
        x: 120,
        y: 60,
        w: 420,
        h: 460,
        visible: true,
        fill: null,
        fills: [],
        imageHash: 'preview-hash',
        imageScaleMode: 'FILL',
        model: { file: 'g1108_role_beeguardian_idle.glb' },
        children: [],
        ...overrides
      },
      {
        id: '157:9999',
        name: '伴随按钮',
        kind: 'VECTOR',
        x: 600,
        y: 500,
        w: 180,
        h: 56,
        visible: true,
        fill: { type: 'SOLID', color: { r: 0.2, g: 0.5, b: 0.9 }, opacity: 1 },
        fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.5, b: 0.9 }, opacity: 1 }],
        children: []
      }
    ]
  };
}

function previewAsset() {
  const png = testPng(16);
  return [{
    hash: 'preview-hash',
    mime: 'image/png',
    base64: png.toString('base64'),
    width: 16,
    height: 16,
    sourceWidth: 16,
    sourceHeight: 16
  }];
}

function readMetadata(html) {
  const match = html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/);
  assert.ok(match, 'HTML 必须包含 #export-metadata');
  return JSON.parse(match[1]);
}

test('无内置动画的可解码 GLB（即使图层名含 idle）：report 标 static、animation=null、complete=true', async () => {
  const packed = packModel('beeguardian-static.glb', { 'beeguardian-static.glb': stripAnimations() });
  const prepared = await prepareModelSource(realModelSource({
    chunks: packed.chunks,
    chunkCount: packed.chunks.length,
    settings: { ...REAL_SETTINGS, file: 'beeguardian-static.glb' }
  }));
  assert.equal(prepared.ok, true);

  const { html, report } = generateExport({
    root: makeModelFrame({ name: 'g1108_role_beeguardian_idle' }),
    meta: META,
    assets: previewAsset(),
    models: [prepared.model]
  });

  assert.equal(report.complete, true);
  assert.equal(report.issueCounts.model, 0);
  assert.equal(report.modelLayers.length, 1);
  assert.equal(report.modelLayers[0].id, '188:206');
  assert.equal(report.modelLayers[0].state, 'static');
  assert.equal(report.modelLayers[0].hasAnimations, false);
  assert.equal(report.modelLayers[0].animation, null);
  assert.deepEqual(report.modelLayers[0].animations, []);

  assert.match(html, /data-node-id="188:206"[^>]*data-model="1"/);
  assert.match(html, /data-model-state="pending"/);
  assert.match(html, /data-model-has-animations="0"/);
  assert.match(html, /<canvas class="model-canvas"/);
  assert.match(html, /id="model-payload"/);
  assert.match(html, /webgl2/, '内嵌离线 WebGL2 运行时');

  const metadata = readMetadata(html);
  assert.equal(metadata.complete, true);
  assert.equal(metadata.modelLayers.length, 1);
  assert.equal(metadata.modelLayers[0].state, 'static');
  assert.equal(metadata.modelLayers[0].hasAnimations, false);
  assert.equal(metadata.modelLayers[0].animation, null);
});

test('含内置动画的真实 GLB：report 标 playing、选中真实 idle 片段且无缺项', async () => {
  const prepared = await prepareModelSource(realModelSource());
  assert.equal(prepared.ok, true);

  const { html, report } = generateExport({
    root: makeModelFrame(),
    meta: META,
    assets: previewAsset(),
    models: [prepared.model]
  });

  assert.equal(report.complete, true);
  assert.equal(report.issueCounts.model, 0);
  assert.equal(report.modelLayers.length, 1);
  assert.equal(report.modelLayers[0].state, 'playing');
  assert.equal(report.modelLayers[0].hasAnimations, true);
  assert.deepEqual(report.modelLayers[0].animation, {
    index: 0,
    name: 'g1108_role_beeguardian_idle',
    duration: 1.366667
  });
  assert.equal(report.modelLayers[0].animations.length, 1);
  assert.equal(report.modelLayers[0].animations[0].name, 'g1108_role_beeguardian_idle');

  assert.match(html, /data-model-has-animations="1"/);
  assert.match(html, /data-model-animations="1"/);
  assert.match(html, /data-model-animation-index="0"/);
  assert.match(html, /data-model-animation="g1108_role_beeguardian_idle"/);
  const metadata = readMetadata(html);
  assert.equal(metadata.modelLayers[0].state, 'playing');
  assert.equal(metadata.modelLayers[0].hasAnimations, true);
  assert.deepEqual(metadata.modelLayers[0].animation, {
    index: 0,
    name: 'g1108_role_beeguardian_idle',
    duration: 1.366667
  });
});

test('多动画确定性选择：优先有效 settings.animation，否则待机片段，再否则第 0 个', async () => {
  const multiClipGlb = rewriteGlb(buildCubeGlb({ animate: true }), json => {
    const base = json.animations[0];
    json.animations = [
      { ...base, name: 'attack_01' },
      { ...base, name: 'hero_idle_loop' },
      { ...base, name: 'run' }
    ];
  });
  const packed = packModel('multi.glb', { 'multi.glb': multiClipGlb });

  // settings.animation=2 有效 → 选 2 (run)
  const pExplicit = await prepareModelSource({
    nodeId: '188:206',
    name: '多层动画',
    settings: { ...REAL_SETTINGS, file: 'multi.glb', animation: 2 },
    chunks: packed.chunks,
    chunkCount: packed.chunks.length
  });
  assert.equal(pExplicit.ok, true);
  const rExplicit = generateExport({
    root: makeModelFrame(),
    meta: META,
    assets: previewAsset(),
    models: [pExplicit.model]
  }).report;
  assert.equal(rExplicit.modelLayers[0].state, 'playing');
  assert.equal(rExplicit.modelLayers[0].animation.index, 2);
  assert.equal(rExplicit.modelLayers[0].animation.name, 'run');

  // settings.animation=-1 无效 → 选含 idle 的片段 1
  const pIdle = await prepareModelSource({
    nodeId: '188:206',
    name: '多层动画',
    settings: { ...REAL_SETTINGS, file: 'multi.glb', animation: -1 },
    chunks: packed.chunks,
    chunkCount: packed.chunks.length
  });
  assert.equal(pIdle.ok, true);
  const rIdle = generateExport({
    root: makeModelFrame(),
    meta: META,
    assets: previewAsset(),
    models: [pIdle.model]
  }).report;
  assert.equal(rIdle.modelLayers[0].animation.index, 1);
  assert.equal(rIdle.modelLayers[0].animation.name, 'hero_idle_loop');
});

test('动画损坏/不支持通道（如 weights）：prepareModelSource 报失败，生成器记 model 缺项且不伪装成 static', async () => {
  const brokenAnimGlb = rewriteGlb(realGlb(), json => {
    json.animations[0].channels[0].target.path = 'weights';
  });
  const packed = packModel('broken-anim.glb', { 'broken-anim.glb': brokenAnimGlb });
  const prepared = await prepareModelSource(realModelSource({
    chunks: packed.chunks,
    chunkCount: packed.chunks.length,
    settings: { ...REAL_SETTINGS, file: 'broken-anim.glb' }
  }));
  assert.equal(prepared.ok, false);
  const { html, report } = generateExport({
    root: makeModelFrame(),
    meta: META,
    assets: previewAsset(),
    modelFailures: [prepared.failure]
  });
  assert.equal(report.complete, false);
  assert.equal(report.issueCounts.model, 1);
  assert.equal(report.modelLayers[0].state, 'error');
  assert.match(report.modelLayers[0].reason, /weights/);
  assert.match(html, /data-model-state="error"/);
  assert.match(html, /data-layer="伴随按钮"/);
});

test('模型失败（缺块/损坏）：保留预览图与可见诊断、记 model 缺项且 complete=false，不阻断其它图层', () => {
  const failure = {
    nodeId: '188:206',
    name: 'g1108_role_beeguardian_idle',
    category: 'missing',
    reason: '模型分块不齐：声明 15 块，只收到 2 块'
  };
  const { html, report } = generateExport({
    root: makeModelFrame(),
    meta: META,
    assets: previewAsset(),
    modelFailures: [failure]
  });

  assert.equal(report.complete, false);
  assert.equal(report.issueCounts.model, 1);
  assert.equal(report.issues.length, 1);
  assert.equal(report.issues[0].kind, 'model');
  assert.match(report.issues[0].reason, /分块不齐/);
  assert.equal(report.modelLayers.length, 1);
  assert.equal(report.modelLayers[0].state, 'error');

  // 预览图仍保留，诊断条可见（无 hidden），且兄弟图层照常导出。
  assert.match(html, /data-model-state="error"/);
  assert.match(html, /class="fill-image"/);
  assert.match(html, /<div class="model-diagnostic" role="status">3D 模型降级（预览图）：模型分块不齐/);
  assert.match(html, /data-layer="伴随按钮"/);
  assert.doesNotMatch(html, /id="model-payload"/);

  const metadata = readMetadata(html);
  assert.equal(metadata.complete, false);
  assert.equal(metadata.modelLayers[0].state, 'error');
});

test('隐藏的失败模型层不让整次导出变成有缺项', () => {
  const { report } = generateExport({
    root: makeModelFrame({ visible: false }),
    meta: META,
    assets: previewAsset(),
    modelFailures: [{ nodeId: '188:206', name: '隐藏模型', category: 'missing', reason: '缺块' }]
  });
  assert.equal(report.complete, true);
  assert.equal(report.issueCounts.model, 0);
  assert.equal(report.modelLayers[0].state, 'error');
});

test('不含 3D 模型的普通导出不注入 model-payload 与 WebGL2 运行时', () => {
  const { html, report } = generateExport({
    root: {
      id: '1:1', name: '普通屏', kind: 'FRAME', x: 0, y: 0, w: 400, h: 300,
      visible: true, fill: null, fills: [], children: []
    },
    meta: META
  });
  assert.equal(report.complete, true);
  assert.deepEqual(report.modelLayers, []);
  assert.doesNotMatch(html, /id="model-payload"/);
  assert.doesNotMatch(html, /bootModels/);
});
