import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import localIcons from "../src/main/local-icons.js";
import { bluePng, localRegistration, pngUrl, redPng, writeSettings } from "./helpers/local-icons.mjs";

const { readLocalIcons } = localIcons;
const urlFor = (snapshot, key, value) => snapshot.urls[snapshot[key][value]];

const settingsFile = (dir) => path.join(dir, "settings.json");

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-local-icons-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("本地图标只匹配已登记 manifest 的稳定 ID 或唯一名称", (t) => {
  const dir = profile(t);
  writeSettings(dir, [
    localRegistration(dir, "one", "100001", "Single Name", redPng),
    localRegistration(dir, "two", "100002", "Shared Name", bluePng),
    localRegistration(dir, "three", "100003", "shared name"),
    localRegistration(dir, "four", "", "Name Only", bluePng),
    localRegistration(dir, "five", "100005", "Duplicate ID", redPng),
    localRegistration(dir, "six", "100005", "Another Name", bluePng),
    { manifestPath: "one/manifest.json", lastKnownPluginId: "100008", lastKnownName: "Relative Path" },
    { manifestPath: path.join(dir, "missing", "manifest.json"), lastKnownPluginId: "100001", lastKnownName: "Single Name" },
    localRegistration(dir, "nested", "100006", "No Recursing"),
  ]);
  fs.mkdirSync(path.join(dir, "nested", "assets"));
  fs.writeFileSync(path.join(dir, "nested", "assets", "icon.png"), bluePng);
  localRegistration(dir, "unregistered", "100007", "Unregistered", redPng);

  const icons = readLocalIcons(settingsFile(dir));
  assert.equal(urlFor(icons, "byId", "100001"), pngUrl(redPng));
  assert.equal(urlFor(icons, "byName", "single name"), pngUrl(redPng));
  assert.equal(urlFor(icons, "byId", "100002"), pngUrl(bluePng));
  assert.equal(urlFor(icons, "byName", "name only"), pngUrl(bluePng));
  assert.equal(urlFor(icons, "byName", "shared name"), undefined);
  assert.equal(urlFor(icons, "byId", "100005"), undefined);
  assert.equal(urlFor(icons, "byId", "100006"), undefined);
  assert.equal(urlFor(icons, "byId", "100007"), undefined);
  assert.equal(urlFor(icons, "byId", "100008"), undefined);
  assert.doesNotMatch(JSON.stringify(icons), /manifest\.json|icon\.png/);
});

test("损坏、过大、不可解码或非普通文件不会成为本地图标", (t) => {
  const dir = profile(t);
  const truncated = redPng.subarray(0, redPng.length - 15);
  const oversizedDimensions = Buffer.from(redPng);
  oversizedDimensions.writeUInt32BE(4096, 16);
  const records = [
    localRegistration(dir, "jpeg", "a", "JPEG", Buffer.from("not a PNG")),
    localRegistration(dir, "truncated", "b", "Truncated", truncated),
    localRegistration(dir, "dimensions", "c", "Dimensions", oversizedDimensions),
    localRegistration(dir, "directory", "d", "Directory"),
    localRegistration(dir, "oversized", "e", "Oversized", Buffer.alloc(256 * 1024 + 1)),
    localRegistration(dir, "reject", "f", "Decoder rejected", bluePng),
    localRegistration(dir, "valid", "g", "Valid", redPng),
  ];
  fs.mkdirSync(path.join(dir, "directory", "icon.png"));
  writeSettings(dir, records);
  const icons = readLocalIcons(settingsFile(dir), (bytes) => ({ isEmpty: () => bytes.equals(bluePng) }));
  assert.deepEqual(Object.keys(icons.byId), ["g"]);
  assert.equal(urlFor(icons, "byId", "g"), pngUrl(redPng));
  fs.writeFileSync(path.join(dir, "settings.json"), "not JSON");
  assert.deepEqual(readLocalIcons(settingsFile(dir)).urls, []);
});

test("按候选顺序取第一个带登记记录的 settings.json", (t) => {
  const dir = profile(t);
  writeSettings(dir, [localRegistration(dir, "plugin", "200001", "Local", redPng)]);
  const missing = path.join(dir, "nope", "settings.json");
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-empty-"));
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  writeSettings(emptyDir, []);

  assert.equal(urlFor(readLocalIcons([missing, path.join(emptyDir, "settings.json"), settingsFile(dir)]), "byId", "200001"), pngUrl(redPng));
  assert.deepEqual(readLocalIcons([missing, path.join(emptyDir, "settings.json")]).urls, []);
  assert.deepEqual(readLocalIcons([], undefined).urls, []);
});

test("图标快照不会保留被替换或删除的图片", (t) => {
  const dir = profile(t);
  writeSettings(dir, [localRegistration(dir, "plugin", "100001", "Local", redPng)]);
  const iconFile = path.join(dir, "plugin", "icon.png");
  assert.equal(urlFor(readLocalIcons(settingsFile(dir)), "byId", "100001"), pngUrl(redPng));
  fs.writeFileSync(iconFile, bluePng);
  assert.equal(urlFor(readLocalIcons(settingsFile(dir)), "byId", "100001"), pngUrl(bluePng));
  fs.unlinkSync(iconFile);
  assert.equal(urlFor(readLocalIcons(settingsFile(dir)), "byId", "100001"), undefined);
});
