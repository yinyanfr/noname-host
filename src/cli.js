import path from "node:path";
import { access } from "node:fs/promises";
import { readConfig } from "./config.js";
import { prepare, restore } from "./updater/index.js";
import { atomicJSON, installed, lockData, readState } from "./updater/store.js";
import { createHTTP } from "./runtime/http.js";
import { probeLobby, probeVersion, startLobby } from "./runtime/lobby.js";

async function runVersion(version, config) {
  const lobby = await startLobby(version.directory);
  let http;
  try {
    let pending;
    const healthy = async () => {
      if (lobby.child.exitCode !== null || lobby.child.signalCode !== null) return false;
      // Coalesce concurrent probes rather than open a socket per incoming health request.
      pending ??= (async () => {
        try {
          await access(path.join(version.directory, "game/index.html"));
          await probeLobby(lobby.port);
          return true;
        } catch {
          return false;
        }
      })().finally(() => {
        pending = undefined;
      });
      return pending;
    };
    http = await createHTTP({
      gameDir: path.join(version.directory, "game"),
      lobbyPort: lobby.port,
      publicURL: config.publicURL,
      healthy,
    });
    await http.listen(config.port, config.host);
    return {
      lobby,
      http,
      async stop() {
        await http.close();
        await lobby.stop();
      },
    };
  } catch (error) {
    await http?.close();
    await lobby.stop();
    throw error;
  }
}

async function main() {
  const config = readConfig();
  const command = process.argv[2] || "start";
  if (!["start", "install", "serve", "status", "rollback"].includes(command)) {
    throw new Error("Usage: node src/cli.js [start|install|serve|status|rollback]");
  }
  if (command === "status") {
    console.log(JSON.stringify(await readState(config.dataDir), null, 2));
    return;
  }
  const release = await lockData(config.dataDir);
  let runtime;
  let stopping = false;
  let closing;
  function cleanup() {
    closing ??= (async () => {
      try {
        await runtime?.stop();
      } finally {
        await release();
      }
    })();
    return closing;
  }
  async function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    try {
      await cleanup();
    } finally {
      process.exit(code);
    }
  }
  process.once("SIGTERM", () => stop());
  process.once("SIGINT", () => stop());
  try {
    let version;
    if (command === "rollback") {
      const state = await readState(config.dataDir);
      if (!state.previous) throw new Error("No previous version retained");
      version = await installed(config.dataDir, state.previous);
      await probeVersion(version.directory, config);
      await atomicJSON(path.join(config.dataDir, "state.json"), {
        ...state,
        current: state.previous,
        previous: state.current,
        lastError: null,
      });
      console.log(
        `Rolled back to ${version.metadata.tag}; use serve or pin RELEASE_TAG before restarting`,
      );
      return;
    }
    if (command === "serve") {
      const state = await readState(config.dataDir);
      version = await installed(config.dataDir, state.current);
      if (config.tag !== "latest" && config.tag !== version.metadata.tag) {
        throw new Error("Installed version does not match RELEASE_TAG");
      }
    } else {
      version = await prepare(config);
    }
    if (command === "install") return;
    try {
      runtime = await runVersion(version, config);
    } catch (error) {
      if (
        command !== "start" ||
        config.tag !== "latest" ||
        !version.before.current ||
        version.before.current === version.metadata.id
      ) {
        throw error;
      }
      console.warn("New version failed to start; restoring previous installation");
      const previous = await restore(config, version.before, error.message);
      runtime = await runVersion(previous, config);
      version = previous;
    }
    console.log(`Ready: ${config.publicURL} — ${version.metadata.tag}; lobby available at /ws`);
    const httpFailure = new Promise((resolve) => runtime.http.server.once("error", resolve));
    await Promise.race([runtime.lobby.exited, httpFailure]);
    if (!stopping) throw new Error("Runtime service exited unexpectedly");
  } finally {
    await cleanup();
  }
}

main().catch((error) => {
  console.error(`noname-host: ${error.message}`);
  process.exitCode = 1;
});
