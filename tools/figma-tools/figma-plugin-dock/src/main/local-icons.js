"use strict";

const fs = require("fs");
const path = require("path");

const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;
const MAX_SETTINGS_CANDIDATES = 4;
const MAX_ICON_BYTES = 256 * 1024;
const MAX_TOTAL_ICON_BYTES = 2 * 1024 * 1024;
const MAX_ICON_DIMENSION = 2048;
const MAX_REGISTRATIONS = 1000;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

function readRegularFile(filePath, maxBytes) {
  let fd;
  try {
    const initial = fs.lstatSync(filePath);
    if (!initial.isFile() || !initial.size || initial.size > maxBytes) return null;
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== initial.ino || opened.dev !== initial.dev) return null;
    if (!opened.size || opened.size > maxBytes) return null;
    const bytes = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) return null;
      offset += count;
    }
    return bytes;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function isBoundedPng(bytes) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > MAX_ICON_DIMENSION || height > MAX_ICON_DIMENSION) return false;
  let hasImageData = false;
  for (let offset = 33; offset + 12 <= bytes.length; ) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const end = offset + 12 + size;
    if (end > bytes.length) return false;
    if (type === "IDAT" && size > 0) hasImageData = true;
    if (type === "IEND") return hasImageData && size === 0 && end === bytes.length;
    offset = end;
  }
  return false;
}

function cleanKey(value) {
  if (typeof value !== "string") return "";
  const normalized = value.trim();
  return normalized.length <= 200 && !normalized.includes("\0") ? normalized : "";
}

function addUnique(index, key, value) {
  if (key) index.set(key, index.has(key) ? null : value);
}

/**
 * Figma overrides Electron's userData with a profile directory, while its own
 * settings.json stays in the per-user Figma folder. Try the candidates in order
 * and keep the first file that actually carries registrations.
 */
function firstRegistrations(candidates) {
  for (const filePath of candidates) {
    const bytes = readRegularFile(filePath, MAX_SETTINGS_BYTES);
    if (!bytes) continue;
    try {
      const records = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""))?.localFileExtensions;
      if (Array.isArray(records) && records.length) return records;
    } catch {
      // A damaged or unrelated settings file just moves on to the next candidate.
    }
  }
  return null;
}

/** Only Figma's local registry supplies paths. The renderer receives in-memory image URLs, never paths. */
function readLocalIcons(settingsPaths, decodeImage) {
  const snapshot = { urls: [], byId: Object.create(null), byName: Object.create(null) };
  const candidates = (Array.isArray(settingsPaths) ? settingsPaths : [settingsPaths])
    .filter((candidate) => typeof candidate === "string" && path.isAbsolute(candidate))
    .slice(0, MAX_SETTINGS_CANDIDATES);
  const records = firstRegistrations(candidates);
  if (!Array.isArray(records) || records.length > MAX_REGISTRATIONS) return snapshot;

  const byId = new Map();
  const byName = new Map();
  const registrations = [];
  for (const record of records) {
    const manifest = record?.manifestPath;
    const id = cleanKey(record?.lastKnownPluginId);
    const name = cleanKey(record?.lastKnownName).toLowerCase();
    if ((!id && !name) || typeof manifest !== "string" || !path.isAbsolute(manifest)) continue;
    if (path.extname(manifest).toLowerCase() !== ".json") continue;
    try {
      if (!fs.lstatSync(manifest).isFile()) continue;
    } catch {
      continue;
    }
    const registration = { iconPath: path.join(path.dirname(manifest), "icon.png"), id, name };
    registrations.push(registration);
    if (!id.startsWith("name:")) addUnique(byId, id, registration);
    addUnique(byName, name, registration);
  }

  const loaded = new Map();
  let remaining = MAX_TOTAL_ICON_BYTES;
  for (const registration of registrations) {
    const { id, name, iconPath } = registration;
    const uniqueId = byId.get(id) === registration;
    const uniqueName = byName.get(name) === registration;
    if (!uniqueId && !uniqueName) continue;
    if (!loaded.has(iconPath)) {
      const icon = readRegularFile(iconPath, Math.min(remaining, MAX_ICON_BYTES));
      let index = null;
      if (icon) remaining -= icon.length;
      if (icon && isBoundedPng(icon)) {
        try {
          if (!decodeImage || !decodeImage(icon).isEmpty()) {
            index = snapshot.urls.push(`data:image/png;base64,${icon.toString("base64")}`) - 1;
          }
        } catch {
          // Decoder rejection leaves the existing image / letter fallback in place.
        }
      }
      loaded.set(iconPath, index);
    }
    const index = loaded.get(iconPath);
    if (index === null) continue;
    if (uniqueId) snapshot.byId[id] = index;
    if (uniqueName) snapshot.byName[name] = index;
  }
  return snapshot;
}

module.exports = { readLocalIcons };
