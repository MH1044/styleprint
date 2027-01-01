import express, { type Express, type RequestHandler } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { profilesRouter } from "./routes/profiles.js";
import { ingestRouter } from "./routes/ingest.js";
import { documentsRouter } from "./routes/documents.js";
import { wizardRouter } from "./routes/wizard.js";
import { exportRouter } from "./routes/export.js";
import { walletRouter } from "./routes/wallet.js";
import { bugReport, gateRouter, onlyOwnPages, requireSignedIn } from "./routes/gate.js";
import { hasDesktopShell, instanceId, publikOrigin } from "./env.js";
import { isOpen } from "./session.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the built web frontend to serve as static files. Used by the
 * desktop (Tauri) build, which has no separate Vite dev server to point
 * at — the native window loads this same Express server. Tries the
 * source-tree layout first (../../web/dist from server/src), then a
 * packaged layout (./web next to the server bundle).
 */
function resolveWebDistDir(): string | null {
  const override = process.env.WEB_DIST_DIR;
  const candidates = [override, path.resolve(__dirname, "../../web/dist"), path.resolve(__dirname, "web")].filter(
    (p): p is string => Boolean(p)
  );
  for (const dir of candidates) {
    if (["index.html", "gate.html"].every((page) => fs.existsSync(path.join(dir, page)))) return dir;
  }
  return null;
}

/**
 * What the pages may load and talk to: this server only. Run from source in a
 * browser there is no app window to show publik's sign-in in, so there the
 * page loads publik's own embed.js and shows it in a frame.
 */
function contentSecurityPolicy(): string {
  const publik = hasDesktopShell() ? "" : ` ${publikOrigin()}`;
  return [
    "default-src 'self'",
    `script-src 'self'${publik}`,
    "style-src 'self' 'unsafe-inline'", // the editor adds its own style element
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    `frame-src ${publik.trim() || "'none'"}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * Before the sign-in, every address serves the gate's page, and the only
 * files are the ones that page itself loads; the app's own code is refused.
 */
function gatePages(webDistDir: string): RequestHandler {
  const page = path.join(webDistDir, "gate.html");
  const files = new Set([...fs.readFileSync(page, "utf8").matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]));
  return (req, res, next) => {
    if (isOpen() || files.has(req.path)) return next();
    if (req.path.startsWith("/assets/")) {
      res.status(403).type("text/plain").send("Sign in with publik to use Styleprint.");
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(page, { cacheControl: false });
  };
}

export function createApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", contentSecurityPolicy());
    next();
  });
  app.use(express.json({ limit: "10mb" }));

  app.get("/health", (_req, res) => {
    const instance = instanceId();
    res.json(instance ? { ok: true, instance } : { ok: true });
  });

  app.use("/api", onlyOwnPages);
  app.use("/api/gate", gateRouter);
  app.post("/api/bug-report", ...bugReport);
  app.use("/api", requireSignedIn);

  app.use("/api/profiles", profilesRouter);
  app.use("/api/ingest", ingestRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/wizard", wizardRouter);
  app.use("/api/export", exportRouter);
  app.use("/api/wallet", walletRouter);

  const webDistDir = resolveWebDistDir();
  if (webDistDir) {
    app.use(gatePages(webDistDir));
    app.use(express.static(webDistDir));
    // SPA fallback: any non-API, non-file route serves index.html.
    app.get(/^\/(?!api|health).*/, (_req, res) => {
      res.sendFile(path.join(webDistDir, "index.html"));
    });
  }

  return app;
}
