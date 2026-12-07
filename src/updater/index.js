import path from "node:path";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { GitHub } from "./github.js";
import { extractZip } from "./archive.js";
import { buildServer } from "./build-server.js";
import { adapterVersion, adaptGame, validateGame } from "../adapters/index.js";
import { atomicJSON, installed, readState, versionPath } from "./store.js";
import { probeVersion } from "../runtime/lobby.js";

export async function prepare(config, options = {}) {
  const github = options.github || new GitHub(config.token);
  const probe = options.probe || probeVersion;
  const log = options.log || console.log;
  const stateFile = path.join(config.dataDir, "state.json");
  const before = await readState(config.dataDir);
  let fallback;
  if (before.current) {
    try {
      fallback = await installed(config.dataDir, before.current);
    } catch {
      log("Current installation is unavailable or incompatible; attempting a clean install");
    }
  }
  await mkdir(path.join(config.dataDir, "versions"), { recursive: true });
  async function publish(candidate) {
    const id = candidate.metadata.id;
    await atomicJSON(stateFile, {
      schema: 1,
      current: id,
      previous: before.current !== id ? before.current : before.previous,
      checkedAt: new Date().toISOString(),
      lastError: null,
    });
    log(`Using ${candidate.metadata.tag} (${id})`);
    return { ...candidate, before };
  }
  // A pinned, already validated installation must remain usable without GitHub.
  if (config.tag !== "latest") {
    const entries = await readdir(path.join(config.dataDir, "versions"));
    // Prefer the current/previous references, but also allow older retained installs.
    const ids = new Set([before.current, before.previous, ...entries.sort()]);
    for (const id of ids) {
      if (!id) continue;
      let candidate;
      try {
        candidate = await installed(config.dataDir, id);
        if (candidate.metadata.tag !== config.tag) continue;
        await probe(candidate.directory, config);
      } catch {
        // An incompatible or damaged local install is not an offline fallback.
        continue;
      }
      return publish(candidate);
    }
  }
  const stagingRoot = path.join(config.dataDir, "staging");
  await mkdir(stagingRoot, { recursive: true });
  // Only this host's temporary install directories, and only while holding lockData.
  for (const entry of await readdir(stagingRoot)) {
    if (entry.startsWith("install-")) {
      await rm(path.join(stagingRoot, entry), { recursive: true, force: true });
    }
  }
  let staging;
  try {
    const release = await github.release(config.tag);
    const digest = await github.checksum(release);
    const identity = `${release.id}-${adapterVersion}-${digest}`;
    const id = `r${release.id}-a${adapterVersion}-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`;
    const directory = versionPath(config.dataDir, id);
    let candidate;
    try {
      candidate = await installed(config.dataDir, id);
      await probe(candidate.directory, config);
    } catch {
      // Never overwrite an existing published version. A damaged version needs
      // operator attention rather than an in-place repair of current.
      const entries = await readdir(path.join(config.dataDir, "versions"));
      if (entries.includes(id)) throw new Error("Existing target installation failed validation");
    }
    if (!candidate) {
      log(`Preparing ${release.tag} (adapter ${adapterVersion})`);
      const commit = await github.commit(release.tag);
      staging = await mkdtemp(path.join(stagingRoot, "install-"));
      const archive = path.join(config.dataDir, "downloads", `${digest}.zip`);
      await github.download(
        release.asset.browser_download_url,
        archive,
        digest,
        config.maxDownloadBytes,
      );
      const gameDir = path.join(staging, "game");
      await extractZip(archive, gameDir, config);
      await validateGame(gameDir, commit);
      await adaptGame(gameDir);
      const sourceDir = path.join(staging, "source");
      await github.serverSource(commit, sourceDir);
      await buildServer(sourceDir, path.join(staging, "lobby.cjs"));
      const metadata = {
        id,
        tag: release.tag,
        releaseId: release.id,
        commit,
        digest,
        adapter: adapterVersion,
        source: `https://github.com/libnoname/noname/tree/${commit}`,
        installedAt: new Date().toISOString(),
      };
      await atomicJSON(path.join(staging, "install.json"), metadata);
      await probe(staging, config);
      await rename(staging, directory);
      staging = undefined;
      candidate = { directory, metadata };
    }
    return await publish(candidate);
  } catch (error) {
    if (config.tag !== "latest" || !fallback) throw error;
    // Ensure fallback can actually start; directory existence alone is insufficient.
    await probe(fallback.directory, config);
    log(`Update unavailable; retaining ${fallback.metadata.tag}: ${error.message}`);
    try {
      await atomicJSON(stateFile, {
        ...before,
        checkedAt: new Date().toISOString(),
        lastError: error.message,
      });
    } catch {
      // ENOSPC while recording the error must not turn a recoverable failed
      // update into an outage. The previous atomic state remains authoritative.
      log("Could not persist update status; continuing with the existing installation");
    }
    return { ...fallback, before };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

export async function restore(config, state, reason) {
  if (!state.current) throw new Error("No previous working installation");
  const previous = await installed(config.dataDir, state.current);
  await probeVersion(previous.directory, config);
  await atomicJSON(path.join(config.dataDir, "state.json"), {
    ...state,
    lastError: reason,
  });
  return previous;
}
