import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";
import { adapterVersion, patchHTML, validateGame } from "../adapters/index.js";

export async function readJSON(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function atomicJSON(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temporary, file);
}

export async function readState(dataDir) {
  try {
    const state = await readJSON(path.join(dataDir, "state.json"));
    if (state.schema !== 1) throw new Error("Unsupported state schema");
    return state;
  } catch (error) {
    if (error.code === "ENOENT") return { schema: 1, current: null, previous: null };
    throw error;
  }
}

export function versionPath(dataDir, id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9._-]+$/.test(id) || id.startsWith(".")) {
    throw new Error("Invalid installed version ID");
  }
  return path.join(dataDir, "versions", id);
}

export async function installed(dataDir, id) {
  const directory = versionPath(dataDir, id);
  const metadata = await readJSON(path.join(directory, "install.json"));
  if (
    metadata.adapter !== adapterVersion ||
    metadata.id !== id ||
    !/^[a-f0-9]{40}$/.test(metadata.commit)
  ) {
    throw new Error("Installed version is incompatible with this host");
  }
  await validateGame(path.join(directory, "game"), metadata.commit);
  const html = await readFile(path.join(directory, "game/index.html"), "utf8");
  if (patchHTML(html) !== html) throw new Error("Installed HTML lacks its host adaptation");
  return { directory, metadata };
}

export async function lockData(dataDir) {
  await mkdir(dataDir, { recursive: true });
  // Held for the lifetime of the process, not only extraction. A second running
  // container must not change a version reference used by the first.
  return lockfile.lock(dataDir, {
    realpath: true,
    lockfilePath: path.join(dataDir, ".host.lock"),
    stale: 30_000,
    update: 10_000,
    retries: 0,
  });
}
