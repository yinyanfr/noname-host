import test from "node:test";
import assert from "node:assert/strict";
import { readConfig, lobbyURL } from "../src/config.js";
import { patchHTML } from "../src/adapters/index.js";
import { html } from "./helpers.js";
import { trustedURL } from "../src/updater/github.js";

test("public origin and ports are validated without trusting Host", () => {
  assert.equal(lobbyURL("https://game.example.com"), "wss://game.example.com/ws");
  assert.equal(lobbyURL(readConfig({}).publicURL), "ws://localhost:8080/ws");
  for (const PUBLIC_URL of [
    "http://example.com",
    "https://example.com/game",
    "https://user:secret@example.com",
    "file:///a",
    "https://example.com/?secret=x",
  ])
    assert.throws(() => readConfig({ PUBLIC_URL }));
  for (const PORT of ["x", "0", "65536", "3.5"]) assert.throws(() => readConfig({ PORT }));
  assert.throws(() => readConfig({ RELEASE_TAG: "../main" }));
});

test("adaptation is idempotent and preserves the upstream worker", () => {
  const patched = patchHTML(html);
  assert.equal(patchHTML(patched), patched);
  assert.ok(patched.indexOf('src="/host/client.js"') < patched.indexOf('src="./noname/entry.js"'));
  assert.ok(patched.includes("service-worker.js"));
  assert.throws(() => patchHTML("<head></head>"));
  assert.throws(() => patchHTML(html + '<link rel="manifest" href="/other">'));
  assert.throws(() => patchHTML(patched.replace('src="/host/client.js"', "")));
  const bare =
    html.replace(
      '"noname":"/noname.js"',
      '"noname":"/noname.js","vue":"/node_modules/.pnpm/vue/module.js"',
    ) + '<script type="module" src="vue"></script>';
  assert.ok(patchHTML(bare).includes('src="/node_modules/.pnpm/vue/module.js"'));
  assert.throws(() => patchHTML(html + '<script type="module" src="unmapped"></script>'));
});

test("upstream URLs cannot redirect to local services or leak credentials", () => {
  for (const url of [
    "http://github.com/file",
    "https://github.com.evil.test/file",
    "https://localhost/file",
    "https://user:secret@github.com/file",
    "https://github.com:444/file",
  ])
    assert.throws(() => trustedURL(url));
  assert.equal(trustedURL("https://release-assets.githubusercontent.com/file").protocol, "https:");
});
