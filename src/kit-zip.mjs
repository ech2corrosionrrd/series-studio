import { createWriteStream, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import JSZip from "jszip";

const PRECOMPRESSED_RE = /\.(png|jpe?g|webp|gif|mp4|webm|mov|zip)$/i;

/** Stream a JSZip archive atomically to disk without buffering the whole ZIP in RAM. */
export async function writeZipToFile(zip, absPath, { compression = "DEFLATE", level = 6 } = {}) {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmp = `${absPath}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  try {
    const stream = zip.generateNodeStream({
      type: "nodebuffer",
      streamFiles: true,
      compression,
      compressionOptions: compression === "DEFLATE" ? { level } : undefined,
    });
    await pipeline(stream, createWriteStream(tmp));
    renameSync(tmp, absPath);
    return statSync(absPath).size;
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

/** Write a flat map of path → string|Buffer into a zip file (streaming, STORE for media). */
export async function writeFilesZip(files, absPath) {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files || {})) {
    if (data == null) continue;
    zip.file(name, data, PRECOMPRESSED_RE.test(name) ? { compression: "STORE" } : undefined);
  }
  return writeZipToFile(zip, absPath);
}
