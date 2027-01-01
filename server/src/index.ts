import { createApp } from "./app.js";
import { PORT, listenHost } from "./env.js";
import { ensureSignedIn } from "./ai/publik.js";
import { followShell } from "./shell.js";

// Builder check, run against the built app: PUBLIK_SELF_TEST=1 "<built binary>". The gate itself
// prints the line and exits, before the server listens. See https://publikhq.com/skills/setup.md.
if (process.env.PUBLIK_SELF_TEST) {
  await ensureSignedIn({ show: () => Promise.resolve("retry"), signIn: () => Promise.resolve("closed") });
}

if (process.env.STYLEPRINT_EXIT_WITH_PARENT) followShell();

const app = createApp();
const host = listenHost();

const onListening = () => {
  console.log(`styleprint server listening on http://${host ?? "localhost"}:${PORT}`);
};
if (host) app.listen(PORT, host, onListening);
else app.listen(PORT, onListening);
