import { readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";

export const adapterVersion = "3";
const marker = `<!-- noname-host:${adapterVersion} -->`;

export async function validateGame(gameDir, commit) {
  for (const name of [
    "index.html",
    "noname.js",
    "noname/entry.js",
    "noname/init/browser.js",
    "service-worker.js",
    "game/config.json",
    "game/package.js",
    "mode/connect.js",
    "LICENSE",
  ]) {
    if (!(await stat(path.join(gameDir, name))).isFile()) {
      throw new Error(`Unsupported release: missing ${name}`);
    }
  }
  const info = JSON.parse(await readFile(path.join(gameDir, "game/build-info.json"), "utf8"));
  if (info.channel !== "release" || info.commit !== commit) {
    throw new Error("Game build commit does not match release source commit");
  }
  // These are the public extension points used by client.js, not copied implementations.
  const library = await readFile(path.join(gameDir, "noname/library/index.js"), "utf8");
  const connect = await readFile(path.join(gameDir, "mode/connect.js"), "utf8");
  if (!library.includes("hallURL") || !connect.includes("lib.hallURL")) {
    throw new Error("Upstream default lobby extension point changed");
  }
}

export function patchHTML(html) {
  if (html.includes(marker)) {
    if (
      html.split(marker).length !== 2 ||
      !html.includes('src="/host/client.js"') ||
      !html.includes('href="/host/manifest.webmanifest"')
    ) {
      throw new Error("Incomplete or duplicate host adaptation");
    }
    return html;
  }
  if (
    !html.includes('type="importmap"') ||
    !html.includes("service-worker.js") ||
    /rel\s*=\s*["']manifest["']/i.test(html)
  ) {
    throw new Error("Unsupported HTML/JIT/manifest layout");
  }
  const importMap = /<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!importMap) throw new Error("Missing upstream import map");
  const imports = JSON.parse(importMap[1]).imports || {};
  // v1.11.6.2 emits a redundant <script src="vue">. HTML src URLs do not use
  // import maps, so resolve bare module script URLs through the existing map.
  html = html.replace(
    /(<script\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*><\/script>)/g,
    (match, before, source, after) => {
      if (/^(?:[./]|[a-zA-Z]+:)/.test(source)) return match;
      const mapped = imports[source];
      if (typeof mapped !== "string" || !mapped.startsWith("/") || mapped.startsWith("//")) {
        throw new Error(`Unmapped upstream HTML module: ${source}`);
      }
      return before + mapped + after;
    },
  );
  const entry = /<script\b[^>]*\bsrc=["']\.\/noname\/entry\.js["'][^>]*><\/script>/g;
  const matches = [...html.matchAll(entry)];
  if (matches.length !== 1) throw new Error("Expected exactly one upstream game entry");
  const injection = `${marker}
  <link rel="manifest" href="/host/manifest.webmanifest">
  <link rel="icon" type="image/png" href="/host/icon-192.png">
  <link rel="apple-touch-icon" href="/host/icon-180.png">
  <meta name="theme-color" content="#172b28">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <script type="module" src="/host/client.js"></script>
  `;
  return html.replace(entry, (match) => injection + match);
}

export async function adaptGame(gameDir) {
  const file = path.join(gameDir, "index.html");
  const before = await readFile(file, "utf8");
  const after = patchHTML(before);
  if (before !== after) await writeFile(file, after);
}
