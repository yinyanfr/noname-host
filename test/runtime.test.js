import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import WebSocket from "ws";
import { fixture } from "./helpers.js";
import { prepare } from "../src/updater/index.js";
import { createHTTP } from "../src/runtime/http.js";
import { startLobby } from "../src/runtime/lobby.js";

test("static game, read-only APIs, PWA and real websocket upgrade", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const version = await prepare(f.config, { github: f.github, log() {} });
  const lobby = await startLobby(version.directory);
  t.after(() => lobby.stop());
  const http = await createHTTP({
    gameDir: path.join(version.directory, "game"),
    lobbyPort: lobby.port,
    publicURL: "https://game.example.com",
    healthy: async () => true,
  });
  t.after(() => http.close());
  const port = await http.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const get = (route, init) => fetch(base + route, init);
  assert.equal((await get("/")).status, 200);
  const module = await get("/node_modules/.pnpm/example/module.js");
  assert.equal(module.status, 200);
  assert.match(module.headers.get("content-type"), /javascript/);
  assert.equal(module.headers.get("cache-control"), "no-cache");
  assert.match(await (await get("/host/config.js")).text(), /wss:\/\/game.example.com\/ws/);
  const manifest = await (await get("/host/manifest.webmanifest")).json();
  assert.equal(manifest.display, "fullscreen");
  assert.equal(manifest.orientation, "landscape");
  const png = Buffer.from(await (await get("/host/icon-512.png")).arrayBuffer());
  assert.equal(png.readUInt32BE(16), 512);
  const range = await get("/sample.txt", { headers: { Range: "bytes=2-4" } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "234");
  assert.equal((await get("/", { method: "HEAD" })).headers.get("content-length") > 0, true);
  assert.equal((await (await get("/healthz")).json()).ready, true);
  assert.equal((await (await get("/checkFile?fileName=noname.js")).json()).data, "file");
  assert.equal((await (await get("/checkFile?fileName=missing")).json()).data, null);
  assert.equal(
    (await (await get("/getFileList?dir=game")).json()).data.files.includes("config.json"),
    true,
  );
  const read = await (await get("/readFile?fileName=sample.txt")).json();
  assert.equal(Buffer.from(read.data, "base64").toString(), "0123456789");
  for (const route of ["/writeFile", "/removeDir", "/removeFile", "/createDir"]) {
    assert.equal((await get(route)).status, 403);
    assert.equal((await get(route, { method: "POST" })).status, 403);
  }
  for (const route of ["/.private", "/checkFile?fileName=../state.json", "/%2e%2e%2fstate.json"]) {
    assert.equal((await get(route)).status, 400);
  }
  await writeFile(path.join(f.directory, "secret"), "secret");
  await symlink(path.join(f.directory, "secret"), path.join(version.directory, "game/escape"));
  assert.equal((await get("/escape")).status, 400);
  assert.equal((await get("/missing")).status, 404);
  assert.equal((await get("/preload.js")).status, 404);
  assert.equal((await get("/ws")).status, 426);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  t.after(() => ws.terminate());
  const [message] = await once(ws, "message");
  assert.equal(JSON.parse(message)[0], "roomlist");
  ws.send("hello");
  assert.equal(String((await once(ws, "message"))[0]), "hello");
});

test("oversized messages and invalid websocket frames close only the offending peer", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const version = await prepare(f.config, { github: f.github, log() {} });
  const lobby = await startLobby(version.directory);
  t.after(() => lobby.stop());
  const http = await createHTTP({
    gameDir: path.join(version.directory, "game"),
    lobbyPort: lobby.port,
    publicURL: f.config.publicURL,
  });
  t.after(() => http.close());
  const port = await http.listen(0);
  async function connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    t.after(() => ws.terminate());
    const [message] = await once(ws, "message");
    assert.equal(JSON.parse(message)[0], "roomlist");
    return ws;
  }
  const healthy = await connect();
  const offender = await connect();
  const closed = once(offender, "close");
  offender.send(Buffer.alloc(16 * 1024 ** 2 + 1));
  await closed;
  const malformed = await connect();
  const malformedClosed = once(malformed, "close");
  // Masked empty client frame with reserved opcode 3.
  malformed._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
  await malformedClosed;
  assert.equal(lobby.child.exitCode, null);
  assert.equal(lobby.child.signalCode, null);
  const echoed = once(healthy, "message");
  healthy.send("still connected");
  assert.equal(String((await echoed)[0]), "still connected");
  await connect();
});
