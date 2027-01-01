import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFakePublik, withoutPublik, type FakePublik } from "../../scripts/fake-publik.mjs";
import { createApp } from "../src/app.js";
import { clearUserKey, readCredential, readCredentialFile, resolveCredentials, setChoice, writeCredentialFile } from "../src/ai/index.js";
import { credentialPath, publikPage, resetUsageForTests } from "../src/ai/publik.js";
import { closeDb } from "../src/db/client.js";
import { publikDir, publikOrigin } from "../src/env.js";
import { resetSessionForTests, type SessionState } from "../src/session.js";

const ORIGINAL_ENV = { ...process.env };
let home: string;
let fake: FakePublik;
let server: Server;
let base: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "styleprint-gate-"));
  const webDist = path.join(home, "web");
  fs.mkdirSync(path.join(webDist, "assets"), { recursive: true });
  fs.writeFileSync(path.join(webDist, "index.html"), '<div id="root"></div><script src="/assets/app.js"></script>');
  fs.writeFileSync(path.join(webDist, "gate.html"), '<p>the gate</p><script src="/assets/gate.js"></script>');
  fs.writeFileSync(path.join(webDist, "assets", "app.js"), "the app's own code");
  fs.writeFileSync(path.join(webDist, "assets", "gate.js"), "the gate's code");

  fake = await startFakePublik();
  process.env = {
    ...withoutPublik(ORIGINAL_ENV),
    ...fake.env,
    STYLEPRINT_HOME: path.join(home, "data"),
    LOCALAPPDATA: path.join(home, "local"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    HOME: home,
    WEB_DIST_DIR: webDist,
  };
  delete process.env.STYLEPRINT_MOCK;
  resetSessionForTests();
  resetUsageForTests();
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  resetUsageForTests();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fake.close();
  closeDb();
  process.env = { ...ORIGINAL_ENV };
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const post = (at: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(base + at, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

async function until<T>(read: () => Promise<T> | T, good: (value: T) => unknown, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await read();
    if (good(value)) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const session = async () => (await (await fetch(`${base}/api/gate`)).json()) as SessionState;
const untilScreen = (id: string) => until(session, (s) => s.screen?.id === id, `the ${id} screen`);
const untilOpen = () => until(session, (s) => s.open, "the app to open");

describe("the gate, enforced by the server", () => {
  it("serves no page, file or data of the app before the sign-in, and everything after it", async () => {
    for (const at of ["/api/profiles", "/api/documents/x", "/api/ingest/x/samples", "/api/export/x/md", "/api/wizard/x/queue", "/api/wallet"]) {
      const res = await fetch(base + at);
      expect(res.status, at).toBe(403);
      expect(((await res.json()) as { error: { type: string } }).error.type, at).toBe("sign_in_required");
    }
    expect((await post("/api/wallet/own-key", { apiKey: "sk-x" })).status).toBe(403);
    for (const at of ["/", "/index.html", "/gate.html", "/anything"]) {
      const res = await fetch(base + at);
      expect(await res.text(), at).toContain("the gate");
      expect(res.headers.get("cache-control"), at).toBe("no-store");
    }
    expect((await fetch(`${base}/assets/app.js`)).status).toBe(403);
    expect(await (await fetch(`${base}/%61ssets/app.js`)).text()).not.toContain("own code");
    expect(await (await fetch(`${base}/assets/../assets/app.js`)).text()).not.toContain("own code");
    expect(await (await fetch(`${base}/assets/gate.js`)).text()).toBe("the gate's code");
    expect((await fetch(`${base}/health`)).status).toBe(200);

    fake.state.claimed = true;
    await untilOpen();
    expect(await (await fetch(`${base}/api/profiles`)).json()).toEqual([]);
    expect(await (await fetch(`${base}/`)).text()).toContain('id="root"');
    expect((await fetch(`${base}/assets/app.js`)).status).toBe(200);
  });

  it("does not ask publik anything until a page asks for the gate", async () => {
    await fetch(`${base}/health`);
    await fetch(`${base}/`);
    expect(fake.state.installs).toEqual([]);
    await untilScreen("sign_in");
    expect(fake.state.installs).toHaveLength(1);
  });

  it("opens only when the wallet says claimed, not when a page says the sign-in is done", async () => {
    await untilScreen("sign_in");
    await post("/api/gate/press", { action: "sign_in" });
    const { view, viewIn } = await until(session, (s) => s.view, "publik's page");
    expect(view!.url.startsWith(`${fake.origin}/embed/claim/`)).toBe(true);
    expect(viewIn).toBe("page");

    await post("/api/gate/view-ended", { id: view!.id, result: "done" });
    expect((await untilScreen("sign_in")).open).toBe(false);
    expect((await fetch(`${base}/api/profiles`)).status).toBe(403);

    await post("/api/gate/press", { action: "sign_in" });
    const again = await until(session, (s) => s.view, "publik's page again");
    fake.state.claimed = true;
    await post("/api/gate/view-ended", { id: again.view!.id, result: "closed" });
    await untilOpen();
  });

  it("does not open for a button or setting the gate does not have", async () => {
    await untilScreen("sign_in");
    for (const action of ["own_key", "connect", "open", null]) await post("/api/gate/press", { action });
    process.env.STYLEPRINT_MOCK = "1";
    expect((await session()).open).toBe(false);
    expect((await fetch(`${base}/api/profiles`)).status).toBe(403);
  });

  it("says publik is not reachable, and looks again on Retry", async () => {
    fake.state.claimed = true;
    fake.state.refuse["/api/v1/installs"] = "drop";
    const { screen } = await untilScreen("unreachable");
    expect(screen!.body).toBe("publik is not reachable. Check your connection.");
    expect(screen!.buttons).toEqual([{ action: "retry", label: "Retry" }]);
    fake.state.refuse = {};
    await post("/api/gate/press", { action: "retry" });
    await untilOpen();
  });

  it("stays shut on a later start while publik is not reachable, and keeps the key", async () => {
    fake.state.claimed = true;
    await untilOpen();
    const key = readCredential()!.key;
    resetSessionForTests();
    fake.state.refuse["/api/v1/wallet"] = { status: 403, body: "<html>checking your browser</html>" };
    await untilScreen("unreachable");
    expect((await fetch(`${base}/api/profiles`)).status).toBe(403);
    expect(readCredential()!.key).toBe(key);
  });

  it("sets this computer up again when publik no longer knows its key", async () => {
    fake.state.claimed = true;
    await untilOpen();
    const key = readCredential()!.key;
    fake.state.keys.clear();
    resetSessionForTests();
    await untilOpen();
    expect(readCredential()!.key).not.toBe(key);
  });

  it("does not ask for a new key again and again when publik refuses each one", async () => {
    fake.state.refuse["/api/v1/wallet"] = { status: 401, body: { error: { message: "This key is not valid." } } };
    const { screen } = await untilScreen("unreachable");
    expect(screen!.body).toBe("This key is not valid.");
    expect(fake.state.installs).toHaveLength(2);
  });

  it("says so when the build has no app token", async () => {
    process.env.PUBLIK_APP_TOKEN = "not-a-token";
    const { screen } = await untilScreen("unreachable");
    expect(screen!.body).toContain("no publik app token");
  });

  it("refuses calls that come from another site's page", async () => {
    fake.state.claimed = true;
    await untilOpen();
    for (const headers of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://elsewhere.example" }]) {
      const res = await fetch(`${base}/api/profiles`, { headers });
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect((await fetch(`${base}/api/profiles`, { headers: { "sec-fetch-site": "same-origin", origin: base } })).status).toBe(200);
  });

  it("lets pages load only from this server, plus publik when there is no app window", async () => {
    const csp = async () => (await fetch(`${base}/`)).headers.get("content-security-policy")!;
    expect(await csp()).toContain(`frame-src ${fake.origin}`);
    process.env.STYLEPRINT_SHELL = "1";
    expect(await csp()).toContain("script-src 'self';");
    expect(await csp()).toContain("frame-src 'none'");
  });
});

describe("where publik is", () => {
  it("is publikhq.com unless the address is on this computer", () => {
    for (const value of ["https://evil.example", "http://127.0.0.1.evil.example", "http://127.0.0.1:1@evil.example", "https://publikhq.com.evil.example", ""]) {
      process.env.PUBLIK_ORIGIN = value;
      expect(publikOrigin()).toBe("https://publikhq.com");
    }
  });

  it("keeps a stand-in away from the real key of this computer", () => {
    expect(publikDir()).toBe(path.join(home, "data", "publik-test"));
    delete process.env.PUBLIK_ORIGIN;
    expect(publikDir().startsWith(home)).toBe(true);
    expect(publikDir()).not.toContain("publik-test");
    expect(credentialPath().endsWith(path.join("publik", "apps", "styleprint.json"))).toBe(true);
  });

  it("shows only publik's own pages inside the app", () => {
    expect(publikPage(`${fake.origin}/embed/claim/a`, "/embed/")).toBe(`${fake.origin}/embed/claim/a`);
    for (const url of ["https://evil.example/embed/claim/a", `${fake.origin}/wallet`, `${fake.origin.replace("//", "//me@")}/embed/a`, "javascript:alert(1)", null]) {
      expect(publikPage(url, "/embed/")).toBeNull();
    }
  });
});

describe("people who already had the app", () => {
  it("carries the key of 0.1.2 over and leaves the old file as it was", async () => {
    fake.state.claimed = true;
    fake.state.keys.set("pk_old", "4b3e9c1e-0000-4000-8000-000000000000");
    writeCredentialFile({ installKey: "pk_old", installId: "4b3e9c1e-0000-4000-8000-000000000000" });
    const before = fs.readFileSync(path.join(home, "data", "credential.json"), "utf8");
    await untilOpen();
    expect(fake.state.installs).toEqual([]);
    expect(readCredential()).toMatchObject({ key: "pk_old", install_id: "4b3e9c1e-0000-4000-8000-000000000000", choice: "publik" });
    expect(fs.readFileSync(path.join(home, "data", "credential.json"), "utf8")).toBe(before);
  });

  it("does not bring an old key back after publik refused it", async () => {
    fake.state.claimed = true;
    writeCredentialFile({ installKey: "pk_old", installId: "4b3e9c1e-0000-4000-8000-000000000000" });
    await untilOpen();
    expect(readCredential()!.key).not.toBe("pk_old");
  });

  it("keeps using an own key that was saved before", async () => {
    fake.state.claimed = true;
    writeCredentialFile({ userKey: "sk-mine", userBaseUrl: "http://127.0.0.1:1/v1" });
    await untilOpen();
    expect(resolveCredentials()).toMatchObject({ source: "own-key", apiKey: "sk-mine", baseURL: "http://127.0.0.1:1/v1" });
  });
});

describe("who pays", () => {
  beforeEach(async () => {
    fake.state.claimed = true;
    await untilOpen();
  });

  it("switches between the publik account and an own key, and asks instead of charging publik when it is gone", async () => {
    expect(resolveCredentials().source).toBe("install-file");
    expect((await post("/api/wallet/choice", { choice: "own_key" })).status).toBe(409);
    await post("/api/wallet/own-key", { apiKey: "sk-mine" });
    expect(resolveCredentials()).toMatchObject({ source: "own-key", baseURL: `${fake.origin}/api/v1` });
    await post("/api/wallet/choice", { choice: "publik" });
    expect(resolveCredentials().source).toBe("install-file");
    expect(readCredentialFile()!.userKey).toBe("sk-mine");

    setChoice("own_key");
    clearUserKey();
    expect(() => resolveCredentials()).toThrow("No key to use for AI calls");
    await fetch(`${base}/api/wallet/own-key`, { method: "DELETE" });
    expect(resolveCredentials().source).toBe("install-file");
  });

  it("passes a 402 on with its reason, and Get a plan opens the plans inside the app", async () => {
    const profile = (await (await post("/api/profiles", { name: "Mine" })).json()) as { id: string };
    const paragraph = "I fixed the sink myself on a Sunday, which nobody believed. ".repeat(20);
    expect((await post(`/api/ingest/${profile.id}/paste`, { title: "One", text: paragraph, tag: "essay" })).ok).toBe(true);
    const refused = await post(`/api/profiles/${profile.id}/build-style`);
    expect(refused.status).toBe(402);
    expect(((await refused.json()) as { error: unknown }).error).toEqual({
      message: "You have no publik use left.",
      top_up_url: `${fake.origin}/wallet`,
      source: "publik",
      why: "Styleprint pays an AI model for each paragraph it rewrites.",
      features: ["Style card", "Rewriting"],
    });

    const plan = post("/api/wallet/plan");
    const { view } = await until(session, (s) => s.view, "the plans");
    expect(view!.url.startsWith(`${fake.origin}/embed/plan/`)).toBe(true);
    fake.state.plan = { kind: "plan", label: "Basic" };
    await post("/api/gate/view-ended", { id: view!.id, result: "done" });
    expect(await (await plan).json()).toEqual({ openUrl: null });
    expect((await post(`/api/profiles/${profile.id}/build-style`)).status).toBe(200);
    expect(await (await fetch(`${base}/api/wallet`)).json()).toEqual({
      source: "publik",
      handle: "tester",
      planLabel: "Basic",
      planPercentLeft: 72,
      creditPercentLeft: null,
    });
  });
});

describe("usage counting", () => {
  it("counts a start after the sign-in and not before, then use while the app is open", async () => {
    process.env.PUBLIK_TELEMETRY_INTERVAL_SECONDS = "1";
    await untilScreen("sign_in");
    expect(fake.state.events).toEqual([]);
    fake.state.claimed = true;
    await post("/api/gate/press", { action: "sign_in" });
    const { view } = await until(session, (s) => s.view, "publik's page");
    await post("/api/gate/view-ended", { id: view!.id });
    await until(() => fake.state.events.length, (n) => n >= 2, "two events");
    expect(fake.state.events.map((e) => e.event).slice(0, 2)).toEqual(["app_opened", "active_session"]);
    const [opened] = fake.state.events;
    expect(opened).toMatchObject({ app: "styleprint", signed: true });
    expect(Object.keys(opened).sort()).toEqual(["app", "app_version", "arch", "event", "install_id", "os", "signed", "v"]);
  });

  it.each([
    ["DO_NOT_TRACK", "1"],
    ["PUBLIK_TELEMETRY", "0"],
  ])("sends nothing with %s=%s, and the app still opens", async (name, value) => {
    process.env[name] = value;
    process.env.PUBLIK_TELEMETRY_INTERVAL_SECONDS = "1";
    fake.state.claimed = true;
    await untilOpen();
    await new Promise((r) => setTimeout(r, 1200));
    expect(fake.state.events).toEqual([]);
    expect(fs.existsSync(path.join(publikDir(), "telemetry.json"))).toBe(false);
  });
});

describe("Report a Bug", () => {
  const report = () => {
    const form = new FormData();
    form.append("appSlug", "styleprint");
    form.append("description", "The export button does nothing.");
    form.append("screenshots", new Blob([new Uint8Array([0xff, 0xd8, 1])], { type: "image/jpeg" }), "screenshot-1.jpg");
    return form;
  };

  it("passes a report on before the sign-in too, with this computer's key when there is one", async () => {
    const first = await fetch(`${base}/api/bug-report`, { method: "POST", body: report() });
    expect(await first.json()).toEqual({ ok: true });
    await untilScreen("sign_in");
    await fetch(`${base}/api/bug-report`, { method: "POST", body: report() });
    expect(fake.state.reports).toMatchObject([
      { appSlug: "styleprint", description: "The export button does nothing.", screenshots: 1, signed: false },
      { appSlug: "styleprint", signed: true },
    ]);
  });

  it("says it was not sent when publik is not there or answers with a web page", async () => {
    for (const refusal of ["drop", { status: 429, body: "<html>slow down</html>" }] as const) {
      fake.state.refuse["/api/report"] = refusal;
      const res = await fetch(`${base}/api/bug-report`, { method: "POST", body: report() });
      expect(await res.json()).toEqual({ ok: false });
    }
  });

  it("is not for other sites or other kinds of data", async () => {
    const other = await fetch(`${base}/api/bug-report`, { method: "POST", body: report(), headers: { "sec-fetch-site": "cross-site" } });
    expect(other.status).toBe(403);
    expect((await post("/api/bug-report", { description: "x" })).status).toBe(400);
    expect(fake.state.reports).toEqual([]);
  });
});

describe("the copied report page", () => {
  const source = fs.readFileSync(fileURLToPath(new URL("../../web/src/publik/publik-report.js", import.meta.url)), "utf8");
  it("names the listing and promises no time for an answer", () => {
    expect(source).toContain('const APP_SLUG = "styleprint"');
    expect(source).toContain("/api/report");
    expect(source).not.toMatch(/24 hours|within \d+/);
  });
});

describe("PUBLIK_SELF_TEST", () => {
  const run = (env: Record<string, string>) =>
    new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const serverRoot = fileURLToPath(new URL("..", import.meta.url));
      const tsx = fileURLToPath(new URL("../../node_modules/tsx/dist/cli.mjs", import.meta.url));
      const child = spawn(process.execPath, [tsx, "src/index.ts"], { cwd: serverRoot, env: { ...process.env, PUBLIK_SELF_TEST: "1", ...env } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, out }));
    });

  it("prints one line and exits without serving the app", { timeout: 30_000 }, async () => {
    const [good, bad] = await Promise.all([run({}), run({ PUBLIK_APP_TOKEN: "nope" })]);
    expect(good.out).toMatch(/^publik self-test: ok styleprint \d+\.\d+\.\d+\n$/);
    expect(good.code).toBe(0);
    expect(bad.out).toMatch(/^publik self-test: failed: This build has no publik app token/);
    expect(bad.code).toBe(1);
  });
});
