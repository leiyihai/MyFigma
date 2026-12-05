"use strict";

/**
 * figma-plugin-dock main-process entry.
 *
 * The Figma main.js hook only loads the tiny package in resources/node_modules,
 * which in turn requires this file. Everything here runs before app "ready".
 */
const fs = require("fs");
const path = require("path");

const { Store } = require("./store.js");
const { readLocalIcons } = require("./local-icons.js");
const { isFigmaPageUrl, STORE_FILE_NAME } = require("./constants.js");

const RUNTIME_DIR = __dirname;
const BRIDGE_INTERVAL_MS = 400;
const BRIDGE_TAKE_CODE =
  "window.__FPD_BRIDGE && typeof window.__FPD_BRIDGE.take === 'function' ? window.__FPD_BRIDGE.take() : null";

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(RUNTIME_DIR, "version.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function readRenderer() {
  try {
    return fs.readFileSync(path.join(RUNTIME_DIR, "renderer.js"), "utf8");
  } catch (error) {
    console.error("[figma-plugin-dock] 无法读取 renderer.js", error);
    return "";
  }
}

function escapeForInlineJson(value) {
  return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function start() {
  if (global.__FIGMA_PLUGIN_DOCK_LOADED__) return;
  global.__FIGMA_PLUGIN_DOCK_LOADED__ = true;

  const { app, nativeImage } = require("electron");
  const store = new Store(path.join(RUNTIME_DIR, STORE_FILE_NAME));
  const version = readVersion();
  const renderer = readRenderer();
  const bridgeTimers = new Map();
  const trackedWebContents = new Map();

  if (!renderer) {
    console.error("[figma-plugin-dock] 运行时代码不完整，启动栏不会显示");
    return;
  }

  function settingsCandidates() {
    const candidates = [];
    const add = (filePath) => {
      try {
        const resolved = path.resolve(filePath);
        if (path.isAbsolute(resolved) && !candidates.includes(resolved)) candidates.push(resolved);
      } catch {
        // An unavailable Electron path simply drops this candidate.
      }
    };
    // Figma keeps settings.json in the per-user Figma folder, but points Electron's
    // userData at a profile subdirectory, so both layouts have to be checked.
    try {
      add(path.join(app.getPath("appData"), "Figma", "settings.json"));
    } catch {}
    try {
      const userData = app.getPath("userData");
      add(path.join(userData, "settings.json"));
      add(path.join(userData, "..", "..", "settings.json"));
    } catch {}
    return candidates;
  }

  function loadLocalIcons() {
    try {
      return readLocalIcons(settingsCandidates(), (bytes) => nativeImage.createFromBuffer(bytes));
    } catch {
      return null;
    }
  }

  function buildInjectionPayload() {
    const boot = {
      version,
      store: store.load(),
      localIcons: loadLocalIcons(),
      injectedAt: Date.now(),
    };
    return `window.__FPD_BOOT__ = ${escapeForInlineJson(boot)};\n${renderer}`;
  }

  function stopBridge(webContents) {
    const timer = bridgeTimers.get(webContents.id);
    if (timer) {
      clearInterval(timer);
      bridgeTimers.delete(webContents.id);
    }
    trackedWebContents.delete(webContents.id);
  }

  function broadcast(code, exceptId) {
    for (const [id, webContents] of trackedWebContents) {
      if (id === exceptId || webContents.isDestroyed() || !isFigmaPageUrl(webContents.getURL())) continue;
      webContents.executeJavaScript(code, false).catch(() => {});
    }
  }

  function broadcastStore(saved, exceptId) {
    broadcast(`window.__FPD_APPLY_STORE__ && window.__FPD_APPLY_STORE__(${escapeForInlineJson(saved)});`, exceptId);
  }

  function broadcastLocalIcons() {
    const localIcons = loadLocalIcons();
    broadcast(`window.__FPD_APPLY_LOCAL_ICONS__ && window.__FPD_APPLY_LOCAL_ICONS__(${escapeForInlineJson(localIcons)});`);
  }

  function watchBridge(webContents) {
    if (bridgeTimers.has(webContents.id)) return;
    trackedWebContents.set(webContents.id, webContents);
    const timer = setInterval(async () => {
      if (webContents.isDestroyed()) {
        stopBridge(webContents);
        return;
      }
      try {
        if (!isFigmaPageUrl(webContents.getURL())) return;
        const payload = await webContents.executeJavaScript(BRIDGE_TAKE_CODE, false);
        if (typeof payload !== "string" || !payload || !isFigmaPageUrl(webContents.getURL())) return;
        const parsed = JSON.parse(payload);
        const refreshIcons = parsed?.refreshLocalIcons === true;
        if (refreshIcons) broadcastLocalIcons();
        try {
          if (refreshIcons && typeof parsed.storeJson !== "string") return;
          const saved = store.save(refreshIcons ? JSON.parse(parsed.storeJson) : parsed);
          broadcastStore(saved, webContents.id);
        } catch (error) {
          console.error("[figma-plugin-dock] 写入清单失败", error);
        }
      } catch {
        // Navigation replaces the JS context; the next dom-ready re-injects.
      }
    }, BRIDGE_INTERVAL_MS);
    bridgeTimers.set(webContents.id, timer);
  }

  async function injectInto(webContents) {
    if (!webContents || webContents.isDestroyed()) return;
    try {
      await webContents.executeJavaScript(buildInjectionPayload(), true);
      watchBridge(webContents);
    } catch (error) {
      console.error("[figma-plugin-dock] 注入渲染层失败", error);
    }
  }

  app.on("web-contents-created", (_event, webContents) => {
    webContents.on("dom-ready", () => {
      if (!isFigmaPageUrl(webContents.getURL())) return;
      injectInto(webContents);
    });
    webContents.on("destroyed", () => stopBridge(webContents));
  });

  app.on("will-quit", () => {
    for (const timer of bridgeTimers.values()) clearInterval(timer);
    bridgeTimers.clear();
    trackedWebContents.clear();
  });

  console.log("[figma-plugin-dock] 已加载", { version, runtime: RUNTIME_DIR });
}

start();
