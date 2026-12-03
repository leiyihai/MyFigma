"use strict";

/**
 * Tiny CommonJS shim installed into resources/node_modules/figma-plugin-dock.
 * It is deliberately unaware of EX and only locates the runtime kept in
 * %LOCALAPPDATA%\figma-plugin-dock, so re-running the installer upgrades the
 * dock without touching app.asar again.
 */
const fs = require("fs");
const path = require("path");

const runtimeRoot = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "figma-plugin-dock")
  : "";
const entry = runtimeRoot ? path.join(runtimeRoot, "boot.js") : "";

if (!entry || !fs.existsSync(entry)) {
  console.error("[figma-plugin-dock] 未找到运行时代码，请重新运行安装器", { runtimeRoot });
} else {
  require(entry);
}
