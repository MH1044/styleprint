import os from "node:os";
import path from "node:path";
import fs from "node:fs";

// Every path and flag here is read live from process.env rather than frozen
// at import time, so tests can redirect STYLEPRINT_HOME / toggle STYLEPRINT_MOCK
// per-case without worrying about ESM import hoisting order.

export function styleprintHome(): string {
  return process.env.STYLEPRINT_HOME ?? path.join(os.homedir(), ".styleprint");
}
export function corpusDir(): string {
  return path.join(styleprintHome(), "corpus");
}
export function documentsDir(): string {
  return path.join(styleprintHome(), "documents");
}
export function dbPath(): string {
  return path.join(styleprintHome(), "styleprint.sqlite");
}
export function credentialFilePath(): string {
  return path.join(styleprintHome(), "credential.json");
}

export function ensureDirs(): void {
  for (const dir of [styleprintHome(), corpusDir(), documentsDir()]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

export const PORT = Number(process.env.PORT ?? 3001);

/**
 * Interface to listen on. The desktop app sets 127.0.0.1 so a user's corpus
 * and publik balance are never reachable from the local network; unset means
 * Node's default (all interfaces), which `npm run dev`'s Vite proxy relies on.
 */
export function listenHost(): string | undefined {
  return process.env.STYLEPRINT_HOST || undefined;
}
/** Set by the desktop shell so it can tell its own server apart from anything else on the port. */
export function instanceId(): string | null {
  return process.env.STYLEPRINT_INSTANCE || null;
}

export function isMockMode(): boolean {
  return process.env.STYLEPRINT_MOCK === "1";
}
/**
 * Where publik is. PUBLIK_ORIGIN exists for the tests, which run against a stand-in on this
 * computer (scripts/fake-publik.mjs); any other address is ignored.
 */
export function publikOrigin(): string {
  return localPublikOrigin() ?? "https://publikhq.com";
}
function localPublikOrigin(): string | null {
  const value = process.env.PUBLIK_ORIGIN;
  return value && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(value) ? value : null;
}
/**
 * publik's own folder, shared by every publik app: ~/Library/Application Support/publik,
 * %LOCALAPPDATA%\publik or ~/.config/publik. With a stand-in for publik it is a folder of the
 * data folder instead, so a test can never touch the real key of this computer.
 */
export function publikDir(): string {
  if (localPublikOrigin()) return path.join(styleprintHome(), "publik-test");
  const base =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : process.platform === "win32"
        ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local")
        : process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");
  return path.join(base, "publik");
}
/** Overrides the address of the AI calls made with a publik key. Signing in never uses it. */
export function publikApiBaseUrl(): string | null {
  return process.env.PUBLIK_API_BASE_URL || null;
}
export function publikApiKey(): string | null {
  return process.env.PUBLIK_API_KEY || null;
}
/** Overrides reading publik-app-token.txt off disk. */
export function publikAppTokenEnv(): string | null {
  return process.env.PUBLIK_APP_TOKEN?.trim() || null;
}
/** Set by the desktop shell: it shows publik's pages in a window of its own (see shell.ts). */
export function hasDesktopShell(): boolean {
  return process.env.STYLEPRINT_SHELL === "1";
}
