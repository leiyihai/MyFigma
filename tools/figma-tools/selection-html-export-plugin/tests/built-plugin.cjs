const path = require('node:path');
const { pathToFileURL } = require('node:url');
const manifest = require('../manifest.json');

const pluginRoot = path.resolve(__dirname, '..');
const builtPath = field => path.resolve(pluginRoot, manifest[field]);
const openBuiltPreview = page => page.goto(pathToFileURL(builtPath('ui')).href);

const PANEL_SIZE = { width: 360, height: 620 };
const panelFrameStyle = `width:${PANEL_SIZE.width}px;height:${PANEL_SIZE.height}px;border:0`;

module.exports = { manifest, pluginRoot, builtPath, openBuiltPreview, PANEL_SIZE, panelFrameStyle };
