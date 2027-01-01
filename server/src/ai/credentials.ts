import fs from "node:fs";
import { credentialFilePath, ensureDirs } from "../env.js";

/**
 * ~/.styleprint/credential.json. It holds the user's own key. Versions up to
 * 0.1.2 also kept the publik install key here; publik.ts carries that one over
 * and nothing writes these fields any more.
 */
export interface CredentialFile {
  installKey?: string;
  installId?: string;
  installClaimUrl?: string | null;
  /** User's own OpenAI-compatible key, always available as an override. */
  userKey?: string;
  userBaseUrl?: string;
}

export function readCredentialFile(): CredentialFile | null {
  try {
    const raw = fs.readFileSync(credentialFilePath(), "utf8");
    return JSON.parse(raw) as CredentialFile;
  } catch {
    return null;
  }
}

export function writeCredentialFile(patch: Partial<CredentialFile>): CredentialFile {
  ensureDirs();
  const current = readCredentialFile() ?? {};
  const next = { ...current, ...patch };
  fs.writeFileSync(credentialFilePath(), JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

export function clearUserKey(): void {
  const current = readCredentialFile() ?? {};
  delete current.userKey;
  delete current.userBaseUrl;
  ensureDirs();
  fs.writeFileSync(credentialFilePath(), JSON.stringify(current, null, 2), { mode: 0o600 });
}
