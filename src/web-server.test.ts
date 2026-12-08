import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, isAllowedOrigin } from "./web-server.js";

test("isAllowedOrigin: permits loopback origins and rejects external origins", () => {
  assert.equal(isAllowedOrigin(undefined), true);
  assert.equal(isAllowedOrigin("http://localhost:5173"), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:3002"), true);
  assert.equal(isAllowedOrigin("http://[::1]:5173"), true);
  assert.equal(isAllowedOrigin("https://evil.example"), false);
  assert.equal(isAllowedOrigin("http://localhost.evil.example"), false);
  assert.equal(isAllowedOrigin("https://custom.local", "https://custom.local"), true);
});

test("web-server: blocks disallowed browser origins and non-JSON CSRF on mutating routes, validates profile", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omakase-web-"));
  const prevConfig = process.env["XDG_CONFIG_HOME"];
  process.env["XDG_CONFIG_HOME"] = root;
  const server = createApp().listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    if (prevConfig === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = prevConfig;
    await rm(root, { recursive: true, force: true });
  });

  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  // 1. Disallowed browser origin is rejected with 403 on mutating routes
  const evilPost = await fetch(`${base}/api/profile`, {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: JSON.stringify({ role: "pwned" }),
  });
  assert.equal(evilPost.status, 403);

  const evilDelete = await fetch(`${base}/api/skills/demo-skill`, {
    method: "DELETE",
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(evilDelete.status, 403);

  // 2. Non-JSON mutating body (simple form CSRF) is rejected with 415
  const formPost = await fetch(`${base}/api/profile`, {
    method: "POST",
    headers: { Origin: "http://localhost:5173", "Content-Type": "text/plain" },
    body: '{"role":"tester"}',
  });
  assert.equal(formPost.status, 415);

  // 3. Malformed profile payload is rejected with 400 (Zod validation)
  const badProfile = await fetch(`${base}/api/profile`, {
    method: "POST",
    headers: { Origin: "http://localhost:5173", "Content-Type": "application/json" },
    body: JSON.stringify({ languages: "not-an-array", unknownField: true }),
  });
  assert.equal(badProfile.status, 400);

  // 4. Valid loopback JSON request succeeds and persists validated profile
  const okProfile = await fetch(`${base}/api/profile`, {
    method: "POST",
    headers: { Origin: "http://localhost:5173", "Content-Type": "application/json" },
    body: JSON.stringify({ role: "backend engineer", languages: ["TypeScript"] }),
  });
  assert.equal(okProfile.status, 200);
  assert.equal(okProfile.headers.get("access-control-allow-origin"), "http://localhost:5173");
  const saved = (await okProfile.json()) as { role?: string; languages?: string[] };
  assert.equal(saved.role, "backend engineer");
  assert.deepEqual(saved.languages, ["TypeScript"]);
});
