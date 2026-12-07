import path from "node:path";

function integer(value, fallback, min, max, name) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return number;
}

export function readConfig(env = process.env) {
  const publicURL = new URL(env.PUBLIC_URL || "http://localhost:8080");
  if (
    !["http:", "https:"].includes(publicURL.protocol) ||
    publicURL.username ||
    publicURL.password ||
    publicURL.pathname !== "/" ||
    publicURL.search ||
    publicURL.hash ||
    (publicURL.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(publicURL.hostname))
  ) {
    throw new Error("PUBLIC_URL must be an HTTPS origin (HTTP is allowed only on localhost)");
  }
  const tag = env.RELEASE_TAG || "latest";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(tag)) {
    throw new Error("Invalid RELEASE_TAG");
  }
  return {
    dataDir: path.resolve(env.DATA_DIR || "./data"),
    publicURL: publicURL.origin,
    tag,
    token: env.GITHUB_TOKEN,
    host: env.HOST || "0.0.0.0",
    port: integer(env.PORT, 8080, 1, 65535, "PORT"),
    // Both the candidate probe and production lobby use an OS-assigned port.
    maxDownloadBytes: 3 * 1024 ** 3,
    maxExtractBytes: 8 * 1024 ** 3,
    maxEntries: 150_000,
  };
}

export function lobbyURL(publicURL) {
  const url = new URL("/ws", publicURL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}
