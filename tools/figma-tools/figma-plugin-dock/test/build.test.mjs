import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const payload = path.join(root, "installer", "payload");

function read(file) {
  return fs.readFileSync(file, "utf8");
}

test("构建产物完整且可被 Node 解析", () => {
  execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], { cwd: root, stdio: "pipe" });
  for (const file of [
    "hook/index.js",
    "hook/package.json",
    "runtime/boot.js",
    "runtime/constants.js",
    "runtime/local-icons.js",
    "runtime/renderer.js",
    "runtime/store.js",
    "runtime/version.json",
  ]) {
    assert.ok(fs.existsSync(path.join(payload, file)), `缺少 ${file}`);
  }
  for (const file of ["hook/index.js", "runtime/boot.js", "runtime/renderer.js", "runtime/store.js"]) {
    execFileSync(process.execPath, ["--check", path.join(payload, file)], { stdio: "pipe" });
  }
});

test("渲染层包内联样式和入口且不含 HTML 脚本闭合", () => {
  const bundle = read(path.join(payload, "runtime", "renderer.js"));
  assert.match(bundle, /window\.FPD\.CSS = "/);
  assert.match(bundle, /figma-plugin-dock-root/);
  assert.match(bundle, /createApp/);
  assert.doesNotMatch(bundle, /<\/script/i);
});

test("版本号与 package.json 保持一致", () => {
  const packageJson = JSON.parse(read(path.join(root, "package.json")));
  const version = JSON.parse(read(path.join(payload, "runtime", "version.json"))).version;
  const hook = JSON.parse(read(path.join(payload, "hook", "package.json")));
  assert.equal(version, packageJson.version);
  assert.equal(hook.version, packageJson.version);
});

test("Windows PowerShell 脚本带 UTF-8 BOM，批处理不带 BOM", () => {
  for (const relative of [
    "installer/install.ps1",
    "installer/uninstall.ps1",
    "installer/lib/asar-core.ps1",
    "installer/lib/asar-cli.ps1",
  ]) {
    const buffer = fs.readFileSync(path.join(root, relative));
    assert.deepEqual([...buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${relative} 必须以 UTF-8 BOM 保存，Windows PowerShell 5.1 才能正确读取中文`);
  }
  for (const relative of ["installer/安装.bat", "installer/卸载.bat"]) {
    const buffer = fs.readFileSync(path.join(root, relative));
    assert.notDeepEqual([...buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${relative} 不能带 BOM，否则 cmd 首行解析失败`);
    const text = buffer.toString("utf8");
    assert.ok(text.startsWith("@echo off\r\n"), `${relative} 必须使用 CRLF 行尾，否则 cmd 会拆错命令`);
    assert.equal(text.replace(/\r\n/g, "").includes("\n"), false, `${relative} 不得混用 LF 行尾`);
  }
});

test("构建脚本可双击运行且调用本地 build.mjs", () => {
  const buffer = fs.readFileSync(path.join(root, "构建.bat"));
  assert.notDeepEqual([...buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf], "构建.bat 不能带 BOM");
  const text = buffer.toString("utf8");
  assert.match(text, /node "scripts\\build\.mjs"/);
  assert.match(text, /chcp 65001/);
  assert.ok(text.startsWith("@echo off\r\n"));
  assert.equal(text.replace(/\r\n/g, "").includes("\n"), false);
});

test("钩子包入口只引用 LOCALAPPDATA 运行时", () => {
  const source = read(path.join(payload, "hook", "index.js"));
  assert.match(source, /LOCALAPPDATA/);
  assert.match(source, /figma-plugin-dock/);
  assert.match(source, /boot\.js/);
  assert.doesNotMatch(source, /fg01|FigmaEX/);
});
