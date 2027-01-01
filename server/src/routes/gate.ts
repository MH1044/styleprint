import { Router, raw, type RequestHandler, type Response } from "express";
import { PublikPaymentError } from "@styleprint/shared";
import { readCredential } from "../ai/index.js";
import { publikApiKey, publikOrigin } from "../env.js";
import { endView, isOpen, press, startGate, state } from "../session.js";

/**
 * Only the app's own pages may call the API. Any web page the user has open
 * can reach 127.0.0.1; the browser says where a call comes from.
 */
export const onlyOwnPages: RequestHandler = (req, res, next) => {
  const site = req.get("sec-fetch-site");
  const origin = req.get("origin");
  const own = site ? site === "same-origin" || site === "none" : !origin || origin === `${req.protocol}://${req.get("host")}`;
  if (own) next();
  else res.status(403).json({ error: { type: "other_site", message: "Only Styleprint's own pages can use this address." } });
};

/** Everything but the gate itself and the bug report: closed until publik says this computer is signed in. */
export const requireSignedIn: RequestHandler = (_req, res, next) => {
  if (isOpen()) next();
  else res.status(403).json({ error: { type: "sign_in_required", message: "Sign in with publik to use Styleprint." } });
};

export const gateRouter = Router();

gateRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

gateRouter.get("/", (_req, res) => {
  startGate();
  res.json(state());
});

gateRouter.post("/press", (req, res) => {
  press(req.body?.action);
  res.json(state());
});

/** Run from source in a browser, the page shows publik's page itself and says when it has closed. */
gateRouter.post("/view-ended", (req, res) => {
  if (state().viewIn === "page") endView(req.body?.id, req.body?.result === "done" ? "done" : "closed");
  res.json(state());
});

/**
 * Report a Bug: passes the report on to publik, with this computer's publik
 * key when there is one, which the page never sees. It works before the
 * sign-in too, so somebody who can't sign in can say so.
 */
export const bugReport: RequestHandler[] = [
  raw({ type: "multipart/form-data", limit: "5mb" }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body)) {
      res.status(400).json({ ok: false });
      return;
    }
    const key = publikApiKey() ?? readCredential()?.key;
    try {
      const answer = await fetch(`${publikOrigin()}/api/report`, {
        method: "POST",
        headers: { "content-type": req.get("content-type")!, ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: new Uint8Array(req.body),
        signal: AbortSignal.timeout(60_000),
      });
      const body = (await answer.json()) as { ok?: unknown; error?: unknown };
      res.json({ ok: body.ok === true, ...(typeof body.error === "string" ? { error: body.error } : {}) });
    } catch {
      res.json({ ok: false }); // offline, or an answer that is not publik's: the page keeps the text
    }
  },
];

/** An AI call that failed: a 402 keeps what publik said about paying; anything else is a 502. */
export function sendAiError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof PublikPaymentError) {
    res.status(402).json({ error: { message: err.message, top_up_url: err.topUpUrl, ...err.details } });
    return;
  }
  res.status(502).json({ error: { message: err instanceof Error ? err.message : fallback } });
}
