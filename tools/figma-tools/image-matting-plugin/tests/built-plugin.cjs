const path = require('node:path');
const { pathToFileURL } = require('node:url');
const manifest = require('../manifest.json');

const pluginRoot = path.resolve(__dirname, '..');
const builtPath = field => path.resolve(pluginRoot, manifest[field]);
const openBuiltPreview = page => page.goto(pathToFileURL(builtPath('ui')).href);

const PANEL_SIZE = { width: 360, height: 624 };
// 收起后的抠图工具条尺寸（#78／#84）：48px 工具条 + 24px 常驻状态提示条；
// 与主线程 showUI／resize 的常量保持一致。
const QUICK_BAR_HEIGHT = 48;
const QUICK_STATUS_HEIGHT = 24;
const QUICK_SIZE = { width: 360, height: QUICK_BAR_HEIGHT + QUICK_STATUS_HEIGHT };
const panelFrameStyle = `width:${PANEL_SIZE.width}px;height:${PANEL_SIZE.height}px;border:0`;

module.exports = {
  manifest, pluginRoot, builtPath, openBuiltPreview, PANEL_SIZE, QUICK_SIZE,
  QUICK_BAR_HEIGHT, QUICK_STATUS_HEIGHT, panelFrameStyle
};
