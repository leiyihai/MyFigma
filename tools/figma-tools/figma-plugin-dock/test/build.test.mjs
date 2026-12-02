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

test("钩子包入口只引用 LOCALAPPDATA 运行时", () => {
  const source = read(path.join(payload, "hook", "index.js"));
  assert.match(source, /LOCALAPPDATA/);
  assert.match(source, /figma-plugin-dock/);
  assert.match(source, /boot\.js/);
  assert.doesNotMatch(source, /fg01|FigmaEX/);
});
