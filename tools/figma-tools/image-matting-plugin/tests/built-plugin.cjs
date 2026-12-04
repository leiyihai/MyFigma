const path = require('node:path');
const { pathToFileURL } = require('node:url');
const manifest = require('../manifest.json');

const pluginRoot = path.resolve(__dirname, '..');
const builtPath = field => path.resolve(pluginRoot, manifest[field]);
const openBuiltPreview = page => page.goto(pathToFileURL(builtPath('ui')).href);

module.exports = { manifest, pluginRoot, builtPath, openBuiltPreview };
