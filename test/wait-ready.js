import { setTimeout as delay } from "node:timers/promises";

const url = new URL("/healthz", process.env.SMOKE_URL || "http://localhost:8080");
const deadline = Date.now() + 30 * 60_000;
while (Date.now() < deadline) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    await response.body?.cancel();
    if (response.ok) {
      console.log("Game and lobby are ready");
      process.exit(0);
    }
  } catch {
    // Initial download/build has no listening HTTP server yet.
  }
  await delay(2000);
}
throw new Error("Installation did not become ready within 30 minutes");
