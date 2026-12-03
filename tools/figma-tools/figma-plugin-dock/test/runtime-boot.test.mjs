import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const payloadRuntime = path.join(root, "installer", "payload", "runtime");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("主进程运行时：注入、桥接取回并写入 store.json", async () => {
  const tempRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-runtime-"));
  try {
    for (const name of ["boot.js", "constants.js", "renderer.js", "store.js", "version.json"]) {
      fs.copyFileSync(path.join(payloadRuntime, name), path.join(tempRuntime, name));
    }

    const Module = require("node:module");
    const originalLoad = Module._load;
    const app = new EventEmitter();
    const webContents = new EventEmitter();
    const secondWebContents = new EventEmitter();
    let takeValue = null;
    const injections = [];
    const secondInjections = [];
    const applied = [];

    webContents.id = 99;
    webContents.isDestroyed = () => false;
    webContents.getURL = () => "https://www.figma.com/design/harness-file/Example";
    webContents.executeJavaScript = async (code) => {
      if (code.startsWith("window.__FPD_BRIDGE")) return takeValue;
      if (code.startsWith("window.__FPD_APPLY_STORE__")) {
        applied.push(code);
        return true;
      }
      injections.push(code);
      return true;
    };

    secondWebContents.id = 100;
    secondWebContents.isDestroyed = () => false;
    secondWebContents.getURL = () => "https://www.figma.com/file/another-file/Example";
    secondWebContents.executeJavaScript = async (code) => {
      if (code.startsWith("window.__FPD_BRIDGE")) return null;
      if (code.startsWith("window.__FPD_APPLY_STORE__")) {
        applied.push(code);
        return true;
      }
      secondInjections.push(code);
      return true;
    };

    Module._load = function (request, parent, isMain) {
      if (request === "electron") return { app };
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      delete global.__FIGMA_PLUGIN_DOCK_LOADED__;
      const bootPath = path.join(tempRuntime, "boot.js");
      delete require.cache[bootPath];
      require(bootPath);
      assert.equal(global.__FIGMA_PLUGIN_DOCK_LOADED__, true);

      app.emit("web-contents-created", {}, webContents);
      webContents.emit("dom-ready");
      for (let index = 0; index < 20 && injections.length === 0; index += 1) await wait(25);
      assert.equal(injections.length, 1, "dom-ready 应注入一次渲染层代码");
      assert.match(injections[0], /window\.__FPD_BOOT__ = \{/);
      assert.match(injections[0], /figma-plugin-dock-root/);

      app.emit("web-contents-created", {}, secondWebContents);
      secondWebContents.emit("dom-ready");
      for (let index = 0; index < 20 && secondInjections.length === 0; index += 1) await wait(25);
      assert.equal(secondInjections.length, 1, "第二个 Figma 窗口也应注入");

      takeValue = JSON.stringify({
        version: 1,
        pinned: [{ id: "bridge-1", name: "桥接插件" }],
        catalog: { updatedAt: 1, plugins: [{ id: "bridge-1", name: "桥接插件" }] },
        hidden: false,
        exclusive: true,
      });
      for (let index = 0; index < 30; index += 1) {
        await wait(50);
        const storeFile = path.join(tempRuntime, "store.json");
        if (fs.existsSync(storeFile)) {
          const saved = JSON.parse(fs.readFileSync(storeFile, "utf8"));
          if (saved.pinned.some((entry) => entry.id === "bridge-1")) break;
        }
      }
      const saved = JSON.parse(fs.readFileSync(path.join(tempRuntime, "store.json"), "utf8"));
      assert.equal(saved.pinned.length, 1);
      assert.equal(saved.pinned[0].name, "桥接插件");

      for (let index = 0; index < 20 && applied.length === 0; index += 1) await wait(25);
      assert.ok(applied.length > 0, "保存后应把新清单广播给其他 Figma 窗口");
      assert.match(applied[0], /window\.__FPD_APPLY_STORE__/);
      assert.match(applied[0], /桥接插件/);

      app.emit("will-quit");
    } finally {
      app.emit("will-quit");
      Module._load = originalLoad;
      delete global.__FIGMA_PLUGIN_DOCK_LOADED__;
    }
  } finally {
    fs.rmSync(tempRuntime, { recursive: true, force: true });
  }
});

