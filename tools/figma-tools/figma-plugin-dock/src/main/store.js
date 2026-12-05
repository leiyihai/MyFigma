"use strict";

const fs = require("fs");
const path = require("path");

const STORE_VERSION = 1;
const MAX_PINNED = 100;
const MAX_CATALOG = 500;
const MAX_ID_LENGTH = 200;
const MAX_NAME_LENGTH = 200;
const MAX_ICON_URL_LENGTH = 4096;
const MAX_COMMAND_LENGTH = 120;

function emptyStore() {
  return {
    version: STORE_VERSION,
    pinned: [],
    catalog: { updatedAt: 0, plugins: [] },
    hidden: false,
    exclusive: true,
    updatedAt: 0,
  };
}

function text(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim().slice(0, maxLength);
}

function safeIconUrl(value) {
  const url = text(value, MAX_ICON_URL_LENGTH);
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) return url;
  return "";
}

function timestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function normalizePlugin(value) {
  if (!value || typeof value !== "object") return null;
  const name = text(value.name, MAX_NAME_LENGTH);
  const id = text(value.id, MAX_ID_LENGTH) || (name ? `name:${name}` : "");
  if (!id || !name) return null;
  return {
    id,
    name,
    iconUrl: safeIconUrl(value.iconUrl),
    ...(typeof value.development === "boolean" ? { development: value.development } : {}),
    ...(text(value.command, MAX_COMMAND_LENGTH) ? { command: text(value.command, MAX_COMMAND_LENGTH) } : {}),
  };
}

function normalizePinned(value) {
  if (!value || typeof value !== "object") return null;
  const plugin = normalizePlugin(value);
  if (!plugin) return null;
  return {
    ...plugin,
    addedAt: timestamp(value.addedAt) || Date.now(),
    lastSeenAt: timestamp(value.lastSeenAt) || 0,
  };
}

function normalizeCatalog(value) {
  const catalog = value && typeof value === "object" ? value : {};
  const plugins = [];
  const seen = new Set();
  if (Array.isArray(catalog.plugins)) {
    for (const raw of catalog.plugins.slice(0, MAX_CATALOG)) {
      const plugin = normalizePlugin(raw);
      if (!plugin || seen.has(plugin.id)) continue;
      seen.add(plugin.id);
      plugins.push(plugin);
    }
  }
  return {
    updatedAt: timestamp(catalog.updatedAt),
    plugins,
  };
}

/**
 * Coerce arbitrary input into the on-disk schema. Unknown keys are dropped so a
 * malformed renderer payload can never grow the file without bound.
 */
function normalizeStore(value) {
  const store = value && typeof value === "object" ? value : {};
  const pinned = [];
  const seen = new Set();
  if (Array.isArray(store.pinned)) {
    for (const raw of store.pinned.slice(0, MAX_PINNED)) {
      const entry = normalizePinned(raw);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      pinned.push(entry);
    }
  }
  return {
    version: STORE_VERSION,
    pinned,
    catalog: normalizeCatalog(store.catalog),
    hidden: store.hidden === true,
    exclusive: store.exclusive !== false,
    updatedAt: timestamp(store.updatedAt),
  };
}

class Store {
  constructor(filePath) {
    this.filePath = filePath;
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (error && error.code !== "ENOENT") {
        console.error("[figma-plugin-dock] 读取存储失败", error);
      }
      return emptyStore();
    }
    try {
      return normalizeStore(JSON.parse(raw));
    } catch (error) {
      // Keep the damaged file for inspection instead of silently discarding it.
      const quarantine = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.filePath, quarantine);
        console.error("[figma-plugin-dock] 存储 JSON 损坏，已隔离到", quarantine);
      } catch (renameError) {
        console.error("[figma-plugin-dock] 存储 JSON 损坏且无法隔离", renameError);
      }
      return emptyStore();
    }
  }

  save(value) {
    const normalized = normalizeStore(value);
    normalized.updatedAt = Date.now();
    const directory = path.dirname(this.filePath);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(normalized, null, 2), "utf8");
    try {
      fs.renameSync(temporary, this.filePath);
    } catch (error) {
      // Windows refuses to rename over an existing file.
      if (error && (error.code === "EEXIST" || error.code === "EPERM")) {
        fs.rmSync(this.filePath, { force: true });
        fs.renameSync(temporary, this.filePath);
      } else {
        try {
          fs.rmSync(temporary, { force: true });
        } catch {
          /* ignore cleanup failure */
        }
        throw error;
      }
    }
    return normalized;
  }
}

module.exports = {
  Store,
  emptyStore,
  normalizeStore,
  STORE_VERSION,
  MAX_PINNED,
  MAX_CATALOG,
};
