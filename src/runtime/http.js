import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import serveStatic from "serve-static";
import finalhandler from "finalhandler";
import { createProxyMiddleware } from "http-proxy-middleware";
import { lobbyURL } from "../config.js";
import { fileAPI, publicPath, readRoutes, resolvePublic, writeRoutes } from "./files.js";
import { iconPNG } from "./icons.js";

const client = await readFile(new URL("../../assets/client.js", import.meta.url));
const manifest = await readFile(new URL("../../assets/pwa/manifest.webmanifest", import.meta.url));
const icons = new Map([180, 192, 512].map((size) => [size, iconPNG(size)]));
function send(req, res, status, type, body) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, { "Content-Type": type, "Content-Length": data.length });
  res.end(req.method === "HEAD" ? undefined : data);
}

export async function createHTTP({ gameDir, lobbyPort, publicURL, healthy = async () => true }) {
  const root = await realpath(gameDir);
  const staticFiles = serveStatic(root, {
    dotfiles: "allow", // publicPath explicitly allowlists only upstream's .pnpm directory.
    index: ["index.html"],
    redirect: false,
    fallthrough: false,
    maxAge: 0,
    setHeaders(res, file) {
      res.setHeader("Cache-Control", "no-cache");
      // TypeScript must be served as text for the JIT worker, not as MPEG transport streams.
      if (file.endsWith(".ts")) res.setHeader("Content-Type", "text/plain; charset=utf-8");
    },
  });
  const proxy = createProxyMiddleware({
    target: `http://127.0.0.1:${lobbyPort}`,
    changeOrigin: false,
    ws: false, // Only the explicitly validated upgrade handler below can proxy a socket.
    proxyTimeout: 130_000,
    on: {
      error(error, req, socket) {
        if ("writeHead" in socket) socket.writeHead(502).end();
        else socket.destroy();
      },
    },
    logger: { info() {}, warn() {}, error() {} },
  });
  const sockets = new Set();
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    route(req, res).catch(() => {
      if (!res.headersSent) {
        send(
          req,
          res,
          400,
          "application/json",
          JSON.stringify({ success: false, errorMsg: "Invalid request or public path" }),
        );
      } else res.destroy();
    });
  });
  async function route(req, res) {
    const rawPath = req.url.split("?")[0];
    publicPath(decodeURIComponent(rawPath));
    const url = new URL(req.url, "http://localhost");
    if (writeRoutes.has(url.pathname)) {
      return send(
        req,
        res,
        403,
        "application/json",
        JSON.stringify({ success: false, errorMsg: "Read-only host" }),
      );
    }
    if (!["GET", "HEAD"].includes(req.method)) {
      res.setHeader("Allow", "GET, HEAD");
      return send(req, res, 405, "text/plain", "Read-only host");
    }
    if (url.pathname === "/healthz") {
      const ready = await healthy();
      return send(req, res, ready ? 200 : 503, "application/json", JSON.stringify({ ready }));
    }
    if (url.pathname === "/host/config.js") {
      return send(
        req,
        res,
        200,
        "text/javascript; charset=utf-8",
        `export const lobbyURL = ${JSON.stringify(lobbyURL(publicURL))};\n`,
      );
    }
    if (url.pathname === "/host/client.js") {
      return send(req, res, 200, "text/javascript; charset=utf-8", client);
    }
    if (url.pathname === "/host/manifest.webmanifest") {
      return send(req, res, 200, "application/manifest+json", manifest);
    }
    const icon = /^\/host\/icon-(180|192|512)\.png$/.exec(url.pathname);
    if (icon) return send(req, res, 200, "image/png", icons.get(Number(icon[1])));
    if (readRoutes.has(url.pathname)) {
      const data = await fileAPI(root, url);
      return send(req, res, 200, "application/json", JSON.stringify({ success: true, data }));
    }
    if (url.pathname === "/ws") return send(req, res, 426, "text/plain", "WebSocket required");
    if (url.pathname.startsWith("/host/")) return send(req, res, 404, "text/plain", "Not found");
    try {
      await resolvePublic(root, decodeURIComponent(rawPath));
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        return send(req, res, 404, "text/plain", "Not found");
      }
      throw error;
    }
    staticFiles(req, res, finalhandler(req, res, { env: "production" }));
  }
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket, head) => {
    try {
      if (req.url !== "/ws") throw new Error("Unknown websocket endpoint");
      // This is a public lobby. Browser clients may use other origins, but invalid
      // Origin values are not interpreted as trusted proxy headers.
      proxy.upgrade(req, socket, head);
    } catch {
      socket.destroy();
    }
  });
  return {
    server,
    async listen(port, host = "127.0.0.1") {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return server.address().port;
    },
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
