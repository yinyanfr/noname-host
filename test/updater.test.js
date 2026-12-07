import test from "node:test";
import assert from "node:assert/strict";
import { rm, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fixture } from "./helpers.js";
import { prepare } from "../src/updater/index.js";
import { readState, lockData } from "../src/updater/store.js";
import { buildServer } from "../src/updater/build-server.js";

test("first install, reuse, new release, offline fallback and fixed-version failure", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const release = await lockData(f.config.dataDir);
  t.after(() => release());
  await assert.rejects(lockData(f.config.dataDir), /already being held/);
  const options = { github: f.github, log() {} };
  const first = await prepare(f.config, options);
  assert.equal(first.metadata.tag, "v1");
  assert.equal(f.github.downloads, 1);
  assert.equal(f.github.sourceFetches, 1);
  const repeated = await prepare(f.config, options);
  assert.equal(repeated.directory, first.directory);
  assert.equal(f.github.downloads, 1);
  f.github.releaseId = 2;
  const second = await prepare(f.config, options);
  assert.equal(second.metadata.tag, "v2");
  const state = await readState(f.config.dataDir);
  assert.equal(state.previous, first.metadata.id);
  f.github.fail = true;
  const offline = await prepare(f.config, options);
  assert.equal(offline.directory, second.directory);
  assert.match((await readState(f.config.dataDir)).lastError, /403/);
  const pinnedOffline = await prepare({ ...f.config, tag: "v2" }, options);
  assert.equal(pinnedOffline.directory, second.directory);
  await assert.rejects(prepare({ ...f.config, tag: "v3" }, options), /403/);
  assert.equal((await readState(f.config.dataDir)).current, second.metadata.id);
});

test("failed candidate leaves published state and game intact", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const options = { github: f.github, log() {} };
  const first = await prepare(f.config, options);
  const before = await readFile(path.join(first.directory, "game/index.html"), "utf8");
  f.github.releaseId = 2;
  const fallback = await prepare(f.config, {
    ...options,
    async probe(directory) {
      if (directory.includes("staging")) throw new Error("Incompatible candidate");
    },
  });
  assert.equal(fallback.directory, first.directory);
  assert.equal(await readFile(path.join(first.directory, "game/index.html"), "utf8"), before);
  assert.equal((await readState(f.config.dataDir)).current, first.metadata.id);
  f.github.fail = true;
  const emptyConfig = { ...f.config, dataDir: path.join(f.directory, "empty") };
  await assert.rejects(prepare(emptyConfig, options), /403/);
});

test("offline pins reuse retained installs and publish only after successful probing", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const options = { github: f.github, log() {} };
  const first = await prepare(f.config, options);
  f.github.releaseId = 2;
  const second = await prepare(f.config, options);
  f.github.releaseId = 3;
  const third = await prepare(f.config, options);
  f.github.fail = true;
  const before = await readState(f.config.dataDir);
  const pinnedConfig = { ...f.config, tag: "v1" };
  await assert.rejects(
    prepare(pinnedConfig, {
      ...options,
      async probe() {
        throw new Error("Damaged retained lobby");
      },
    }),
    /403/,
  );
  assert.deepEqual(await readState(f.config.dataDir), before);
  const pinned = await prepare(pinnedConfig, options);
  assert.equal(pinned.directory, first.directory);
  assert.equal(f.github.downloads, 3);
  assert.equal(f.github.sourceFetches, 3);
  const state = await readState(f.config.dataDir);
  assert.equal(state.current, first.metadata.id);
  assert.equal(state.previous, third.metadata.id);
  assert.equal(state.lastError, null);
  // The previous reference must work offline too, without replacing it with v2.
  const previous = await prepare({ ...f.config, tag: "v3" }, options);
  assert.equal(previous.directory, third.directory);
  assert.notEqual(previous.directory, second.directory);
  await assert.rejects(prepare({ ...f.config, tag: "v4" }, options), /403/);
  assert.equal((await readState(f.config.dataDir)).current, third.metadata.id);
});

test("changed upstream dependencies are rejected instead of installing arbitrary scripts", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const source = path.join(f.directory, "source");
  await f.github.serverSource("", source);
  await writeFile(
    path.join(source, "package.json"),
    JSON.stringify({
      name: "@noname/server",
      dependencies: { ws: "^8.19.0", unexpected: "*" },
    }),
  );
  await assert.rejects(buildServer(source, path.join(f.directory, "lobby.cjs")), /dependencies/);
});
