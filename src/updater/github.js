import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

const repo = "https://api.github.com/repos/libnoname/noname";
const hosts = new Set([
  "api.github.com",
  "github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "codeload.github.com",
]);

export function trustedURL(input) {
  const url = new URL(input);
  if (url.protocol !== "https:" || !hosts.has(url.hostname) || url.username || url.password) {
    throw new Error("Untrusted upstream URL");
  }
  if (url.port && url.port !== "443") throw new Error("Unexpected upstream port");
  return url;
}

export class GitHub {
  constructor(token) {
    this.token = token;
  }

  async response(input, timeout = 60_000) {
    let url = trustedURL(input);
    const signal = AbortSignal.timeout(timeout);
    for (let redirect = 0; redirect < 6; redirect++) {
      const headers = { "User-Agent": "noname-host", Accept: "application/vnd.github+json" };
      if (url.hostname === "api.github.com" && this.token) {
        headers.Authorization = `Bearer ${this.token}`;
      }
      const response = await fetch(url, { headers, redirect: "manual", signal });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        url = trustedURL(new URL(response.headers.get("location"), url));
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`GitHub HTTP ${response.status} (${url.hostname}${url.pathname})`);
      }
      return response;
    }
    throw new Error("Too many upstream redirects");
  }

  async retry(operation) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (attempt === 2) throw error;
        await delay(500 * 2 ** attempt);
      }
    }
  }

  async text(url, maxBytes = 2 * 1024 ** 2) {
    return this.retry(async () => {
      const response = await this.response(url);
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw new Error("Upstream metadata exceeds size limit");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks).toString("utf8");
    });
  }

  async json(url) {
    return JSON.parse(await this.text(url));
  }

  async release(tag) {
    const endpoint = tag === "latest" ? "latest" : `tags/${encodeURIComponent(tag)}`;
    const release = await this.json(`${repo}/releases/${endpoint}`);
    if (
      release.draft ||
      release.prerelease ||
      !Number.isSafeInteger(release.id) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(release.tag_name) ||
      (tag !== "latest" && release.tag_name !== tag)
    ) {
      throw new Error("Expected a published, stable upstream release");
    }
    const asset = release.assets.find((item) => item.name === "noname.full.zip");
    const checksum = release.assets.find((item) => item.name === "noname.full.zip.sha256");
    if (!asset || !checksum) throw new Error("Release lacks full ZIP or SHA-256 file");
    for (const item of [asset, checksum]) {
      const url = trustedURL(item.browser_download_url);
      if (
        url.hostname !== "github.com" ||
        !url.pathname.startsWith(
          `/libnoname/noname/releases/download/${encodeURIComponent(release.tag_name)}/`,
        )
      ) {
        throw new Error("Asset does not belong to the selected upstream release");
      }
    }
    return { id: release.id, tag: release.tag_name, asset, checksum };
  }

  async commit(tag) {
    const result = await this.json(`${repo}/commits/${encodeURIComponent(tag)}`);
    if (!/^[a-f0-9]{40}$/.test(result.sha)) throw new Error("Invalid upstream commit");
    return result.sha;
  }

  async checksum(release) {
    const text = await this.text(release.checksum.browser_download_url, 4096);
    const match = /^([a-fA-F0-9]{64})\s+\*?noname\.full\.zip\s*$/.exec(text.trim());
    if (!match) throw new Error("Unsupported SHA-256 file format");
    const digest = match[1].toLowerCase();
    if (release.asset.digest && release.asset.digest !== `sha256:${digest}`) {
      throw new Error("Release asset digest and SHA-256 file disagree");
    }
    return digest;
  }

  async download(url, file, digest, maxBytes) {
    // Verify cached data too: the existence of a file is not an integrity check.
    if (await verifyHash(file, digest)) return;
    await mkdir(path.dirname(file), { recursive: true });
    await this.retry(async () => {
      const partial = `${file}.partial`;
      try {
        const response = await this.response(url, 30 * 60_000);
        const hash = createHash("sha256");
        let bytes = 0;
        await pipeline(
          Readable.fromWeb(response.body),
          new Transform({
            transform(chunk, encoding, callback) {
              bytes += chunk.length;
              if (bytes > maxBytes) return callback(new Error("Download exceeds size limit"));
              hash.update(chunk);
              callback(null, chunk);
            },
          }),
          createWriteStream(partial, { flags: "w", mode: 0o600 }),
        );
        if (hash.digest("hex") !== digest) throw new Error("SHA-256 mismatch");
        const { rename } = await import("node:fs/promises");
        await rename(partial, file);
      } finally {
        await rm(partial, { force: true });
      }
    });
  }

  async serverSource(commit, directory) {
    let count = 0;
    let total = 0;
    const walk = async (subpath, depth = 0) => {
      if (depth > 8) throw new Error("Upstream server source is too deeply nested");
      const items = await this.json(`${repo}/contents/${subpath}?ref=${commit}`);
      if (!Array.isArray(items)) throw new Error("Unsupported server source layout");
      for (const item of items) {
        if (
          ++count > 200 ||
          !/^[a-zA-Z0-9_.-]+$/.test(item.name) ||
          [".", ".."].includes(item.name) ||
          item.path !== `${subpath}/${item.name}`
        ) {
          throw new Error("Unsafe or unsupported upstream source tree");
        }
        if (item.type === "dir") {
          await walk(item.path, depth + 1);
        } else if (item.type === "file" && /\.(ts|json|md)$/.test(item.name)) {
          const url = `https://raw.githubusercontent.com/libnoname/noname/${commit}/${item.path}`;
          const content = await this.text(url);
          const buffer = Buffer.from(content);
          total += buffer.length;
          if (total > 8 * 1024 ** 2) throw new Error("Server source exceeds size limit");
          const blobHash = createHash("sha1")
            .update(`blob ${buffer.length}\0`)
            .update(buffer)
            .digest("hex");
          if (blobHash !== item.sha) throw new Error("Git blob integrity mismatch");
          const relative = item.path.slice("packages/server/".length);
          const output = path.join(directory, relative);
          await mkdir(path.dirname(output), { recursive: true });
          const { writeFile } = await import("node:fs/promises");
          await writeFile(output, buffer, { flag: "wx" });
        } else {
          throw new Error(`Unsupported upstream server source: ${item.name}`);
        }
      }
    };
    // Only fetch runtime source and the dependency declaration, not workspace scripts.
    await mkdir(directory, { recursive: true });
    const manifestURL = `https://raw.githubusercontent.com/libnoname/noname/${commit}/packages/server/package.json`;
    const manifest = await this.text(manifestURL);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(directory, "package.json"), manifest, { flag: "wx" });
    await walk("packages/server/src");
  }
}

export async function verifyHash(file, expected) {
  const { createReadStream } = await import("node:fs");
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === expected;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
