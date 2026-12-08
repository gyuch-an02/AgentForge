#!/usr/bin/env node
import express from "express";
import cors from "cors";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { z } from "zod";

import * as listInstalled from "./tools/list-installed.js";
import * as installSkill from "./tools/install-skill.js";
import * as uninstallSkill from "./tools/uninstall-skill.js";
import * as updateSkill from "./tools/update-skill.js";
import * as doctor from "./tools/doctor.js";
import * as recommend from "./tools/recommend.js";
import * as setProfile from "./tools/set-profile.js";
import * as profileLib from "./profile.js";
import { load as loadCatalog } from "./catalog/cache.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Only allow loopback browser origins (localhost / 127.0.0.1 / [::1]) or
 * origins explicitly listed in OMAKASE_WEB_ORIGINS (comma-separated).
 */
export function isAllowedOrigin(origin: string | undefined, extraRaw = process.env["OMAKASE_WEB_ORIGINS"]): boolean {
  if (!origin) return true;
  const extras = new Set(
    String(extraRaw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (extras.has(origin)) return true;

  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function fail(res: express.Response, e: unknown): void {
  if (e instanceof z.ZodError) {
    res.status(400).json({ error: "Invalid request payload", details: e.issues });
    return;
  }
  const msg = e instanceof Error ? e.message : String(e);
  res.status(500).json({ error: msg });
}

export function createApp(): express.Express {
  const app = express();

  app.use(
    cors({
      origin(origin, cb) {
        if (isAllowedOrigin(origin)) {
          cb(null, true);
          return;
        }
        cb(null, false);
      },
    })
  );

  // Enforce Origin / Referer and JSON Content-Type on mutating API calls so a
  // malicious website visited in the user's browser cannot trigger skill
  // installs, deletes, or profile overwrites via cross-site requests.
  app.use("/api", (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin)) {
      res.status(403).json({ error: `Forbidden origin: ${origin}` });
      return;
    }
    const referer = req.headers.referer;
    if (!origin && referer) {
      let refOrigin: string | undefined;
      try {
        refOrigin = new URL(referer).origin;
      } catch {
        res.status(403).json({ error: "Forbidden referer" });
        return;
      }
      if (!isAllowedOrigin(refOrigin)) {
        res.status(403).json({ error: `Forbidden referer origin: ${refOrigin}` });
        return;
      }
    }
    const contentLength = Number(req.headers["content-length"] ?? 0);
    const hasBody = contentLength > 0 || Boolean(req.headers["transfer-encoding"]);
    if (hasBody && !req.is("application/json")) {
      res.status(415).json({ error: "Mutating API requests with a body must use Content-Type: application/json" });
      return;
    }
    next();
  });

  app.use(express.json());

  app.get("/api/catalog", async (_req, res) => {
    try { res.json(await loadCatalog()); } catch (e) { fail(res, e); }
  });

  app.get("/api/skills/installed", async (_req, res) => {
    try { res.json(await listInstalled.handle()); } catch (e) { fail(res, e); }
  });

  app.post("/api/skills/install", async (req, res) => {
    try {
      const args = installSkill.installSkillInput.parse(req.body);
      res.json(await installSkill.handle(args));
    } catch (e) { fail(res, e); }
  });

  app.delete("/api/skills/:id", async (req, res) => {
    try {
      const args = uninstallSkill.uninstallSkillInput.parse({ id: req.params["id"] });
      res.json(await uninstallSkill.handle(args));
    } catch (e) { fail(res, e); }
  });

  app.post("/api/skills/:id/update", async (req, res) => {
    try {
      const args = updateSkill.updateSkillInput.parse({ id: req.params["id"] });
      res.json(await updateSkill.handle(args));
    } catch (e) { fail(res, e); }
  });

  app.get("/api/skills/doctor", async (_req, res) => {
    try { res.json(await doctor.handle()); } catch (e) { fail(res, e); }
  });

  app.get("/api/recommend", async (req, res) => {
    try {
      const args = recommend.recommendInput.parse({
        context: req.query["context"] || undefined,
        limit: req.query["limit"] ? Number(req.query["limit"]) : undefined,
      });
      res.json(await recommend.handle(args));
    } catch (e) { fail(res, e); }
  });

  app.get("/api/profile", async (_req, res) => {
    try { res.json(await profileLib.load()); } catch (e) { fail(res, e); }
  });

  const webProfileSchema = setProfile.setProfileInput.strict();
  app.post("/api/profile", async (req, res) => {
    try {
      const validated = webProfileSchema.parse(req.body);
      await profileLib.save(validated);
      res.json(await profileLib.load());
    } catch (e) { fail(res, e); }
  });

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const webDist = join(__dirname, "../web/dist");
  if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get("/{*path}", (_req, res) => {
      res.sendFile(join(webDist, "index.html"));
    });
  }

  return app;
}

function isEntrypoint(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(script) === realpathSync(modulePath);
  } catch {
    return import.meta.url === pathToFileURL(script).href;
  }
}

if (isEntrypoint()) {
  const PORT = Number(process.env["PORT"] ?? 3002);
  // Loopback only by default: this dev server exposes install/uninstall (writes
  // under ~/.claude/skills/) with no auth, so it must not listen on all
  // interfaces. Set OMAKASE_WEB_HOST=0.0.0.0 to expose it deliberately.
  const HOST = process.env["OMAKASE_WEB_HOST"] ?? "127.0.0.1";
  const app = createApp();
  app.listen(PORT, HOST, () => {
    console.log(`Claude Omakase UI → http://${HOST}:${PORT}`);
  });
}
