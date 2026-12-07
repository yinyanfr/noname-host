import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { fixture } from "./helpers.js";
import { prepare } from "../src/updater/index.js";
import { lockData } from "../src/updater/store.js";

test("offline CLI serves current, exits cleanly on SIGTERM and releases the lifetime lock", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  await prepare(f.config, { github: f.github, log() {} });
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "serve"],
    {
      env: {
        PATH: process.env.PATH,
        DATA_DIR: f.config.dataDir,
        PUBLIC_URL: `http://localhost:${port}`,
        PORT: String(port),
        HOST: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  const exited = once(child, "exit");
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI failed to start: ${output}`)), 5000);
    child.stdout.on("data", () => {
      if (output.includes("Ready:")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(output));
    });
  });
  const health = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(health.status, 200);
  await health.body.cancel();
  await assert.rejects(lockData(f.config.dataDir), /already being held/);
  child.kill("SIGTERM");
  assert.equal((await exited)[0], 0, output);
  const release = await lockData(f.config.dataDir);
  await release();
});
