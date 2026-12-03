import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "installer", "lib", "asar-cli.ps1");
const figmaAsar = "C:\\Program Files\\Figma+汉化+EX\\resources\\app.asar";
const available = fs.existsSync(figmaAsar) && fs.existsSync(cli);
const HOOK = 'require("figma-plugin-dock");';
const ANCHOR = 'require("fg01");';

function parseAsar(buffer) {
  const headerSize = buffer.readUInt32LE(4);
  const jsonLength = buffer.readUInt32LE(12);
  const jsonText = buffer.subarray(16, 16 + jsonLength).toString("utf8");
  return {
    header: JSON.parse(jsonText),
    jsonText,
    dataOffset: 8 + headerSize,
    fileSize: buffer.length,
  };
}

function readEntry(layout, buffer, entryPath) {
  const parts = entryPath.split("/").filter(Boolean);
  let node = layout.header;
  for (const part of parts) node = node.files[part];
  const offset = layout.dataOffset + Number(node.offset);
  return buffer.subarray(offset, offset + Number(node.size));
}

function runCli(action, asarPath) {
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", cli, "-Action", action, "-AsarPath", asarPath],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  assert.ok(start >= 0 && end > start, `PowerShell 输出异常：${output}`);
  return JSON.parse(output.slice(start, end + 1));
}

function makeCopyClean(copy) {
  const buffer = fs.readFileSync(copy);
  const layout = parseAsar(buffer);
  if (readEntry(layout, buffer, "main.js").toString("latin1").includes(HOOK)) {
    const result = runCli("Unpatch", copy);
    assert.equal(result.Ok, true, JSON.stringify(result));
  }
}

test("app.asar 字节补丁：等长、幂等、可完整卸载", { skip: !available ? "未找到 Figma 客户端或 asar 脚本" : false }, () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-asar-"));
  const copy = path.join(tempDir, "app.asar");
  try {
    fs.copyFileSync(figmaAsar, copy);
    makeCopyClean(copy);
    const before = fs.readFileSync(copy);
    const layoutBefore = parseAsar(before);
    const mainBefore = readEntry(layoutBefore, before, "main.js");
    const packageBefore = readEntry(layoutBefore, before, "package.json");
    const mainTextBefore = mainBefore.toString("latin1");
    assert.ok(mainTextBefore.includes(ANCHOR), "真实客户端 main.js 缺少 fg01 锚点");
    assert.equal(mainTextBefore.includes(HOOK), false, "测试副本不应已经打过补丁");

    const patch = runCli("Patch", copy);
    assert.equal(patch.Ok, true, JSON.stringify(patch));
    assert.equal(patch.Changed, true);

    const after = fs.readFileSync(copy);
    const layoutAfter = parseAsar(after);
    const mainAfter = readEntry(layoutAfter, after, "main.js");
    const packageAfter = readEntry(layoutAfter, after, "package.json");
    const mainTextAfter = mainAfter.toString("latin1");

    assert.equal(after.length, before.length, "app.asar 总大小必须保持不变");
    assert.equal(layoutAfter.jsonText, layoutBefore.jsonText, "asar 头部与偏移表必须保持不变");
    assert.equal(mainAfter.length, mainBefore.length, "main.js 大小必须保持不变");
    assert.equal(mainTextAfter.split(HOOK).length - 1, 1, "钩子必须恰好出现一次");
    assert.equal(mainTextAfter.indexOf(HOOK), mainTextAfter.indexOf(ANCHOR) + ANCHOR.length);
    assert.deepEqual(packageAfter, packageBefore, "main.js 之后的文件数据不得移位");
    assert.ok(mainTextAfter.trimEnd().endsWith("*/"), "尾部注释必须保持完整");

    const again = runCli("Patch", copy);
    assert.equal(again.Changed, false, "重复安装应为幂等");

    const unpatch = runCli("Unpatch", copy);
    assert.equal(unpatch.Ok, true, JSON.stringify(unpatch));
    assert.equal(unpatch.Changed, true);

    const restored = fs.readFileSync(copy);
    const layoutRestored = parseAsar(restored);
    const mainRestored = readEntry(layoutRestored, restored, "main.js");
    const packageRestored = readEntry(layoutRestored, restored, "package.json");
    const mainTextRestored = mainRestored.toString("latin1");

    assert.equal(restored.length, before.length);
    assert.equal(layoutRestored.jsonText, layoutBefore.jsonText);
    assert.equal(mainRestored.length, mainBefore.length);
    assert.equal(mainTextRestored.includes(HOOK), false, "卸载后钩子必须消失");
    assert.deepEqual(packageRestored, packageBefore);
    assert.ok(mainTextRestored.trimEnd().endsWith("*/"));

    const verify = runCli("Verify", copy);
    assert.equal(verify.Ok, true);
    assert.equal(verify.Summary.Patched, false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("app.asar 补丁拒绝缺少锚点的文件", { skip: !available ? "未找到 Figma 客户端或 asar 脚本" : false }, () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-asar-bad-"));
  const copy = path.join(tempDir, "app.asar");
  try {
    fs.copyFileSync(figmaAsar, copy);
    makeCopyClean(copy);
    const buffer = fs.readFileSync(copy);
    const layout = parseAsar(buffer);
    const entry = layout.header.files["main.js"];
    const offset = layout.dataOffset + Number(entry.offset);
    const size = Number(entry.size);
    const main = buffer.subarray(offset, offset + size).toString("latin1");
    const broken = Buffer.from(main.replace(ANCHOR, 'require("fg0x");'), "latin1");
    assert.equal(broken.length, main.length);
    fs.writeFileSync(copy, Buffer.concat([buffer.subarray(0, offset), broken, buffer.subarray(offset + size)]));

    assert.throws(
      () => runCli("Patch", copy),
      (error) => {
        const output = `${error.stdout || ""}${error.stderr || ""}${error.message || ""}`;
        assert.match(output, /锚点|Ok|false/i);
        return true;
      }
    );
    assert.equal(fs.readFileSync(copy).length, buffer.length);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

