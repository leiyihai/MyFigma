import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { mainJsText, parseAsar } from "./helpers/asar.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installer = path.join(root, "installer", "install.ps1");
const uninstaller = path.join(root, "installer", "uninstall.ps1");
const asarCli = path.join(root, "installer", "lib", "asar-cli.ps1");
const figmaAsar = "C:\\Program Files\\Figma+汉化+EX\\resources\\app.asar";
const available = fs.existsSync(figmaAsar) && fs.existsSync(installer);

function runPowerShell(script, args, localAppData) {
  return spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
    {
      encoding: "utf8",
      env: { ...process.env, LOCALAPPDATA: localAppData },
    }
  );
}

function makeCopyClean(asarPath, localAppData) {
  const buffer = fs.readFileSync(asarPath);
  if (!mainJsText(parseAsar(buffer), buffer).includes('require("figma-plugin-dock");')) return;
  const result = runPowerShell(asarCli, ["-Action", "Unpatch", "-AsarPath", asarPath], localAppData);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

test("安装器与卸载器端到端：假客户端目录、幂等、保留清单", { skip: !available ? "未找到 Figma 客户端" : false }, () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-install-"));
  const figmaRoot = path.join(tempRoot, "figma");
  const resources = path.join(figmaRoot, "resources");
  const localAppData = path.join(tempRoot, "local");
  const runtimeDir = path.join(localAppData, "figma-plugin-dock");
  const asar = path.join(resources, "app.asar");
  try {
    fs.mkdirSync(path.join(resources, "node_modules"), { recursive: true });
    fs.mkdirSync(localAppData, { recursive: true });
    fs.copyFileSync(figmaAsar, asar);
    makeCopyClean(asar, localAppData);
    const originalSize = fs.statSync(asar).size;

    const first = runPowerShell(installer, ["-FigmaRoot", figmaRoot, "-Force"], localAppData);
    assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);

    for (const name of ["boot.js", "renderer.js", "store.js", "constants.js", "local-icons.js", "version.json", "install.json"]) {
      assert.ok(fs.existsSync(path.join(runtimeDir, name)), `缺少运行时文件 ${name}`);
    }
    assert.ok(fs.existsSync(path.join(resources, "node_modules", "figma-plugin-dock", "index.js")));
    assert.equal(fs.existsSync(path.join(runtimeDir, "store.json")), false);

    let layout = parseAsar(fs.readFileSync(asar));
    assert.ok(mainJsText(layout, fs.readFileSync(asar)).includes('require("figma-plugin-dock");'));
    let info = JSON.parse(fs.readFileSync(path.join(runtimeDir, "install.json"), "utf8"));
    assert.equal(info.hookInstalled, true);
    assert.equal(info.version, JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);
    assert.equal(info.figmaRoot.toLowerCase(), figmaRoot.toLowerCase());
    assert.equal(fs.statSync(asar).size, originalSize);

    const store = { version: 1, pinned: [{ id: "keep", name: "保留插件" }], catalog: { updatedAt: 0, plugins: [] } };
    fs.writeFileSync(path.join(runtimeDir, "store.json"), JSON.stringify(store), "utf8");

    const second = runPowerShell(installer, ["-FigmaRoot", figmaRoot, "-Force"], localAppData);
    assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
    const patchedText = mainJsText(parseAsar(fs.readFileSync(asar)), fs.readFileSync(asar));
    assert.equal(patchedText.split('require("figma-plugin-dock");').length - 1, 1, "重复安装不得重复写钩子");
    const backups = fs.readdirSync(path.join(runtimeDir, "backups")).filter((name) => name.endsWith(".bak"));
    assert.equal(backups.length, 1, "只在首次打补丁时备份");
    assert.equal(fs.readFileSync(path.join(runtimeDir, "store.json"), "utf8"), JSON.stringify(store));

    const removed = runPowerShell(uninstaller, ["-FigmaRoot", figmaRoot, "-Force"], localAppData);
    assert.equal(removed.status, 0, `${removed.stdout}\n${removed.stderr}`);
    const restoredLayout = parseAsar(fs.readFileSync(asar));
    const restoredText = mainJsText(restoredLayout, fs.readFileSync(asar));
    assert.equal(restoredText.includes('require("figma-plugin-dock");'), false);
    assert.equal(fs.statSync(asar).size, originalSize);
    assert.equal(fs.existsSync(path.join(resources, "node_modules", "figma-plugin-dock")), false);
    for (const name of ["boot.js", "renderer.js", "store.js", "constants.js", "local-icons.js", "version.json"]) {
      assert.equal(fs.existsSync(path.join(runtimeDir, name)), false, `卸载后不应保留 ${name}`);
    }
    assert.ok(fs.existsSync(path.join(runtimeDir, "store.json")), "卸载必须保留已固定清单");
    assert.equal(fs.readFileSync(path.join(runtimeDir, "store.json"), "utf8"), JSON.stringify(store));
    info = JSON.parse(fs.readFileSync(path.join(runtimeDir, "install.json"), "utf8"));
    assert.equal(info.hookInstalled, false);

    const again = runPowerShell(uninstaller, ["-FigmaRoot", figmaRoot, "-Force"], localAppData);
    assert.equal(again.status, 0, `重复卸载应成功：${again.stdout}\n${again.stderr}`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

