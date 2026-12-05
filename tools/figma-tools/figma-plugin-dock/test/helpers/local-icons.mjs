import fs from "node:fs";
import path from "node:path";

export const redPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
export const bluePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaPj/HwAEggJ/59habAAAAABJRU5ErkJggg==", "base64");
export const pngUrl = (png) => `data:image/png;base64,${png.toString("base64")}`;

export function localRegistration(root, folder, id, name, icon) {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  const manifestPath = path.join(dir, "manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify({ id, name }));
  if (icon) fs.writeFileSync(path.join(dir, "icon.png"), icon);
  return { manifestPath, lastKnownPluginId: id, lastKnownName: name };
}

export function writeSettings(root, registrations) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ localFileExtensions: registrations }));
}
