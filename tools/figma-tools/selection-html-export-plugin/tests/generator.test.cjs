const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sampleExport } = require('./sample-export.cjs');

/** 取某个节点对应的那个 div 标签原文；属性顺序与换行不影响断言。 */
function tagOf(html, nodeId) {
  const match = html.match(new RegExp(`<div [^>]*data-node-id="${nodeId}"[^>]*>`));
  assert.ok(match, `找不到节点 ${nodeId} 的图层元素`);
  return match[0];
}

test('导出稿是单屏 HTML：固定设计尺寸的 stage 与按几何写死的绝对定位图层', () => {
  const { html } = sampleExport();

  assert.match(html, /^<!DOCTYPE html>/);
  assert.equal(html.match(/<section class="screen"/g).length, 1, '当前只产出一屏');
  assert.doesNotMatch(html, /screen-switcher/, '单屏不渲染屏切换器');
  assert.match(html, /--design-width:\s*800px/);
  assert.match(html, /--design-height:\s*600px/);

  // stage 尺寸等于 Frame 尺寸。
  const stage = tagOf(html, '1:2');
  assert.match(stage, /class="stage"/);
  assert.match(stage, /data-layer="主界面"/);
  assert.match(stage, /width:800px/);
  assert.match(stage, /height:600px/);

  // 每个图层元素都带图层名、节点 ID 与写死的 px 几何。
  const title = tagOf(html, '1:3');
  assert.match(title, /class="layer"/);
  assert.match(title, /data-layer="标题文本"/);
  assert.match(title, /style="[^"]*left:24px;top:16px;width:320px;height:40px/);

  const panel = tagOf(html, '1:4');
  assert.match(panel, /data-layer="底板"/);
  assert.match(panel, /style="[^"]*left:40px;top:80px;width:400px;height:240px/);

  // 子图层坐标相对父图层，不累加成绝对坐标（56 / 104 是两者之和）。
  const button = tagOf(html, '1:5');
  assert.match(button, /data-layer="按钮 底"/);
  assert.match(button, /style="[^"]*left:16px;top:24px;width:120px;height:44px/);
  assert.doesNotMatch(html, /left:56px;top:104px/);
});

test('纯色填充渲染成背景色，图层名等用户内容一律转义', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      name: '主界面 <script>alert(1)</script>',
      children: [
        root.children[0],
        {
          ...root.children[1],
          name: '按钮 <img src=x onerror="alert(2)"> & \'引号\'',
          children: []
        }
      ]
    })
  });

  // 纯色填充：图层自身不透明时用 rgb()，半透明填充用 rgba()。
  assert.match(tagOf(html, '1:4'), /background-color:rgba\(255, 102, 51, 0\.5\)/);
  assert.match(tagOf(html, '1:3'), /^<div [^>]*>/);
  assert.doesNotMatch(tagOf(html, '1:3'), /background-color/, '没有纯色填充的图层不写背景色');

  // 图层名是用户内容：拼进属性前必须转义，不能原样落进 HTML。
  assert.match(html, /data-layer="主界面 &lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(html, /data-layer="按钮 &lt;img src=x onerror=&quot;alert\(2\)&quot;&gt; &amp; &#39;引号&#39;"/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

const PROMPT_TITLES = [
  '1. 这是什么',
  '2. 硬约束（不许做什么）',
  '3. 结构怎么读',
  '4. 加交互与动画的约定',
  '5. 怎么自查',
  '6. 变更记录',
  '7. 元数据指引'
];

test('顶部固化提示词 v1 分七段，页面内说明浮层默认折叠', () => {
  const { html } = sampleExport();
  const head = html.slice(0, html.indexOf('<style>'));

  assert.match(head, /固化提示词 v1/);
  for (const title of PROMPT_TITLES) {
    assert.ok(head.includes(`【${title}】`), `顶部注释缺少「${title}」`);
    // 同一份说明也在页面内浮层里，供人阅读。
    assert.equal(html.split(title).length - 1, 2, `「${title}」应同时出现在注释与浮层里`);
  }

  // HTML 注释的正文里不能出现两个连续连字符，也不能以连字符开头或结尾，否则注释会被提前截断。
  const commentBody = head.slice(head.indexOf('<!--'));
  const bodies = [...commentBody.matchAll(/<!--([\s\S]*?)-->/g)].map(match => match[1]);
  assert.ok(bodies.length >= PROMPT_TITLES.length * 2, '七段说明都要写进顶部注释');
  for (const body of bodies) {
    assert.doesNotMatch(body, /--/, '注释正文里不能有连续连字符：' + body.trim().slice(0, 20));
    assert.doesNotMatch(body, /^-|-$/, '注释正文不能以连字符开头或结尾');
  }

  const toggle = html.match(/<button [^>]*id="prompt-toggle"[^>]*>/)[0];
  assert.match(toggle, /class="prompt-toggle"/);
  assert.match(toggle, /aria-expanded="false"/, '说明浮层默认折叠');
  assert.match(toggle, /aria-controls="prompt-body"/);
  assert.match(html, /<button [^>]*id="prompt-toggle"[^>]*>\s*<span>说明与协作须知/);
  assert.match(html, /<div class="prompt-body" id="prompt-body" hidden>/);
  assert.match(html, /<h2>1\. 这是什么<\/h2>/);
});

test('末尾元数据记录源文件、页面、Frame、导出时间与图层数，且不含 Figma 链接', () => {
  const { html, report } = sampleExport();
  const script = html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/);
  assert.ok(script, '文件末尾必须有 JSON 元数据');
  const metadata = JSON.parse(script[1]);

  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.promptVersion, 'v1');
  assert.equal(metadata.sourceName, '示例文件');
  assert.equal(metadata.pageName, '主页面');
  assert.deepEqual(metadata.frame, { name: '主界面', width: 800, height: 600 });
  assert.equal(metadata.exportedAt, '2026-12-05T08:00:00.000Z');
  assert.equal(metadata.layers, 4);
  // 元数据在正文之后（末尾），且不带 Figma 链接。
  assert.ok(html.indexOf('id="export-metadata"') > html.indexOf('</main>'));
  assert.doesNotMatch(html, /figma\.com/i);
  assert.doesNotMatch(html, /https?:\/\//);

  assert.equal(report.screens, 1);
  assert.equal(report.layers, 4);
  assert.equal(report.assets, 0);
  assert.equal(report.bytes, Buffer.byteLength(html, 'utf8'));
  assert.deepEqual(report.flatLayers, []);
  assert.deepEqual(report.downscaled, []);
  assert.deepEqual(report.missingFonts, []);
  assert.deepEqual(report.hiddenLayers, []);
  assert.deepEqual(report.skippedLayers, []);
});

test('不可见图层不进 HTML，但仍记入报告的隐藏层清单', () => {
  const { html, report } = sampleExport({
    root: root => ({
      ...root,
      children: [
        ...root.children,
        {
          id: '1:6',
          name: '隐藏角标',
          kind: 'VECTOR',
          x: 8,
          y: 8,
          w: 16,
          h: 16,
          visible: false,
          fill: { type: 'SOLID', color: { r: 1, g: 0, b: 0 } },
          children: []
        }
      ]
    })
  });

  assert.doesNotMatch(html, /1:6/, '隐藏图层不产生元素');
  assert.doesNotMatch(html, /data-layer="隐藏角标"/);
  assert.deepEqual(report.hiddenLayers, ['隐藏角标']);
  assert.equal(report.layers, 4, '图层数只算真正写进 HTML 的元素');
});
