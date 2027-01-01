// Sign in with publik, usage counting, and the publik account as one provider option.
// Adapted from publik's reference module (https://publikhq.com/sdk/publik.ts.md).
//
// Before any of the app's own pages or data: `await ensureSignedIn(ui)`. It
//   1. loads or provisions this computer's publik key (POST /api/v1/installs);
//   2. shows Sign in with publik until GET /api/v1/wallet says "claimed"; there is no other way past it;
//   3. uses the publik account for AI, unless the person already chose their own key;
//   4. starts usage counting: app_opened now, active_session every 30 minutes (POST /api/v1/telemetry).
// On a 402, `await offerPlan(ui, body)`: the plan page opens inside the app.
//
// Differences from the reference: the environment is read when it is needed (see env.ts), the key
// of a 0.1.2 install is carried over, somebody who already uses their own key keeps using it, the
// self-test's exit code says whether it passed, and there is no terminal UI.
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { arch, hostname, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { publikAppTokenEnv, publikDir, publikOrigin } from "../env.js";
import { readCredentialFile } from "./credentials.js";

export const APP_SLUG = "styleprint";
export const APP_VERSION = "0.1.3";
/** The app calls models, so the person's choice of who pays for them is stored next to the key. */
export const USES_AI = true;

export const defaultBaseUrl = () => `${publikOrigin()}/api/v1`;
const OS = ({ darwin: "macos", win32: "windows", linux: "linux" } as Record<string, string>)[platform()];

export type Choice = "publik" | "own_key";
export interface PublikCredential {
  key: string;
  base_url: string;
  install_id: string;
  claim_url: string | null;
  embed_url: string | null;
  choice?: Choice | null;
}
export interface Wallet {
  claim_state: "anonymous" | "claimed";
  claim_url: string | null;
  embed_url: string | null;
  account: { handle: string | null } | null;
  plan: { kind: "none" | "plan" | "pack"; label: string | null };
  balance_micros: number;
  top_up_url?: string | null;
  /** 0 to 100 of the plan's month left. */
  remaining_percent?: number | null;
  /** 0 to 100 of prepaid money left; null: never a top-up or a grant. */
  prepaid_remaining_percent?: number | null;
  /** The plans inside the app, once signed in. Its ticket lasts 30 minutes: never store it. */
  plan_embed_url?: string | null;
}
export type GateAction = "sign_in" | "retry" | "get_plan" | "connect" | "own_key";
export interface GateScreen {
  id: "sign_in" | "unreachable" | "choose";
  title: string;
  body: string;
  buttons: { action: GateAction; label: string }[];
}
/**
 * show(): draw the screen and resolve with the button pressed.
 * signIn(): show `url`, a publik page, inside the app. Resolve "done" when it reaches a path that
 * starts with /embed/done, and "closed" when the person closes it.
 */
export interface GateUI {
  show(screen: GateScreen): Promise<GateAction>;
  signIn(url: string): Promise<"done" | "closed">;
}

function appToken(): string {
  const env = publikAppTokenEnv();
  if (env) return env;
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    const file = join(dir, "publik-app-token.txt");
    if (existsSync(file)) return readFileSync(file, "utf8").trim();
    if (dirname(dir) === dir) return "";
  }
}

// ---------- the key of this computer ----------
export const credentialPath = () => join(publikDir(), "apps", `${APP_SLUG}.json`);

/**
 * Versions up to 0.1.2 kept the install key in ~/.styleprint/credential.json. It is carried over
 * once, when there is no file at the publik path yet; a key that publik later refuses leaves an
 * empty file there, so an old key never comes back. The old file is left as it was.
 */
function carryOverOldKey(): void {
  if (existsSync(credentialPath())) return;
  const old = readCredentialFile();
  if (!old?.installKey?.startsWith("pk_")) return;
  writeCredential({
    key: old.installKey,
    base_url: defaultBaseUrl(),
    install_id: old.installId ?? randomUUID(),
    claim_url: old.installClaimUrl ?? null,
    embed_url: null,
    choice: old.userKey ? "own_key" : null,
  });
}

export function readCredential(): PublikCredential | null {
  try {
    carryOverOldKey();
    const c = JSON.parse(readFileSync(credentialPath(), "utf8")) as PublikCredential;
    return typeof c.key === "string" && c.key.startsWith("pk_") ? c : null;
  } catch {
    return null;
  }
}

function writeCredential(c: PublikCredential | null): void {
  const file = credentialPath();
  mkdirSync(dirname(file), { recursive: true });
  // Written beside the file and moved into place, so a crash never leaves half a key.
  const fresh = `${file}.${process.pid}.tmp`;
  writeFileSync(fresh, JSON.stringify(c ?? {}, null, 2), { mode: 0o600 });
  chmodSync(fresh, 0o600);
  renameSync(fresh, file);
}

/** Who pays for the AI calls: the publik account, or the person's own key. */
export function setChoice(choice: Choice | null): void {
  const c = readCredential();
  if (c) writeCredential({ ...c, choice });
}

const isOffline = (e: unknown) => e instanceof TypeError || (e instanceof Error && /abort|timeout/i.test(e.name));
const UNREACHABLE = "publik is not reachable. Check your connection.";

/** POST /api/v1/installs: this computer's publik key. Throws a readable message. */
export async function provision(): Promise<PublikCredential> {
  const token = appToken();
  if (!token.startsWith("pat_")) throw new Error("This build has no publik app token. Ask the developer for a new build.");
  const prior = readCredential();
  let installId = prior?.install_id || randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${publikOrigin()}/api/v1/installs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        app_token: token,
        app_slug: APP_SLUG,
        app_version: APP_VERSION,
        os: OS ?? "linux",
        ...(arch() === "arm64" || arch() === "x64" ? { arch: arch() } : {}),
        device_name: hostname().slice(0, 120),
        install_id: installId,
        disclosure_version: 1,
        dialects: ["chat_completions"],
      }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    const key: string | null = body.key ?? (res.status === 200 ? prior?.key ?? null : null);
    if ((res.status === 201 || res.status === 200) && key) {
      const c: PublikCredential = {
        key,
        base_url: body.base_url ?? defaultBaseUrl(),
        install_id: body.install_id ?? installId,
        claim_url: body.claim_url ?? null,
        embed_url: body.embed_url ?? null,
        choice: prior?.choice ?? null,
      };
      writeCredential(c); // the key reaches disk before anything else sees it
      return c;
    }
    // A replay with no key on disk, or an install its owner revoked: once more, as a new install.
    if (res.status === 200 || body.error?.type === "install_revoked") {
      installId = randomUUID();
      continue;
    }
    throw new Error(body.error?.message ?? `publik could not set up this computer (${res.status}).`);
  }
  throw new Error("publik could not set up this computer.");
}

/**
 * GET /api/v1/wallet. 401: the key is gone (null wallet). An answer that is not JSON, such as a
 * web page from the host's attack protection, is not "signed out": null wallet, and the key stays.
 * Throws when publik is not reachable.
 */
export async function readWallet(key: string): Promise<{ status: number; wallet: Wallet | null; message: string | null }> {
  const res = await fetch(`${publikOrigin()}/api/v1/wallet`, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  });
  const b = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok || typeof b.claim_state !== "string") return { status: res.status, wallet: null, message: b.error?.message ?? null };
  return {
    status: res.status,
    message: null,
    wallet: {
      ...b,
      embed_url: b.embed_url ?? null,
      account: b.account ?? null,
      plan: b.plan ?? { kind: "none", label: null },
      balance_micros: b.balance_micros ?? 0,
    } as Wallet,
  };
}

// ---------- the gate ----------
/** The words of the gate. The same in every publik app. */
export function gateScreen(id: GateScreen["id"], w: Wallet | null = null, message?: string): GateScreen {
  if (id === "unreachable") {
    return { id, title: "Sign in with publik", body: message ?? UNREACHABLE, buttons: [{ action: "retry", label: "Retry" }] };
  }
  if (id === "sign_in") {
    return {
      id,
      title: "Sign in with publik",
      body: "This app uses your publik account. Click Sign in with publik and sign in here. No browser opens.",
      buttons: [{ action: "sign_in", label: "Sign in with publik" }],
    };
  }
  const who = w?.account?.handle ? `You are signed in as @${w.account.handle}.` : "You are signed in to publik.";
  if (!w || (w.plan.kind === "none" && w.balance_micros === 0)) {
    return {
      id,
      title: "Choose how to pay for AI",
      body: `${who} This app uses AI. Get a publik plan, or use your own key.`,
      buttons: [
        { action: "get_plan", label: "Get a plan" },
        { action: "own_key", label: "Use my own key" },
      ],
    };
  }
  const what = w.plan.kind === "plan" ? `Your plan: ${w.plan.label ?? "publik"}.` : "You have publik use ready.";
  return {
    id,
    title: "Connect your plan",
    body: `${who} ${what} Connect it to use AI in this app, or use your own key.`,
    buttons: [
      { action: "connect", label: "Connect your plan" },
      { action: "own_key", label: "Use my own key" },
    ],
  };
}

/** The gate (see the top of the file). Resolves once the person is signed in. */
export async function ensureSignedIn(ui: GateUI): Promise<{ key: string; wallet: Wallet; choice: Choice | null }> {
  if (process.env.PUBLIK_SELF_TEST) {
    const line = await selfTest();
    writeSync(1, `${line}\n`);
    process.exit(line.startsWith("publik self-test: ok") ? 0 : 1);
  }
  let refused = 0;
  for (;;) {
    const envKey = process.env.PUBLIK_API_KEY;
    let c: PublikCredential;
    let r: Awaited<ReturnType<typeof readWallet>>;
    try {
      c = envKey
        ? { key: envKey, base_url: defaultBaseUrl(), install_id: "", claim_url: null, embed_url: null }
        : readCredential() ?? (await provision());
      r = await readWallet(c.key);
    } catch (e) {
      await ui.show(gateScreen("unreachable", null, isOffline(e) ? undefined : String((e as Error).message)));
      continue;
    }
    if (r.status === 401 && !envKey && refused++ === 0) {
      writeCredential(null); // a revoked key: provision again, once before asking the person
      continue;
    }
    const w = r.wallet;
    if (!w) {
      await ui.show(gateScreen("unreachable", null, r.message ?? undefined));
      refused = 0;
      continue;
    }
    if (w.claim_state !== "claimed") {
      const action = await ui.show(gateScreen("sign_in", w));
      const claim = w.claim_url ?? c.claim_url;
      const embed = w.embed_url ?? c.embed_url ?? claim?.replace("/claim/", "/embed/claim/");
      // "done" or "closed": only GET /wallet says whether the person is signed in.
      if (action === "sign_in" && embed) await ui.signIn(embed);
      continue;
    }
    let choice: Choice | null = USES_AI ? readCredential()?.choice ?? null : null;
    if (USES_AI && !choice) {
      // No pay screen at start: the publik account is the choice, and the app offers a plan when
      // publik answers 402. Somebody who saved their own key before keeps using it.
      choice = readCredentialFile()?.userKey ? "own_key" : "publik";
      setChoice(choice);
    }
    startTelemetry();
    return { key: c.key, wallet: w, choice };
  }
}

/** Builder check, run by the BUILT app: PUBLIK_SELF_TEST=1 prints this line and exits. */
export async function selfTest(): Promise<string> {
  try {
    const r = await readWallet((await provision()).key);
    if (!r.wallet) throw new Error(r.message ?? `GET /wallet answered ${r.status}`);
    return `publik self-test: ok ${APP_SLUG} ${APP_VERSION}`;
  } catch (e) {
    return `publik self-test: failed: ${isOffline(e) ? UNREACHABLE : e instanceof Error ? e.message : String(e)}`;
  }
}

// ---------- usage counting ----------
let timer: ReturnType<typeof setInterval> | null = null;
let installIdOnce: string | null = null;

/** DO_NOT_TRACK, PUBLIK_TELEMETRY=0, or "usage": false in publik's consent.json turn it off. */
function usageOff(): boolean {
  const dnt = (process.env.DO_NOT_TRACK ?? "").trim().toLowerCase();
  if (dnt !== "" && dnt !== "0" && dnt !== "false") return true;
  if (["0", "false", "off"].includes((process.env.PUBLIK_TELEMETRY ?? "").trim().toLowerCase())) return true;
  try {
    return JSON.parse(readFileSync(join(publikDir(), "consent.json"), "utf8")).usage === false;
  } catch {
    return false;
  }
}

/** One random UUID per computer account, shared by every publik app, in <publik dir>/telemetry.json. */
function telemetryInstallId(): string {
  const file = join(publikDir(), "telemetry.json");
  const saved = () => {
    try {
      const id = String(JSON.parse(readFileSync(file, "utf8")).install_id).toLowerCase();
      return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  };
  if ((installIdOnce ??= saved())) return installIdOnce;
  const fresh = randomUUID(); // if the file cannot be saved, this ID lasts for this run only
  try {
    mkdirSync(publikDir(), { recursive: true, mode: 0o700 });
    const created = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    writeFileSync(file, `${JSON.stringify({ install_id: fresh, created_at: created })}\n`, { flag: "wx", mode: 0o600 });
    return (installIdOnce = fresh);
  } catch {
    return (installIdOnce = saved() ?? fresh); // another publik app saved its ID first
  }
}

async function sendEvent(event: "app_opened" | "active_session"): Promise<void> {
  const say = (result: unknown) => {
    if (process.env.PUBLIK_TELEMETRY_DEBUG === "1") process.stderr.write(`publik-telemetry: ${event} -> ${result}\n`);
  };
  try {
    if (!OS) return;
    if (usageOff()) return say("off (opt-out)");
    const key = process.env.PUBLIK_API_KEY || readCredential()?.key;
    const res = await fetch(`${publikOrigin()}/api/v1/telemetry`, {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
      headers: { "content-type": "application/json", ...(key?.startsWith("pk_") ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        v: 1,
        app: APP_SLUG,
        install_id: telemetryInstallId(),
        event,
        app_version: APP_VERSION,
        os: OS,
        ...(arch() === "arm64" || arch() === "x64" ? { arch: arch() } : {}),
      }),
    });
    say(res.status);
  } catch (e) {
    say(e instanceof Error ? e.name : "error");
  }
}

/** Called by ensureSignedIn(). app_opened now, active_session every 30 minutes; never fails the app, never blocks. */
function startTelemetry(): void {
  if (timer) return;
  const s = Number(process.env.PUBLIK_TELEMETRY_INTERVAL_SECONDS); // tests only
  timer = setInterval(() => void sendEvent("active_session"), (s >= 1 && s <= 86_400 ? s : 1_800) * 1000);
  timer.unref?.();
  void sendEvent("app_opened");
}

/** Tests only: the next ensureSignedIn() counts as a new start of the app. */
export function resetUsageForTests(): void {
  if (timer) clearInterval(timer);
  timer = null;
  installIdOnce = null;
}

// ---------- a plan, after a 402 ----------
/** A publik page whose path starts with `path`, else null: never a page off publik. */
export function publikPage(url: unknown, path: string): string | null {
  try {
    const u = new URL(String(url));
    return u.origin === new URL(publikOrigin()).origin && !u.username && u.pathname.startsWith(path) ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * The page to show inside the app, from a 402's `error` or GET /wallet: the plans once signed in,
 * else the sign-in, which offers the plans too. Read it fresh, never from storage.
 */
export function insideUrlOf(e: { plan_embed_url?: unknown; embed_url?: unknown } | null | undefined): string | null {
  return publikPage(e?.plan_embed_url, "/embed/plan/") ?? publikPage(e?.embed_url, "/embed/claim/");
}

/**
 * Get a plan: shows the plan page inside the app, then reads GET /wallet again and makes the
 * publik account the one that pays. `openUrl` is a page for the browser, only when publik gives
 * no page to show inside the app.
 */
export async function offerPlan(ui: Pick<GateUI, "signIn">): Promise<{ wallet: Wallet | null; openUrl: string | null }> {
  const key = process.env.PUBLIK_API_KEY || readCredential()?.key || "";
  const wallet = () => readWallet(key).then((r) => r.wallet);
  const before = await wallet();
  const inside = insideUrlOf(before);
  setChoice("publik");
  if (!inside) return { wallet: before, openUrl: publikPage(before?.top_up_url, "/") ?? `${publikOrigin()}/wallet` };
  await ui.signIn(inside);
  return { wallet: await wallet().catch(() => null), openUrl: null };
}
