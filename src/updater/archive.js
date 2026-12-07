import yauzl from "yauzl";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

export function archivePath(name) {
  if (
    !name ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.startsWith("/") ||
    /^[a-z]:/i.test(name) ||
    name.split("/").some((part) => part === ".." || part === ".")
  ) {
    throw new Error("Unsafe archive path");
  }
  return name;
}

export async function extractZip(file, directory, limits) {
  await mkdir(directory, { recursive: true });
  const zip = await new Promise((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, strictFileNames: true }, (error, value) =>
      error ? reject(error) : resolve(value),
    ),
  );
  let bytes = 0;
  let count = 0;
  const seen = new Set();
  try {
    await new Promise((resolve, reject) => {
      zip.on("error", reject);
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        (async () => {
          const name = archivePath(entry.fileName);
          const type = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (type && type !== 0o100000 && type !== 0o040000) {
            throw new Error("Archive links and special files are not supported");
          }
          bytes += entry.uncompressedSize;
          if (++count > limits.maxEntries || bytes > limits.maxExtractBytes) {
            throw new Error("Archive exceeds extraction limits");
          }
          const key = name.replace(/\/$/, "").toLowerCase();
          if (seen.has(key)) throw new Error("Duplicate archive path");
          seen.add(key);
          const output = path.join(directory, name);
          if (name.endsWith("/")) {
            await mkdir(output, { recursive: true });
          } else {
            await mkdir(path.dirname(output), { recursive: true });
            const stream = await new Promise((res, rej) =>
              zip.openReadStream(entry, (error, value) => (error ? rej(error) : res(value))),
            );
            await pipeline(stream, createWriteStream(output, { flags: "wx", mode: 0o644 }));
          }
          zip.readEntry();
        })().catch(reject);
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}
