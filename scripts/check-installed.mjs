#!/usr/bin/env node
// Checks an installed (or just built) copy of the desktop app with its own
// STYLEPRINT_SMOKE_TEST and PUBLIK_SELF_TEST modes, against a stand-in for
// publik on this computer: no call leaves it and no real key is read or made.
// The sign-in gate is the real one. The app's own app token is used, so a copy
// that shipped without it fails here. System Node.js is off PATH, so only the
// bundled runtime can work.
//
// Usage: node scripts/check-installed.mjs <styleprint binary>
//        node scripts/check-installed.mjs arch -x86_64 <styleprint binary>

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakePublik, withoutPublik } from "./fake-publik.mjs";

// The app starts in another folder, so a relative path to it has to become a full one.
const [command, ...args] = process.argv.slice(2).map((arg) => (fs.existsSync(arg) ? path.resolve(arg) : arg));
if (!command) {
  console.error("usage: node scripts/check-installed.mjs [arch -x86_64] <styleprint binary>");
  process.exit(2);
}

const WINDOWS = process.platform === "win32";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "styleprint-check-"));
const fake = await startFakePublik({ claimed: true });

function run(mode) {
  const env = withoutPublik(process.env);
  for (const name of Object.keys(env)) if (name.toUpperCase() === "PATH") delete env[name];
  Object.assign(env, {
    PATH: WINDOWS ? `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` : "/usr/bin:/bin",
    PUBLIK_ORIGIN: fake.origin,
    STYLEPRINT_HOME: path.join(home, "data"),
    [mode]: "1",
  });
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => process.stderr.write(d));
    child.on("error", reject);
    child.on("close", (code) => {
      process.stdout.write(out);
      resolve({ code, out });
    });
  });
}

let failure = null;
try {
  const smoke = await run("STYLEPRINT_SMOKE_TEST");
  if (smoke.code !== 0) throw new Error(`the smoke test failed (exit ${smoke.code})`);
  const self = await run("PUBLIK_SELF_TEST");
  if (self.code !== 0 || !/^publik self-test: ok styleprint \d+\.\d+\.\d+\r?\n$/.test(self.out)) {
    throw new Error(`the self-test did not print its one line and pass (exit ${self.code})`);
  }
  // The smoke test's start was counted once, with the version the app reports.
  const opened = fake.state.events.filter((e) => e.event === "app_opened");
  if (opened.length !== 1 || !self.out.includes(opened[0].app_version)) throw new Error(`one app_opened expected, got ${JSON.stringify(opened)}`);
  console.log("installed copy: ok");
} catch (e) {
  failure = e;
} finally {
  await fake.close();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (failure) {
  console.error(`installed copy: failed: ${failure.message}`);
  process.exit(1);
}
