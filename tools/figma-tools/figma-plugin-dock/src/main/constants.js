"use strict";

const os = require("os");
const path = require("path");

const APP_DIR_NAME = "figma-plugin-dock";
const STORE_FILE_NAME = "store.json";
const HOOK_PACKAGE_NAME = "figma-plugin-dock";

function localAppDataRoot() {
  return process.env.LOCALAPPDATA || process.env.APPDATA || os.homedir();
}

function runtimeRoot() {
  return path.join(localAppDataRoot(), APP_DIR_NAME);
}

function isFigmaPageUrl(url) {
  return /^https:\/\/(www\.)?figma\.com(\/|$)/i.test(String(url || ""));
}

module.exports = {
  APP_DIR_NAME,
  STORE_FILE_NAME,
  HOOK_PACKAGE_NAME,
  localAppDataRoot,
  runtimeRoot,
  isFigmaPageUrl,
};
