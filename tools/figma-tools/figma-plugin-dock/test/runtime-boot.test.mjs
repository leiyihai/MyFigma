import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { bluePng, localRegistration, pngUrl, redPng, writeSettings } from "./helpers/local-icons.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const payloadRuntime = path.join(root, "installer", "payload", "runtime");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("主进程运行时：清单同步、启动时装载图标及显式刷新", async () => {
  const tempRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-runtime-"));
  try {
    for (const name of ["boot.js", "constants.js", "local-icons.js", "renderer.js", "store.js", "version.json"]) {
      fs.copyFileSync(path.join(payloadRuntime, name), path.join(tempRuntime, name));
    }
    const appData = path.join(tempRuntime, "roaming");
    // Figma points Electron's userData at a profile subfolder, not the folder holding settings.json.
    const profile = path.join(appData, "Figma", "DesktopProfile", "v43");
    fs.mkdirSync(profile, { recursive: true });
    writeSettings(path.join(appData, "Figma"), [localRegistration(path.join(appData, "Figma"), "local-plugin", "123456789", "本地插件", redPng)]);
    const iconFile = path.join(appData, "Figma", "local-plugin", "icon.png");

    const Module = require("node:module");
    const originalLoad = Module._load;
    const app = new EventEmitter();
    app.getPath = (name) => (name === "userData" ? profile : name === "appData" ? appData : undefined);
    const webContents = new EventEmitter();
    const secondWebContents = new EventEmitter();
    let takeValue = null;
    const injections = [];
    const secondInjections = [];
    const applied = [];
    const refreshed = [];
    let secondUrl = "https://www.figma.com/file/another-file/Example";

    webContents.id = 99;
    webContents.isDestroyed = () => false;
    webContents.getURL = () => "https://www.figma.com/design/harness-file/Example";
    webContents.executeJavaScript = async (code) => {
      if (code.startsWith("window.__FPD_BRIDGE")) {
        const payload = takeValue;
        takeValue = null;
        return payload;
      }
      if (code.startsWith("window.__FPD_APPLY_LOCAL_ICONS__")) {
        refreshed.push({ id: webContents.id, code });
        return true;
      }
      if (code.startsWith("window.__FPD_APPLY_STORE__")) {
        applied.push(code);
        return true;
      }
      injections.push(code);
      return true;
    };

    secondWebContents.id = 100;
    secondWebContents.isDestroyed = () => false;
    secondWebContents.getURL = () => secondUrl;
    secondWebContents.executeJavaScript = async (code) => {
      if (code.startsWith("window.__FPD_BRIDGE")) return null;
      if (code.startsWith("window.__FPD_APPLY_LOCAL_ICONS__")) {
        refreshed.push({ id: secondWebContents.id, code });
        return true;
      }
      if (code.startsWith("window.__FPD_APPLY_STORE__")) {
        applied.push(code);
        return true;
      }
      secondInjections.push(code);
      return true;
    };

    Module._load = function (request, parent, isMain) {
      if (request === "electron") return { app, nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) } };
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
      const bootData = JSON.parse(injections[0].split(";\n", 1)[0].slice("window.__FPD_BOOT__ = ".length));
      assert.deepEqual(bootData.localIcons.byId, { 123456789: 0 });
      assert.equal(bootData.localIcons.urls[0], pngUrl(redPng));
      assert.doesNotMatch(JSON.stringify(bootData.localIcons), /manifest\.json|icon\.png/);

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

      fs.writeFileSync(iconFile, bluePng);
      takeValue = JSON.stringify({ refreshLocalIcons: true, storeJson: null });
      for (let index = 0; index < 40 && refreshed.length < 2; index += 1) await wait(25);
      assert.deepEqual(refreshed.map(({ id }) => id), [99, 100]);
      assert.ok(refreshed.every(({ code }) => code.includes(pngUrl(bluePng)) && !code.includes(pngUrl(redPng))));

      fs.unlinkSync(iconFile);
      secondUrl = "https://example.com/not-figma";
      takeValue = JSON.stringify({
        refreshLocalIcons: true,
        storeJson: JSON.stringify({ pinned: [{ id: "123456789", name: "本地插件", development: true }] }),
      });
      const storeFile = path.join(tempRuntime, "store.json");
      for (let index = 0; index < 40; index += 1) {
        if (refreshed.length >= 3 && fs.readFileSync(storeFile, "utf8").includes("本地插件")) break;
        await wait(25);
      }
      assert.deepEqual(refreshed.map(({ id }) => id), [99, 100, 99]);
      assert.match(refreshed[2].code, /"urls":\[\]/);
      const updated = fs.readFileSync(storeFile, "utf8");
      assert.equal(JSON.parse(updated).pinned[0].development, true);
      assert.doesNotMatch(updated, /data:image|manifest\.json|localIcons/);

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

