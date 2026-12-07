import { fork } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { createHTTP } from "./http.js";

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function probeLobby(port) {
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
      handshakeTimeout: 2000,
      maxPayload: 1024 * 1024,
    });
    const timer = setTimeout(() => finish(new Error("Lobby protocol probe timed out")), 2500);
    function finish(error) {
      clearTimeout(timer);
      ws.terminate();
      if (error) reject(error);
      else resolve();
    }
    ws.once("error", finish);
    ws.once("close", () => finish(new Error("Lobby closed before room list")));
    ws.once("message", (message) => {
      try {
        const response = JSON.parse(message.toString());
        if (
          response[0] !== "roomlist" ||
          !Array.isArray(response[1]) ||
          !Array.isArray(response[2]) ||
          !Array.isArray(response[3]) ||
          typeof response[4] !== "string"
        ) {
          throw new Error("Unexpected lobby protocol");
        }
        finish();
      } catch (error) {
        finish(error);
      }
    });
  });
}

export async function startLobby(versionDir) {
  const port = await freePort();
  // Do not pass GitHub credentials (or NODE_OPTIONS) to downloaded upstream code.
  const child = fork(
    fileURLToPath(new URL("./lobby-child.js", import.meta.url)),
    [path.join(versionDir, "lobby.cjs"), String(port)],
    {
      cwd: versionDir,
      env: { NODE_ENV: "production", PATH: process.env.PATH },
      execArgv: [],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    },
  );
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: 1 }));
  });
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    await Promise.race([
      once(child, "message").then(([message]) => {
        if (!message.ready) throw new Error("Lobby not ready");
      }),
      exited.then(() => {
        throw new Error("Lobby exited before readiness");
      }),
      delay(10_000, undefined, { ref: false }).then(() => {
        throw new Error("Lobby startup timed out");
      }),
    ]);
    await probeLobby(port);
    return { port, stop, exited, child };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function probeVersion(versionDir, config) {
  const lobby = await startLobby(versionDir);
  let http;
  try {
    http = await createHTTP({
      gameDir: path.join(versionDir, "game"),
      lobbyPort: lobby.port,
      publicURL: config.publicURL,
    });
    const port = await http.listen(0);
    for (const route of ["/", "/noname.js", "/service-worker.js", "/host/manifest.webmanifest"]) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`Candidate HTTP probe failed: ${route}`);
    }
    // Probe through the actual proxy, not just the backend port.
    await probeLobbyPath(port);
  } finally {
    await http?.close();
    await lobby.stop();
  }
}

export function probeLobbyPath(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { handshakeTimeout: 2000 });
    const timer = setTimeout(() => done(new Error("WS proxy probe timed out")), 3000);
    function done(error) {
      clearTimeout(timer);
      ws.terminate();
      if (error) reject(error);
      else resolve();
    }
    ws.once("error", done);
    ws.once("message", (message) => {
      try {
        if (JSON.parse(message.toString())[0] !== "roomlist") throw new Error("Invalid WS proxy");
        done();
      } catch (error) {
        done(error);
      }
    });
  });
}
