// 浏览器面板用例的共享夹具：assets.spec 与 flat.spec 的 openPanel／postToUI 原本各一份。
const { pathToFileURL } = require('node:url');
const { builtPath } = require('../built-plugin.cjs');

/** 打开构建后的面板，并把主线程消息记录下来（window.pluginMessages）。 */
function openPanel(page) {
  return page
    .addInitScript(() => {
      window.pluginMessages = [];
      window.addEventListener('message', event => {
        const message = event.data && event.data.pluginMessage;
        if (message) window.pluginMessages.push(message);
      });
    })
    .then(() => page.goto(pathToFileURL(builtPath('ui')).href));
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

module.exports = { openPanel, postToUI, postAsset, sentMessages };
