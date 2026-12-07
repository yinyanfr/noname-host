import test from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/updater/github.js";
import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { temporary } from "./helpers.js";

test("GitHub token is attached only to API requests, not asset redirects", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url: String(url), ...options });
    if (requests.length === 1) {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://release-assets.githubusercontent.com/test?signature=private",
        },
      });
    }
    return new Response("verified");
  });
  const response = await new GitHub("secret").response("https://api.github.com/some-asset");
  assert.equal(await response.text(), "verified");
  assert.equal(requests[0].headers.Authorization, "Bearer secret");
  assert.equal(requests[1].headers.Authorization, undefined);
});

test("reject upstream redirects to internal services", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/" } }),
  );
  await assert.rejects(new GitHub().response("https://github.com/asset"), /Untrusted/);
});

test("release identity, stable status and checksum format are enforced", async () => {
  const client = new GitHub();
  const base = {
    id: 1,
    tag_name: "v1",
    draft: false,
    prerelease: false,
    assets: ["noname.full.zip", "noname.full.zip.sha256"].map((name) => ({
      name,
      browser_download_url: `https://github.com/libnoname/noname/releases/download/v1/${name}`,
    })),
  };
  client.json = async () => base;
  const release = await client.release("v1");
  assert.equal(release.tag, "v1");
  await assert.rejects(client.release("v2"), /published/);
  client.json = async () => ({ ...base, prerelease: true });
  await assert.rejects(client.release("latest"), /published/);
  client.text = async () => `${"a".repeat(64)}  noname.full.zip\n`;
  assert.equal(await client.checksum(release), "a".repeat(64));
  client.text = async () => `${"a".repeat(64)}  different.zip`;
  await assert.rejects(client.checksum(release), /format/);
  release.asset.digest = `sha256:${"b".repeat(64)}`;
  client.text = async () => `${"a".repeat(64)}  noname.full.zip`;
  await assert.rejects(client.checksum(release), /disagree/);
});

test("streamed downloads verify checksums, replace corrupt cache, and limit bytes", async (t) => {
  const directory = await temporary();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const client = new GitHub();
  client.retry = (operation) => operation();
  let requests = 0;
  client.response = async () => {
    requests++;
    return new Response("downloaded");
  };
  const digest = createHash("sha256").update("downloaded").digest("hex");
  const destination = path.join(directory, "cache.zip");
  await client.download("unused", destination, digest, 100);
  await client.download("unused", destination, digest, 100);
  assert.equal(requests, 1);
  await writeFile(destination, "damaged cache");
  await client.download("unused", destination, digest, 100);
  assert.equal(requests, 2);
  assert.equal(await readFile(destination, "utf8"), "downloaded");
  await assert.rejects(
    client.download("unused", path.join(directory, "wrong.zip"), "a".repeat(64), 100),
    /SHA-256/,
  );
  await assert.rejects(
    client.download("unused", path.join(directory, "too-big.zip"), digest, 3),
    /size limit/,
  );
});

test("server sources are pinned to a commit and verified against Git blob hashes", async (t) => {
  const directory = await temporary();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const client = new GitHub();
  const source = "export const createServer = () => {};\n";
  const bytes = Buffer.from(source);
  const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  let tampered = false;
  client.json = async (url) => {
    assert.match(url, /ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$/);
    return [
      {
        name: "index.ts",
        path: "packages/server/src/index.ts",
        type: "file",
        sha,
      },
    ];
  };
  client.text = async (url) => {
    assert.ok(url.includes("/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/packages/server/"));
    return url.endsWith("package.json") ? "{}" : tampered ? "changed" : source;
  };
  await client.serverSource("a".repeat(40), path.join(directory, "good"));
  assert.equal(await readFile(path.join(directory, "good/src/index.ts"), "utf8"), source);
  tampered = true;
  await assert.rejects(
    client.serverSource("a".repeat(40), path.join(directory, "bad")),
    /Git blob integrity/,
  );
});
