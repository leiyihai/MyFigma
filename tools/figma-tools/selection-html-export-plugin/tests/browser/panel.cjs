// 浏览器面板用例的共享夹具：assets.spec 与 flat.spec 的 openPanel／postToUI 原本各一份。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { builtPath } = require('../built-plugin.cjs');

/** 空字体包：测试不应该依赖使用者本机 fonts/ 里放了什么。 */
const EMPTY_FONT_PACK = { faces: [], blobs: {} };

/** 把主线程消息记录到 window.pluginMessages，便于断言面板发出去的内容。 */
function recordPluginMessages(page) {
  return page.addInitScript(() => {
    window.pluginMessages = [];
    window.addEventListener('message', event => {
      const message = event.data && event.data.pluginMessage;
      if (message) window.pluginMessages.push(message);
    });
  });
}

/** 打开构建后的面板，并把主线程消息记录下来（window.pluginMessages）。 */
function openPanel(page) {
  return recordPluginMessages(page).then(() => page.goto(pathToFileURL(builtPath('ui')).href));
}

/**
 * 用指定字体包重写构建后的面板产物，返回临时文件路径。
 * 面板的字体包是构建期烧进产物的，用例必须自己指定，不能跟着本机 fonts/ 变。
 */
function panelPathWithFontPack(pack = EMPTY_FONT_PACK) {
  const source = fs.readFileSync(builtPath('ui'), 'utf8');
  const pattern = /<script type="application\/json" id="font-packs">[\s\S]*?<\/script>/;
  if (!pattern.test(source)) throw new Error('面板产物里找不到字体包，无法替换');
  const replaced = source.replace(
    pattern,
    `<script type="application/json" id="font-packs">${JSON.stringify(pack).replace(/</g, '\\u003c')}</script>`
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-panel-'));
  const file = path.join(dir, '面板.html');
  fs.writeFileSync(file, replaced);
  return file;
}

/** 打开带指定字体包的面板，同样记录主线程消息。 */
function openPanelWithFontPack(page, pack = EMPTY_FONT_PACK) {
  const file = panelPathWithFontPack(pack);
  return recordPluginMessages(page).then(() => page.goto(pathToFileURL(file).href));
}

/** 按主线程的消息形状给面板发一条消息。 */
function postToUI(page, message) {
  return page.evaluate(payload => window.postMessage({ pluginMessage: payload }, '*'), message);
}

/**
 * 把真实图片字节按主线程的素材消息发进面板（消息里只放 Uint8Array 与纯对象）。
 * 整块贴图的位图额外带 `flat: true` 与合成底色，面板要先铺不透明底再重编码。
 */
function postAsset(page, item) {
  return page.evaluate(payload => {
    const binary = atob(payload.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const message = {
      hash: payload.hash,
      name: payload.name,
      width: payload.width,
      height: payload.height,
      bytes
    };
    if (payload.flat) {
      message.flat = true;
      message.background = payload.background;
    }
    window.postMessage({ pluginMessage: { type: 'assets', items: [message] } }, '*');
  }, item);
}

/** 面板已发给主线程的消息，按类型过滤。 */
function sentMessages(page, type) {
  return page.evaluate(kind => window.pluginMessages.filter(message => message.type === kind), type);
}

module.exports = {
  EMPTY_FONT_PACK,
  openPanel,
  openPanelWithFontPack,
  panelPathWithFontPack,
  postToUI,
  postAsset,
  sentMessages
};
