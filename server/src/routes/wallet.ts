import { Router } from "express";
import {
  clearUserKey,
  getWallet,
  NoCredentialsError,
  readCredentialFile,
  resolveCredentials,
  setChoice,
  writeCredentialFile,
} from "../ai/index.js";
import { isMockMode } from "../env.js";
import { getPlan } from "../session.js";

export const walletRouter = Router();

/** Who pays for AI calls now, and whether the user has a key of their own saved. */
walletRouter.get("/credential-status", (_req, res) => {
  const hasOwnKey = Boolean(readCredentialFile()?.userKey);
  if (isMockMode()) {
    res.json({ mock: true, hasCredentials: true, source: "mock", hasOwnKey });
    return;
  }
  try {
    res.json({ mock: false, hasCredentials: true, source: resolveCredentials().source, hasOwnKey });
  } catch {
    res.json({ mock: false, hasCredentials: false, source: "none", hasOwnKey });
  }
});

walletRouter.get("/", async (_req, res) => {
  try {
    res.json(await getWallet());
  } catch (err) {
    const status = err instanceof NoCredentialsError ? 409 : 502;
    res.status(status).json({ error: { message: err instanceof Error ? err.message : "wallet request failed" } });
  }
});

/** Saves the user's own key and uses it from now on. */
walletRouter.post("/own-key", (req, res) => {
  const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
  const baseUrl = typeof req.body?.baseUrl === "string" ? req.body.baseUrl.trim() : "";
  if (!apiKey) {
    res.status(400).json({ error: { message: "apiKey is required" } });
    return;
  }
  writeCredentialFile({ userKey: apiKey, userBaseUrl: baseUrl || undefined });
  setChoice("own_key");
  res.json({ ok: true });
});

walletRouter.delete("/own-key", (_req, res) => {
  clearUserKey();
  setChoice("publik");
  res.json({ ok: true });
});

/** Switches between the publik account and a key of the user's own that is already saved. */
walletRouter.post("/choice", (req, res) => {
  const choice = req.body?.choice;
  if (choice !== "publik" && choice !== "own_key") {
    res.status(400).json({ error: { message: 'choice must be "publik" or "own_key"' } });
    return;
  }
  if (choice === "own_key" && !readCredentialFile()?.userKey) {
    res.status(409).json({ error: { message: "Add your own key first." } });
    return;
  }
  setChoice(choice);
  res.json({ ok: true });
});

/** Get a plan: opens publik's plan page inside the app and answers once it has closed. */
walletRouter.post("/plan", async (_req, res) => {
  try {
    const { openUrl } = await getPlan();
    res.json({ openUrl });
  } catch {
    res.status(502).json({ error: { message: "publik is not reachable. Check your connection." } });
  }
});
