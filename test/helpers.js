import { mkdtemp, mkdir, writeFile, readFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import yazl from "yazl";
import { readConfig } from "../src/config.js";

export const commit = "a".repeat(40);
export const html = `<!doctype html><head>
<script type="importmap">{"imports":{"noname":"/noname.js"}}</script>
<script type="module">/* service-worker.js */</script>
<script type="module" src="./noname/entry.js"></script></head>`;

export const lobbySource = `
import { WebSocketServer } from "ws";
export function createServer({port}) {
  let server;
  return {
    start() {
      server = new WebSocketServer({ port });
      server.on("connection", ws => {
        ws.send(JSON.stringify(["roomlist", [], [], [], "123456789"]));
        ws.on("message", data => ws.send(data.toString()));
      });
      return new Promise((resolve,reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
    },
    stop() {
      for (const client of server.clients) client.terminate();
      return new Promise(resolve => server.close(resolve));
    }
  }
}
`;

export async function temporary() {
  return mkdtemp(path.join(tmpdir(), "noname-host-test-"));
}

export async function zipFiles(file, entries) {
  const zip = new yazl.ZipFile();
  for (const [name, content, options] of entries) {
    zip.addBuffer(Buffer.from(content), name, options);
  }
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(file));
}

export async function fixture() {
  const directory = await temporary();
  const archive = path.join(directory, "fixture.zip");
  await zipFiles(archive, [
    ["index.html", html],
    ["noname.js", 'export const lib = { hallURL: "" };'],
    ["noname/library/index.js", 'export const hallURL = "";'],
    ["noname/entry.js", "// Browser fixture"],
    ["noname/init/browser.js", "// Browser fixture"],
    ["service-worker.js", "// Keep upstream worker"],
    ["game/config.json", "{}"],
    ["game/package.js", "// Package"],
    ["game/build-info.json", JSON.stringify({ channel: "release", commit })],
    ["mode/connect.js", "export const fallback = 'lib.hallURL';"],
    ["LICENSE", "Fixture only"],
    ["node_modules/.pnpm/example/module.js", "export const valid = true;"],
    ["sample.txt", "0123456789"],
    [".private", "not public"],
  ]);
  const digest = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex");
  let downloads = 0;
  let sourceFetches = 0;
  let releaseId = 1;
  let fail = false;
  const github = {
    get downloads() {
      return downloads;
    },
    get sourceFetches() {
      return sourceFetches;
    },
    set fail(value) {
      fail = value;
    },
    set releaseId(value) {
      releaseId = value;
    },
    async release(tag) {
      if (fail) throw new Error("Mock GitHub HTTP 403");
      return {
        id: releaseId,
        tag: tag === "latest" ? `v${releaseId}` : tag,
        asset: { browser_download_url: "https://github.com/example.zip" },
      };
    },
    async checksum() {
      return digest;
    },
    async commit() {
      return commit;
    },
    async download(url, destination) {
      downloads++;
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(archive, destination);
    },
    async serverSource(sha, destination) {
      sourceFetches++;
      await mkdir(path.join(destination, "src"), { recursive: true });
      await writeFile(
        path.join(destination, "package.json"),
        JSON.stringify({
          name: "@noname/server",
          dependencies: { ws: "^8.19.0" },
        }),
      );
      await writeFile(path.join(destination, "src/index.ts"), lobbySource);
    },
  };
  const config = readConfig({ DATA_DIR: path.join(directory, "data") });
  return { directory, archive, digest, github, config };
}
