export function parseAsar(buffer) {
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

export function readAsarEntry(layout, buffer, entryPath) {
  const parts = entryPath.split("/").filter(Boolean);
  let node = layout.header;
  for (const part of parts) node = node.files[part];
  const offset = layout.dataOffset + Number(node.offset);
  return buffer.subarray(offset, offset + Number(node.size));
}

export function mainJsText(layout, buffer) {
  return readAsarEntry(layout, buffer, "main.js").toString("latin1");
}
