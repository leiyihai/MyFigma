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

test('三层嵌套 Frame 的坐标逐级相对，不出现叠加位移', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:10',
          name: '外层',
          kind: 'FRAME',
          x: 100,
          y: 50,
          w: 300,
          h: 200,
          visible: true,
          fill: null,
          children: [
            {
              id: '1:11',
              name: '中层',
              kind: 'FRAME',
              x: 20,
              y: 30,
              w: 200,
              h: 120,
              visible: true,
              fill: null,
              children: [
                { id: '1:12', name: '内层', kind: 'FRAME', x: 5, y: 7, w: 40, h: 20, visible: true, fill: { type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.6 } }, children: [] }
              ]
            }
          ]
        }
      ]
    })
  });

  assert.match(tagOf(html, '1:10'), /left:100px;top:50px;width:300px;height:200px/);
  assert.match(tagOf(html, '1:11'), /left:20px;top:30px;width:200px;height:120px/);
  assert.match(tagOf(html, '1:12'), /left:5px;top:7px;width:40px;height:20px/);
  // 任何一层都不应该出现把祖先偏移累加进去的坐标。
  assert.doesNotMatch(html, /left:125px|top:87px|left:105px|top:57px/);
});

test('圆角逐角、父级裁剪与旋转按 Figma 约定换算', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      clipsContent: true,
      children: [
        ...root.children,
        {
          id: '1:7',
          name: '不等角卡片',
          kind: 'FRAME',
          x: 500,
          y: 40,
          w: 200,
          h: 120,
          visible: true,
          cornerRadii: [12, 0, 8, 4],
          clipsContent: true,
          rotation: -30,
          fill: { type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2 } },
          children: [
            { id: '1:8', name: '溢出子层', kind: 'VECTOR', x: -40, y: 10, w: 320, h: 40, visible: true, fill: null, children: [] }
          ]
        },
        {
          id: '1:9',
          name: '等角旋转块',
          kind: 'VECTOR',
          x: 100,
          y: 400,
          w: 80,
          h: 80,
          visible: true,
          cornerRadius: 6,
          rotation: 90,
          fill: null,
          children: []
        }
      ]
    })
  });

  // 父级 clipsContent → overflow: hidden，子层坐标仍相对父层。
  const stage = tagOf(html, '1:2');
  assert.match(stage, /overflow:hidden/);
  const card = tagOf(html, '1:7');
  assert.match(card, /overflow:hidden/);
  assert.match(card, /border-radius:12px 0px 8px 4px/);
  // Figma 的 rotation 是逆时针正值；CSS rotate 是顺时针正值，因此要取反。
  assert.match(card, /transform:translate\([-\d.]+px, [-\d.]+px\) rotate\(30deg\)/);
  assert.match(card, /transform-origin:50% 50%/);
  assert.match(tagOf(html, '1:8'), /left:-40px;top:10px;width:320px;height:40px/);

  assert.match(tagOf(html, '1:9'), /border-radius:6px/);
  assert.match(tagOf(html, '1:9'), /rotate\(-90deg\)/);
});

test('线性渐变按 gradientTransform 换算方向与色标位置', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '纵向渐变',
          kind: 'VECTOR',
          x: 0,
          y: 0,
          w: 400,
          h: 240,
          visible: true,
          fill: {
            type: 'GRADIENT_LINEAR',
            gradientTransform: [[0, 1, 0.25], [0, 1, 0]],
            opacity: 0.5,
            stops: [
              { position: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 0.75, color: { r: 0, g: 1, b: 0, a: 0.5 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
            ]
          },
          children: []
        }
      ]
    })
  });

  // 纵向（t = v + 0.25）对应 180deg；t 的范围是 [0.25, 1.25]，
  // 所以色标 0.5／0.75／1 落在 CSS 渐变线的 25%／50%／75%。
  assert.match(
    tagOf(html, '1:7'),
    /background-image:linear-gradient\(180deg, var\(--color-\d{2}\) 25%, var\(--color-\d{2}\) 50%, var\(--color-\d{2}\) 75%\)/
  );
  // 色标 alpha 乘上填充不透明度：0.5 × 0.5 = 0.25；颜色仍只声明一次。
  assert.match(html, /--color-\d{2}:\s*rgba\(0, 255, 0, 0\.25\)/);
  assert.match(html, /--color-\d{2}:\s*rgba\(255, 0, 0, 0\.5\)/);
  assert.match(html, /--color-\d{2}:\s*rgba\(0, 0, 255, 0\.5\)/);
});

test('线性渐变把归一化方向换算成像素空间的 CSS 角度', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '斜向渐变',
          kind: 'VECTOR',
          x: 0,
          y: 0,
          w: 400,
          h: 240,
          visible: true,
          fill: {
            type: 'GRADIENT_LINEAR',
            gradientTransform: [[1, 1, 0], [0, 1, 0]],
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
            ]
          },
          children: []
        },
        {
          id: '1:8',
          name: '横向渐变',
          kind: 'VECTOR',
          x: 0,
          y: 260,
          w: 120,
          h: 60,
          visible: true,
          fill: {
            type: 'GRADIENT_LINEAR',
            gradientTransform: [[1, 0, 0], [0, 1, 0]],
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
            ]
          },
          children: []
        }
      ]
    })
  });

  // 方向向量 (1/400, 1/240) → atan2(1/400, −1/240) ≈ 149.036°；
  // t 在盒内从 0 到 2，因此色标 0／1 对应 0%／50%。
  assert.match(
    tagOf(html, '1:7'),
    /background-image:linear-gradient\(149\.036deg, var\(--color-\d{2}\) 0%, var\(--color-\d{2}\) 50%\)/
  );
  // 恒等变换是「从左到右」，CSS 角度为 90deg。
  assert.match(
    tagOf(html, '1:8'),
    /background-image:linear-gradient\(90deg, var\(--color-\d{2}\) 0%, var\(--color-\d{2}\) 100%\)/
  );
});

test('径向渐变按 gradientTransform 换算圆心、椭圆半径与旋转角', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '默认径向',
          kind: 'VECTOR',
          x: 0,
          y: 0,
          w: 400,
          h: 240,
          visible: true,
          fill: {
            type: 'GRADIENT_RADIAL',
            gradientTransform: [[1, 0, 0], [0, 1, 0]],
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
            ]
          },
          children: []
        },
        {
          id: '1:8',
          name: '缩放后的径向',
          kind: 'VECTOR',
          x: 0,
          y: 260,
          w: 400,
          h: 240,
          visible: true,
          fill: {
            type: 'GRADIENT_RADIAL',
            gradientTransform: [[0.5, 0, 0.25], [0, 0.5, 0.25]],
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
            ]
          },
          children: []
        }
      ]
    })
  });

  // 恒等变换：圆心在盒中心，半径分别是宽高的一半。
  assert.match(
    tagOf(html, '1:7'),
    /background-image:radial-gradient\(ellipse 200px 120px at 200px 120px, var\(--color-\d{2}\) 0%, var\(--color-\d{2}\) 100%\)/
  );
  // transform 先把渐变放大 2 倍再平移，反转后半径变成 400／240。
  assert.match(
    tagOf(html, '1:8'),
    /background-image:radial-gradient\(ellipse 400px 240px at 200px 120px, var\(--color-\d{2}\) 0%, var\(--color-\d{2}\) 100%\)/
  );
});

test('旋转的径向渐变用独立填充层还原，不丢旋转角', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '旋转径向',
          kind: 'VECTOR',
          x: 0,
          y: 0,
          w: 400,
          h: 240,
          visible: true,
          fill: {
            type: 'GRADIENT_RADIAL',
            gradientTransform: [[0, -1, 1], [1, 0, 0]],
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
            ]
          },
          children: []
        }
      ]
    })
  });

  // 旋转 90°：半径 120／200 互换位置，填充层以盒中心为轴旋转 -90°。
  assert.match(html, /<div class="fill" aria-hidden="true" style="position:absolute;inset:0;overflow:hidden">/);
  assert.match(
    html,
    /<div class="fill-gradient" style="position:absolute;left:80px;top:-80px;width:240px;height:400px;transform:rotate\(-90deg\);background-image:radial-gradient\(closest-side at 50% 50%, var\(--color-\d{2}\) 0%, var\(--color-\d{2}\) 100%\)">/
  );
  // 旋转填充放在图层自己身上会丢掉角度，因此图层本身不写背景。
  assert.doesNotMatch(tagOf(html, '1:7'), /background-image/);
});

test('描边按内／外／居中换算位置，颜色走变量', () => {
  const stroke = (align, weight) => ({
    paint: { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 0.5 },
    weight,
    align,
    dashPattern: []
  });
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        { id: '1:7', name: '内描边', kind: 'VECTOR', x: 0, y: 0, w: 100, h: 40, visible: true, fill: null, stroke: stroke('INSIDE', 2), children: [] },
        { id: '1:8', name: '外描边', kind: 'VECTOR', x: 0, y: 50, w: 100, h: 40, visible: true, fill: null, stroke: stroke('OUTSIDE', 3), children: [] },
        { id: '1:9', name: '居中描边', kind: 'VECTOR', x: 0, y: 100, w: 100, h: 40, visible: true, fill: null, stroke: stroke('CENTER', 4), children: [] }
      ]
    })
  });

  const colorDeclaration = html.match(/--color-\d{2}:\s*rgba\(0, 0, 0, 0\.5\)/);
  assert.ok(colorDeclaration, '描边颜色也要登记成变量');
  const colorName = colorDeclaration[0].slice(0, colorDeclaration[0].indexOf(':')).trim();

  // 内描边画在盒内；外描边画在盒外；居中描边两侧各一半。
  assert.match(tagOf(html, '1:7'), new RegExp(`box-shadow:inset 0 0 0 2px var\\(${colorName}\\)`));
  assert.match(tagOf(html, '1:8'), new RegExp(`box-shadow:0 0 0 3px var\\(${colorName}\\)`));
  assert.match(
    tagOf(html, '1:9'),
    new RegExp(`box-shadow:0 0 0 2px var\\(${colorName}\\), inset 0 0 0 2px var\\(${colorName}\\)`)
  );
});

test('虚线描边按线宽与间隔生成 SVG，圆角也带进路径', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '虚线框',
          kind: 'FRAME',
          x: 20,
          y: 20,
          w: 200,
          h: 100,
          visible: true,
          fill: null,
          cornerRadius: 8,
          stroke: {
            paint: { type: 'SOLID', color: { r: 0, g: 0, b: 0 } },
            weight: 1,
            align: 'INSIDE',
            dashPattern: [4, 2]
          },
          children: []
        }
      ]
    })
  });

  const svg = html.match(/<svg class="stroke"[\s\S]*?<\/svg>/);
  assert.ok(svg, '虚线描边要画成 SVG');
  assert.match(svg[0], /<path d="[^"]*A 7\.5 7\.5 0 0 1/, '圆角的内描边路径要按半径减半个线宽');
  assert.match(svg[0], /fill="none"/);
  assert.match(svg[0], /stroke-width="1"/);
  assert.match(svg[0], /stroke-dasharray="4 2"/);
  assert.match(svg[0], /style="stroke:var\(--color-\d{2}\)"/);
  // 虚线不能退化成一个整圈实线。
  assert.doesNotMatch(tagOf(html, '1:7'), /box-shadow/);
});

test('投影与内阴影换算成 box-shadow，模糊换算成 filter', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '投影卡片',
          kind: 'FRAME',
          x: 20,
          y: 20,
          w: 200,
          h: 100,
          visible: true,
          fill: { type: 'SOLID', color: { r: 1, g: 1, b: 1 } },
          effects: [
            {
              type: 'DROP_SHADOW',
              color: { r: 0, g: 0, b: 0, a: 0.25 },
              offsetX: 0,
              offsetY: 4,
              radius: 8,
              spread: 2
            },
            {
              type: 'INNER_SHADOW',
              color: { r: 0, g: 0, b: 0, a: 0.5 },
              offsetX: -2,
              offsetY: 1,
              radius: 3,
              spread: 0
            }
          ],
          children: []
        },
        {
          id: '1:8',
          name: '模糊层',
          kind: 'VECTOR',
          x: 20,
          y: 150,
          w: 100,
          h: 40,
          visible: true,
          fill: null,
          effects: [
            { type: 'LAYER_BLUR', radius: 6 },
            { type: 'BACKGROUND_BLUR', radius: 12 }
          ],
          children: []
        }
      ]
    })
  });

  const card = tagOf(html, '1:7');
  // Figma 的投影半径与 CSS box-shadow 的 blur 半径是同一量级，直接对应。
  assert.match(card, /box-shadow:0px 4px 8px 2px var\(--color-\d{2}\), inset -2px 1px 3px 0px var\(--color-\d{2}\)/);
  assert.match(html, /--color-\d{2}:\s*rgba\(0, 0, 0, 0\.25\)/);
  assert.match(html, /--color-\d{2}:\s*rgba\(0, 0, 0, 0\.5\)/);

  const blurred = tagOf(html, '1:8');
  assert.match(blurred, /filter:blur\(6px\)/);
  assert.match(blurred, /backdrop-filter:blur\(12px\)/);
});

test('描边与投影同时存在时合并成一个 box-shadow，描边在上', () => {
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        {
          id: '1:7',
          name: '带描边的投影',
          kind: 'VECTOR',
          x: 20,
          y: 20,
          w: 100,
          h: 40,
          visible: true,
          fill: null,
          stroke: {
            paint: { type: 'SOLID', color: { r: 0, g: 0, b: 0 } },
            weight: 2,
            align: 'INSIDE',
            dashPattern: []
          },
          effects: [
            {
              type: 'DROP_SHADOW',
              color: { r: 0, g: 0, b: 0, a: 0.2 },
              offsetX: 0,
              offsetY: 2,
              radius: 4,
              spread: 0
            }
          ],
          children: []
        }
      ]
    })
  });

  const tag = tagOf(html, '1:7');
  assert.equal((tag.match(/box-shadow:/g) || []).length, 1, 'box-shadow 只能写一次');
  assert.match(tag, /box-shadow:inset 0 0 0 2px var\(--color-\d{2}\), 0px 2px 4px 0px var\(--color-\d{2}\)/);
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

  // 纯色填充通过 CSS 颜色变量引用，颜色值集中声明在样式表顶部。
  const panel = tagOf(html, '1:4');
  const declaration = html.match(/--color-\d{2}:\s*rgba\(255, 102, 51, 0\.5\)/);
  assert.ok(declaration, '半透明填充要在样式表里声明为颜色变量');
  const colorName = declaration[0].slice(0, declaration[0].indexOf(':')).trim();
  assert.match(panel, new RegExp(`background-color:var\\(${colorName}\\)`));
  assert.doesNotMatch(panel, /background-color:rgba?\(/, '元素只引用变量，不直接写颜色值');
  assert.match(tagOf(html, '1:3'), /^<div [^>]*>/);
  assert.doesNotMatch(tagOf(html, '1:3'), /background-color/, '没有纯色填充的图层不写背景色');

  // 图层名是用户内容：拼进属性前必须转义，不能原样落进 HTML。
  assert.match(html, /data-layer="主界面 &lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(html, /data-layer="按钮 &lt;img src=x onerror=&quot;alert\(2\)&quot;&gt; &amp; &#39;引号&#39;"/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test('同一个颜色只声明一次，元素统一引用同一个变量', () => {
  const duplicated = { type: 'SOLID', color: { r: 1, g: 0.4, b: 0.2 }, opacity: 0.5 };
  const { html } = sampleExport({
    root: root => ({
      ...root,
      children: [
        ...root.children,
        {
          id: '1:8',
          name: '重复色块',
          kind: 'VECTOR',
          x: 600,
          y: 80,
          w: 80,
          h: 80,
          visible: true,
          fill: duplicated,
          children: []
        }
      ]
    })
  });

  const declarations = [...html.matchAll(/--color-\d{2}:\s*rgba?\([^)]*\)/g)].map(match => match[0]);
  const shared = declarations.filter(text => text.includes('rgba(255, 102, 51, 0.5)'));
  assert.equal(shared.length, 1, '同一个颜色只能声明一次');
  const colorName = shared[0].slice(0, shared[0].indexOf(':')).trim();
  assert.match(tagOf(html, '1:4'), new RegExp(`background-color:var\\(${colorName}\\)`));
  assert.match(tagOf(html, '1:8'), new RegExp(`background-color:var\\(${colorName}\\)`));

  // 变量名不重复：声明的条数与去重后的变量名数量一致。
  const names = declarations.map(text => text.slice(0, text.indexOf(':')).trim());
  assert.equal(new Set(names).size, names.length);
  // 行内样式里不再出现直接写死的颜色值。
  for (const match of html.matchAll(/<div class="(?:layer|stage)"[^>]*style="([^"]*)"/g)) {
    assert.doesNotMatch(match[1], /rgba?\(/, '图层行内样式只能引用颜色变量');
  }
});

const PROMPT_TITLES = [
  '1. 这是什么',
  '2. 硬约束（不许做什么）',
  '3. 结构怎么读',
  '4. 加交互与动画的约定',
  '5. 怎么自查',
  '6. 变更记录',
  '7. 元数据指引',
  '8. 右侧工具区'
];

test('顶部固化提示词 v1 分八段，工具区说明与其同源，展示区不出现说明', () => {
  const { html } = sampleExport();
  const head = html.slice(0, html.indexOf('<style>'));

  assert.match(head, /固化提示词 v1/);
  for (const title of PROMPT_TITLES) {
    assert.ok(head.includes(`【${title}】`), `顶部注释缺少「${title}」`);
    // 提示词只写进顶部注释，页面上不显示。
    assert.equal(html.split(title).length - 1, 2, `「${title}」应在注释与工具区说明里各出现一次`);
  }

  // HTML 注释的正文里不能出现两个连续连字符，也不能以连字符开头或结尾，否则注释会被提前截断。
  const commentBody = head.slice(head.indexOf('<!--'));
  const bodies = [...commentBody.matchAll(/<!--([\s\S]*?)-->/g)].map(match => match[1]);
  assert.ok(bodies.length >= 3, '顶部注释至少要包含开始标记、提示词正文与结束标记');
  for (const body of bodies) {
    assert.doesNotMatch(body, /--/, '注释正文里不能有连续连字符：' + body.trim().slice(0, 20));
    assert.doesNotMatch(body, /^-|-$/, '注释正文不能以连字符开头或结尾');
  }
  // 七段说明整段写进同一个注释块，面板「复制提示词」复用的就是这段纯文本。
  const promptBlock = bodies.find(body => body.includes('【1. 这是什么】'));
  assert.ok(promptBlock, '顶部注释里要有固化提示词正文');
  for (const title of PROMPT_TITLES) {
    assert.ok(promptBlock.includes(`【${title}】`), `顶部注释缺少「${title}」`);
  }

  // 工具区：右侧常驻，只在展示区之外；里面两个固定区块，tools 留给后续交互。
  const body = html.slice(html.indexOf('<body>'));
  assert.match(body, /<aside class="rail" id="tool-rail"/);
  assert.match(body, /data-rail="meta"/);
  assert.match(body, /data-rail="tools"/);
  assert.match(body, /class="ratio-group"/);
  for (const label of ['16:9', '21:9', '4:3']) {
    assert.ok(body.includes(`data-ratio="${label}"`), `缺少比例档位 ${label}`);
  }
  // 说明按钮在工具区里，默认折叠；展示区（main.viewport）里不能有说明。
  const viewportHtml = body.slice(body.indexOf('<main'), body.indexOf('</main>'));
  assert.doesNotMatch(viewportHtml, /prompt/, '展示区里不应有说明');
  assert.doesNotMatch(viewportHtml, /tool-rail/, '展示区里不应有工具区');
  assert.match(body, /id="prompt-toggle"[^>]*aria-expanded="false"/);
  assert.match(body, /id="prompt-body" hidden/);
  // 画布与 stage 分层：比例只改 canvas 的两个变量。
  assert.match(viewportHtml, /<div class="canvas" id="canvas">/);
  assert.match(viewportHtml, /--canvas-width/);
  assert.match(body, /querySelectorAll\('\.screen'\)/);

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

test('不可见图层保留结构、默认不显示，并带 data-hidden="1"', () => {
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

  // 结构与标识都保留，方便后续做交互时直接打开，而不用回 Figma 重导。
  const hidden = tagOf(html, '1:6');
  assert.match(hidden, /data-layer="隐藏角标"/);
  assert.match(hidden, /data-hidden="1"/);
  assert.match(html, /\[data-hidden="1"\]\s*\{\s*display:\s*none/, '默认不显示的规则要写进样式表');
  assert.match(html, /去掉 data-hidden|移除 data-hidden/, '样式表说明如何重新显示隐藏层');

  // 隐藏层仍写进 HTML，因此计入图层数；报告单独列出名字。
  assert.equal(report.layers, 5, '隐藏层保留结构，也计入图层数');
  assert.deepEqual(report.hiddenLayers, ['隐藏角标']);
});

const GENERATE_META = {
  sourceName: '示例文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

test('带翻转的图层用完整 matrix 表达，不只依赖 rotation', () => {
  const { generateExport } = require('../dist/generator.cjs');
  const flipped = {
    id: '1:9',
    name: '翻转装饰',
    kind: 'IMAGE',
    x: 40,
    y: 20,
    w: 100,
    h: 60,
    visible: true,
    fill: null,
    imageHash: null,
    // 水平翻转：Figma 的 relativeTransform 是 [[-1, 0, tx], [0, 1, ty]]，rotation 仍是 0；
    // 只读 rotation 会让导出稿方向反掉。
    transform: [-1, 0, 0, 1, 140, 20],
    children: []
  };
  const { html } = generateExport({
    root: {
      id: '1:2',
      name: '翻转页',
      kind: 'FRAME',
      x: 0,
      y: 0,
      w: 320,
      h: 240,
      visible: true,
      fill: null,
      children: [flipped]
    },
    meta: GENERATE_META
  });

  const tag = tagOf(html, '1:9');
  assert.match(tag, /transform:matrix\(-1, 0, 0, 1, 140, 20\)/);
  assert.match(tag, /transform-origin:0 0/);
  // 位置由矩阵给出，left／top 归零，避免与矩阵里的位移叠加。
  assert.match(tag, /left:0px;top:0px/);
});

test('没有变换的普通图层仍按 left/top 定位，不产生 matrix', () => {
  const { generateExport } = require('../dist/generator.cjs');
  const { html } = generateExport({
    root: {
      id: '1:2',
      name: '普通页',
      kind: 'FRAME',
      x: 0,
      y: 0,
      w: 320,
      h: 240,
      visible: true,
      fill: null,
      children: [
        {
          id: '1:5',
          name: '块',
          kind: 'FRAME',
          x: 24,
          y: 16,
          w: 80,
          h: 40,
          visible: true,
          fill: { type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.25 } },
          children: []
        }
      ]
    },
    meta: GENERATE_META
  });
  const tag = tagOf(html, '1:5');
  assert.match(tag, /left:24px;top:16px/);
  assert.doesNotMatch(tag, /matrix\(/);
});
