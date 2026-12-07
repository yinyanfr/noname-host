import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import semver from "semver";

const require = createRequire(import.meta.url);
const wsVersion = require("ws/package.json").version;

export async function buildServer(sourceDir, output) {
  const manifest = JSON.parse(await readFile(path.join(sourceDir, "package.json"), "utf8"));
  const dependencies = manifest.dependencies || {};
  if (
    manifest.name !== "@noname/server" ||
    Object.keys(dependencies).some((name) => name !== "ws") ||
    !semver.satisfies(wsVersion, dependencies.ws || "")
  ) {
    throw new Error("Unsupported upstream lobby dependencies; update the host image");
  }
  // Keep upstream source intact. This narrow transport adapter binds its listener to
  // loopback, caps messages and isolates connection errors; room logic stays upstream.
  const shim = path.join(sourceDir, "host-ws.js");
  await writeFile(
    shim,
    `export { WebSocket } from "noname-host:ws";
import { WebSocketServer as Server } from "noname-host:ws";
export class WebSocketServer extends Server {
  constructor(options) {
    super({ ...options, host: "127.0.0.1", maxPayload: 16 * 1024 ** 2 });
    // ws emits protocol/payload errors on the connection, not just the server.
    // Install this before upstream connection handlers so only that peer exits.
    this.prependListener("connection", socket => {
      socket.on("error", () => socket.terminate());
    });
  }
}
`,
  );
  await build({
    entryPoints: [path.join(sourceDir, "src/index.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    logLevel: "silent",
    plugins: [
      {
        name: "host-owned-dependencies",
        setup(builder) {
          builder.onResolve({ filter: /^ws$/ }, () => ({ path: shim }));
          builder.onResolve({ filter: /^noname-host:ws$/ }, () => ({
            path: require.resolve("ws"),
          }));
          builder.onResolve({ filter: /^[^./]|^\// }, (args) => {
            if (isBuiltin(args.path)) return { path: args.path, external: true };
            if (path.isAbsolute(args.path)) {
              // Entry points are explicit. No upstream absolute imports are accepted.
              if (args.kind === "entry-point") return;
              return { errors: [{ text: "Absolute upstream imports are unsupported" }] };
            }
            // Optional native ws accelerators are intentionally absent from this image.
            if (["bufferutil", "utf-8-validate"].includes(args.path)) {
              return { path: args.path, external: true };
            }
            return { errors: [{ text: `Unsupported lobby import: ${args.path}` }] };
          });
        },
      },
    ],
  });
}
