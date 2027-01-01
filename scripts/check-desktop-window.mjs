#!/usr/bin/env node
// Windows only: drives a built copy of the desktop app, as a person would use
// it the first time, against a stand-in for publik on this computer: the
// sign-in in a window of the app, a bug report, a plan, and closing the app.
// Its data, its WebView profile and its publik key are in a throwaway folder.
// It opens real windows, so it is a check to run by hand before a release.
//
// Usage: node scripts/check-desktop-window.mjs <styleprint.exe> [folder for screenshots]

import { chromium } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startFakePublik, withoutPublik } from "./fake-publik.mjs";

const [exe, shots] = process.argv.slice(2).map((arg) => path.resolve(arg));
if (process.platform !== "win32" || !exe) {
  console.error("usage (Windows): node scripts/check-desktop-window.mjs <styleprint.exe> [folder for screenshots]");
  process.exit(2);
}

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
async function until(what, read, tries = 150) {
  for (let i = 0; i < tries; i++) {
    const value = await Promise.resolve().then(read).catch(() => null);
    if (value) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const ok = (what, good) => {
  if (!good) throw new Error(`not so: ${what}`);
  console.log(`ok: ${what}`);
};
const powershell = (script) => execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
/** Closes a window the way its own close button does. */
const closeWindow = (title) =>
  powershell(`Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);'
$h = [W.U]::FindWindow($null, '${title}'); $p = 0; [void][W.U]::GetWindowThreadProcessId($h, [ref]$p)
if ($p -ne ${app.pid}) { throw 'the window belongs to another program' }; [void][W.U]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)`);

const home = fs.mkdtempSync(path.join(os.tmpdir(), "styleprint-window-"));
const data = path.join(home, "data");
const fake = await startFakePublik();
// Somebody who had 0.1.2: their key is in the old place, and publik knows it.
const OLD_KEY = "pk_test_from_an_older_version";
fake.state.keys.set(OLD_KEY, "4b3e9c1e-0000-4000-8000-000000000000");
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, "credential.json"), JSON.stringify({ installKey: OLD_KEY, installId: "4b3e9c1e-0000-4000-8000-000000000000" }));

const debugPort = await freePort();
const app = spawn(exe, [], {
  cwd: home,
  stdio: "ignore",
  env: {
    ...withoutPublik(process.env),
    PUBLIK_ORIGIN: fake.origin,
    STYLEPRINT_HOME: data,
    WEBVIEW2_USER_DATA_FOLDER: path.join(home, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
  },
});

let failure = null;
let browser;
try {
  browser = await until("the app's window", () => chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`));
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const shot = async (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
  const main = await until("the main page", () => pages().find((p) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(p.url()) && !p.url().startsWith(fake.origin)));
  const publikWindow = () => pages().find((p) => p.url().startsWith(`${fake.origin}/embed/`));

  await main.getByTestId("gate-sign_in").waitFor();
  ok("the first screen is Sign in with publik", await main.getByRole("heading", { name: "Sign in with publik" }).isVisible());
  ok("the app's data is refused before the sign-in", (await main.evaluate(() => fetch("/api/profiles").then((r) => r.status))) === 403);
  ok("the page has no access to the shell", await main.evaluate(() => window.__TAURI_INTERNALS__?.invoke("plugin:window|close").then(() => false, () => true) ?? true));
  await shot(main, "1-gate");

  await main.getByTestId("gate-sign_in").click();
  let publik = await until("publik's window", publikWindow);
  ok("the sign-in is a window of the app, not a frame", (await main.locator("iframe").count()) === 0);
  await publik.locator("#approve").waitFor();
  await publik.evaluate((url) => void window.open(url), `${fake.origin}/wallet`);
  await new Promise((r) => setTimeout(r, 1000));
  ok("it opens no other window", !pages().some((p) => p.url().endsWith("/wallet")));
  await shot(publik, "2-publik-window");
  closeWindow("Styleprint: publik");
  await main.getByTestId("gate-sign_in").waitFor();
  ok("closing it leaves the app shut", !fake.state.claimed && fake.state.events.length === 0);

  await main.getByTestId("gate-sign_in").click();
  publik = await until("publik's window again", publikWindow);
  await publik.locator("#approve").click();
  await main.getByTestId("new-profile-name").waitFor();
  ok("signing in opens the app", true);
  await until("publik's window to close", () => !publikWindow());
  await until("the start to be counted", () => fake.state.events.length === 1);
  ok("the start is counted once", fake.state.events[0].event === "app_opened");
  ok("the key of an older version is still the one in use", fake.state.installs.length === 0);
  await until("the header", async () => (await main.getByTestId("wallet-badge").textContent()) === "no plan yet");
  await shot(main, "3-app");

  await main.getByRole("button", { name: "Report a Bug" }).click();
  const report = main.getByRole("dialog", { name: "Report a Bug" });
  await report.getByRole("textbox").first().fill("A check of the built app.");
  await shot(main, "4-report");
  await report.getByRole("button", { name: "Send Report" }).click();
  await report.getByText("Report sent").waitFor();
  ok("a bug report goes out through the app's server", fake.state.reports[0].appSlug === "styleprint" && fake.state.reports[0].signed);
  console.log(`   ${fake.state.reports[0].description.split("\r\n").slice(-2).join(" | ")}`);
  await report.getByRole("button", { name: "Done" }).click();

  await main.getByTestId("wallet-badge").click();
  await main.getByTestId("get-plan").click();
  publik = await until("the plans", publikWindow);
  ok("Get a plan opens the plans in a window of the app", publik.url().includes("/embed/plan/"));
  await publik.locator("#approve").click();
  await main.getByTestId("account-notice").waitFor();
  await shot(main, "5-account");
  await main.keyboard.press("Escape");
  await until("the plan in the header", async () => (await main.getByTestId("wallet-badge").textContent()) === "Basic: 72% left");
  ok("the header shows the share of the plan that is left", true);

  const server = new URL(main.url()).origin;
  await browser.close().catch(() => {});
  closeWindow("Styleprint");
  await until("the app to exit", () => app.exitCode !== null);
  ok("closing the window ends the app and its server", await fetch(`${server}/health`).then(() => false, () => true));
} catch (e) {
  failure = e;
} finally {
  if (app.exitCode === null) execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  await fake.close();
  await new Promise((r) => setTimeout(r, 1000));
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    console.warn(`could not remove ${home}: ${e.message}`);
  }
}
if (failure) {
  console.error(`desktop window: failed: ${failure.message}`);
  process.exit(1);
}
console.log("desktop window: ok");
