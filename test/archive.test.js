import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile, rm, writeFile } from "node:fs/promises";
import { archivePath, extractZip } from "../src/updater/archive.js";
import { fixture, temporary, zipFiles } from "./helpers.js";
import { verifyHash } from "../src/updater/github.js";

test("safe extraction and cached archive verification", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const destination = path.join(f.directory, "game");
  await extractZip(f.archive, destination, f.config);
  assert.equal(await readFile(path.join(destination, "sample.txt"), "utf8"), "0123456789");
  assert.equal(await verifyHash(f.archive, f.digest), true);
  await writeFile(f.archive, "truncated");
  assert.equal(await verifyHash(f.archive, f.digest), false);
  await assert.rejects(extractZip(f.archive, path.join(f.directory, "bad"), f.config));
});

test("reject traversal, symlinks, duplicate paths and oversized extraction", async (t) => {
  const dir = await temporary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ["../secret", "/absolute", "C:/windows", "a\\b", "a/../b", "a/./b"]) {
    assert.throws(() => archivePath(name));
  }
  const zip = path.join(dir, "bad.zip");
  await zipFiles(zip, [["link", "../outside", { mode: 0o120777 }]]);
  await assert.rejects(
    extractZip(zip, path.join(dir, "links"), {
      maxEntries: 10,
      maxExtractBytes: 100,
    }),
    /links/,
  );
  await zipFiles(zip, [
    ["a", "123"],
    ["A", "456"],
  ]);
  await assert.rejects(
    extractZip(zip, path.join(dir, "duplicates"), {
      maxEntries: 10,
      maxExtractBytes: 100,
    }),
    /Duplicate/,
  );
  await zipFiles(zip, [["large", "123456"]]);
  await assert.rejects(
    extractZip(zip, path.join(dir, "large"), {
      maxEntries: 10,
      maxExtractBytes: 5,
    }),
    /limits/,
  );
});
