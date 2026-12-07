import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createServer } = require(process.argv[2]);
const server = createServer({ port: Number(process.argv[3]) });
let stopping = false;

async function stop() {
  if (stopping) return;
  stopping = true;
  const timer = setTimeout(() => process.exit(1), 4000);
  timer.unref();
  await server.stop();
  process.exit(0);
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("disconnect", stop);

try {
  await server.start();
  process.send?.({ ready: true });
} catch {
  // Do not forward errors that could contain upstream URLs or credentials.
  process.exit(1);
}
