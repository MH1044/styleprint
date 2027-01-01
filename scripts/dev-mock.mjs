#!/usr/bin/env node
// Mock mode: the app from source with made-up AI answers and a stand-in for
// publik on this computer, so the sign-in is one click and nothing leaves it.

import { spawn } from "node:child_process";
import { startFakePublik, withoutPublik } from "./fake-publik.mjs";

const fake = await startFakePublik();
console.log(`stand-in for publik at ${fake.origin}`);
const child = spawn("npm run dev", {
  shell: true,
  stdio: "inherit",
  env: { ...withoutPublik(process.env), ...fake.env, STYLEPRINT_MOCK: "1" },
});
child.on("exit", (code) => process.exit(code ?? 0));
