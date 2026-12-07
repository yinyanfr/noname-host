import path from "node:path";
import { realpath, stat, readFile, readdir } from "node:fs/promises";

export function publicPath(input) {
  // .pnpm is deliberately public: upstream imports compiled browser modules from it.
  // No other dotfiles are needed by the release.
  if (typeof input !== "string" || input.includes("\\") || input.includes("\0")) {
    throw new Error("Invalid public path");
  }
  const parts = input.replace(/^\/+/, "").split("/");
  if (
    parts.some(
      (part, index) =>
        part === ".." ||
        part === "." ||
        (part.startsWith(".") && !(part === ".pnpm" && parts[index - 1] === "node_modules")),
    )
  ) {
    throw new Error("Private or unsafe public path");
  }
  return parts.join("/");
}

export async function resolvePublic(root, input) {
  const relative = publicPath(input);
  const filename = await realpath(path.join(root, relative));
  if (filename !== root && !filename.startsWith(`${root}${path.sep}`)) {
    throw new Error("Path escapes public root");
  }
  return filename;
}

export const readRoutes = new Set(["/checkFile", "/getFileList", "/readFile", "/readFileAsText"]);
export const writeRoutes = new Set(["/createDir", "/removeDir", "/writeFile", "/removeFile"]);

export async function fileAPI(root, url) {
  const input = url.searchParams.get(url.pathname === "/getFileList" ? "dir" : "fileName");
  if (input === null) throw new Error("Missing public path");
  let file;
  try {
    file = await resolvePublic(root, input);
  } catch (error) {
    if (error.code === "ENOENT" && url.pathname === "/checkFile") return null;
    throw error;
  }
  const info = await stat(file);
  if (url.pathname === "/checkFile") {
    return info.isFile() ? "file" : info.isDirectory() ? "directory" : null;
  }
  if (url.pathname === "/getFileList") {
    if (!info.isDirectory()) throw new Error("Not a directory");
    const entries = await readdir(file, { withFileTypes: true });
    const result = { folders: [], files: [] };
    for (const entry of entries) {
      try {
        publicPath(`${input.replace(/\/$/, "")}/${entry.name}`);
      } catch {
        continue;
      }
      if (entry.isDirectory()) result.folders.push(entry.name);
      if (entry.isFile()) result.files.push(entry.name);
    }
    return result;
  }
  if (!info.isFile() || info.size > 32 * 1024 ** 2) throw new Error("File exceeds API read limit");
  const data = await readFile(file);
  return data.toString(url.pathname === "/readFile" ? "base64" : "utf8");
}
