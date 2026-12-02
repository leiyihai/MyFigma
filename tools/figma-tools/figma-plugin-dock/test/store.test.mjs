import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Store, emptyStore, normalizeStore, MAX_CATALOG, MAX_PINNED } = require("../src/main/store.js");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fpd-store-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("缺失文件时返回空清单", () => {
  withTempDir((dir) => {
    const store = new Store(path.join(dir, "store.json"));
    const loaded = store.load();
    assert.deepEqual(loaded, emptyStore());
  });
});

test("保存后可原样读回并补全字段", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "nested", "store.json");
    const store = new Store(file);
    const saved = store.save({
      pinned: [
        { id: "123", name: "插件甲", iconUrl: "https://example.com/a.png", addedAt: 10, lastSeenAt: 20 },
        { id: "123", name: "重复条目" },
      ],
      catalog: { updatedAt: 99, plugins: [{ id: "123", name: "插件甲", iconUrl: "https://example.com/a.png" }] },
      hidden: true,
      exclusive: false,
    });
    assert.equal(saved.pinned.length, 1);
    assert.equal(saved.pinned[0].name, "插件甲");
    assert.equal(saved.hidden, true);
    assert.equal(saved.exclusive, false);
    assert.ok(saved.updatedAt > 0);

    const loaded = new Store(file).load();
    assert.deepEqual(loaded.pinned, saved.pinned);
    assert.deepEqual(loaded.catalog, saved.catalog);
    assert.equal(loaded.hidden, true);
    assert.equal(loaded.exclusive, false);
  });
});

test("拒绝脚本 URL 与无效条目，并限制数量", () => {
  const pinned = Array.from({ length: MAX_PINNED + 5 }, (_, index) => ({
    id: String(index),
    name: `插件 ${index}`,
    iconUrl: index === 0 ? "javascript:alert(1)" : "data:image/png;base64,AAAA",
  }));
  pinned.push({ id: "", name: "" });
  const catalogPlugins = Array.from({ length: MAX_CATALOG + 5 }, (_, index) => ({
    id: `catalog-${index}`,
    name: `目录 ${index}`,
  }));
  const normalized = normalizeStore({
    pinned,
    catalog: { updatedAt: Number.MAX_SAFE_INTEGER + 100, plugins: catalogPlugins },
    hidden: "yes",
    exclusive: 0,
  });
  assert.equal(normalized.pinned.length, MAX_PINNED);
  assert.equal(normalized.pinned[0].iconUrl, "");
  assert.equal(normalized.pinned[1].iconUrl, "data:image/png;base64,AAAA");
  assert.equal(normalized.catalog.plugins.length, MAX_CATALOG);
  assert.equal(normalized.hidden, false);
  assert.equal(normalized.exclusive, true);
});

test("损坏的 JSON 会被隔离并返回空清单", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "store.json");
    fs.writeFileSync(file, "{not json", "utf8");
    const loaded = new Store(file).load();
    assert.deepEqual(loaded, emptyStore());
    assert.equal(fs.existsSync(file), false);
    const quarantined = fs.readdirSync(dir).filter((name) => name.includes("corrupt"));
    assert.equal(quarantined.length, 1);
  });
});

test("保存会覆盖旧文件而不残留临时文件", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "store.json");
    const store = new Store(file);
    store.save({ pinned: [{ id: "a", name: "A" }] });
    store.save({ pinned: [{ id: "b", name: "B" }] });
    const loaded = store.load();
    assert.deepEqual(
      loaded.pinned.map((entry) => entry.id),
      ["b"]
    );
    assert.deepEqual(
      fs.readdirSync(dir).filter((name) => name.endsWith(".tmp")),
      []
    );
  });
});
