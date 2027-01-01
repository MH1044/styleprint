#!/usr/bin/env node
// A stand-in for publik on this computer, for tests, release checks and mock
// mode: the parts of its API that Styleprint uses, and small pages in place of
// its sign-in and plans. Nothing it does reaches publikhq.com. The app talks to
// it only when PUBLIK_ORIGIN names an address on this computer.
//
// Usage: node scripts/fake-publik.mjs [port]     print its address and keep running
//        import { startFakePublik } from "./fake-publik.mjs"

import { randomUUID } from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

/** A token that only this stand-in takes. */
export const FAKE_APP_TOKEN = "pat_stand_in_for_tests";

const page = (title, body) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;padding:24px;background:#fff">
<h1 style="font-size:20px">${title}</h1><p>A stand-in for publik, on this computer.</p>${body}</body></html>`;

const EMBED_JS = `window.Publik = { signIn({ embedUrl }) {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.src = embedUrl; frame.title = "publik";
    frame.style.cssText = "position:fixed;inset:0;margin:auto;width:min(480px,100%);height:min(640px,100%);border:1px solid #888;background:#fff;z-index:1000";
    const done = (e) => {
      if (e.source !== frame.contentWindow || (e.data !== "done" && e.data !== "closed")) return;
      removeEventListener("message", done); frame.remove(); resolve({ status: e.data });
    };
    addEventListener("message", done); document.body.append(frame);
  });
} };`;

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const parts = [];
    req.on("data", (p) => parts.push(p)).on("end", () => resolve(Buffer.concat(parts))).on("error", reject);
  });

/**
 * options.claimed: the computer counts as signed in from the start.
 * `state` is live: a test can change `claimed`, `plan`, `refuse` (an answer to
 * give instead of the normal one, by path) and read what was received.
 */
export async function startFakePublik({ port = 0, claimed = false, plan = null } = {}) {
  const state = {
    claimed,
    plan,
    refuse: {},
    installs: [],
    keys: new Map(),
    events: [],
    reports: [],
    calls: [],
    walletReads: 0,
  };
  let origin = "";

  const ticket = randomUUID();
  const wallet = () => ({
    claim_state: state.claimed ? "claimed" : "anonymous",
    claim_url: `${origin}/claim/${ticket}`,
    embed_url: state.claimed ? null : `${origin}/embed/claim/${ticket}`,
    account: state.claimed ? { handle: "tester" } : null,
    plan: state.plan ?? { kind: "none", label: null },
    balance_micros: 0,
    remaining_percent: state.plan ? 72.4 : null,
    prepaid_remaining_percent: null,
    plan_embed_url: state.claimed ? `${origin}/embed/plan/${ticket}` : null,
    top_up_url: `${origin}/wallet`,
  });

  const server = http.createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const html = (body) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(body);
    };
    const { pathname } = new URL(req.url, "http://127.0.0.1");
    const route = `${req.method} ${pathname}`;
    const key = /^Bearer (pk_.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? null;
    const body = await readBody(req);

    const refusal = state.refuse[pathname];
    if (refusal === "drop") return req.socket.destroy();
    if (refusal) {
      if (typeof refusal.body !== "string") return json(refusal.status, refusal.body);
      res.writeHead(refusal.status, { "content-type": "text/html" });
      return res.end(refusal.body);
    }

    if (route === "POST /api/v1/installs") {
      const install = JSON.parse(body.toString());
      if (!String(install.app_token).startsWith("pat_") || install.app_slug !== "styleprint") {
        return json(401, { error: { type: "invalid_app_token", message: "This app token is not valid." } });
      }
      const { app_token: _token, ...seen } = install;
      state.installs.push(seen);
      const known = [...state.keys.values()].includes(install.install_id);
      const fresh = known ? null : `pk_test_${randomUUID().replaceAll("-", "")}`;
      if (fresh) state.keys.set(fresh, install.install_id);
      const { claim_url, embed_url, claim_state } = wallet();
      return json(known ? 200 : 201, {
        ...(fresh ? { key: fresh } : {}),
        base_url: `${origin}/api/v1`,
        install_id: install.install_id,
        claim_url,
        embed_url,
        claim_state,
      });
    }
    if (route === "GET /api/v1/wallet") {
      state.walletReads++;
      if (!state.keys.has(key)) return json(401, { error: { type: "invalid_key", message: "This key is not valid." } });
      return json(200, wallet());
    }
    if (route === "POST /api/v1/telemetry") {
      state.events.push({ ...JSON.parse(body.toString()), signed: state.keys.has(key) });
      return json(202, { ok: true });
    }
    if (route === "POST /api/v1/chat/completions") {
      const request = JSON.parse(body.toString());
      state.calls.push({ model: request.model, authorization: req.headers.authorization });
      if (!state.plan && state.keys.has(key)) {
        return json(402, {
          error: {
            type: "insufficient_balance",
            message: "You have no publik use left.",
            why: "Styleprint pays an AI model for each paragraph it rewrites.",
            features: ["Style card", "Rewriting"],
            top_up_url: `${origin}/wallet`,
            plan_embed_url: `${origin}/embed/plan/${ticket}`,
          },
        });
      }
      return json(200, { id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Rewritten." } }] });
    }
    if (route === "POST /api/report") {
      const text = body.toString("latin1");
      const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`).exec(text)?.[1] ?? null;
      state.reports.push({
        appSlug: field("appSlug"),
        surface: field("surface"),
        appVersion: field("appVersion"),
        description: field("description"),
        email: field("email"),
        screenshots: text.split('name="screenshots"').length - 1,
        signed: key !== null,
      });
      return json(200, { ok: true, statusPath: "/reports/test" });
    }

    if (route === "GET /embed.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(EMBED_JS);
    }
    if (route === `GET /embed/claim/${ticket}`) {
      return html(page("Sign in", `<form method="post"><button id="approve">Sign in as tester</button></form><p><button id="cancel" onclick="parent.postMessage('closed','*')">Not now</button></p>`));
    }
    if (route === `GET /embed/plan/${ticket}`) {
      return html(page("Plans", `<form method="post"><button id="approve">Choose Basic</button></form>`));
    }
    if (route === `POST /embed/claim/${ticket}` || route === `POST /embed/plan/${ticket}`) {
      if (pathname.startsWith("/embed/plan/")) state.plan = { kind: "plan", label: "Basic" };
      else state.claimed = true;
      res.writeHead(303, { location: "/embed/done" });
      return res.end();
    }
    if (route === "GET /embed/done") return html(page("Done", `<script>parent.postMessage("done", "*")</script>`));

    // What the checks that run in another process ask and set.
    if (route === "GET /stand-in/state") return json(200, { ...state, keys: state.keys.size });
    if (route === "POST /stand-in/state") {
      Object.assign(state, JSON.parse(body.toString()));
      return json(200, { ok: true });
    }
    json(404, { error: { message: `the stand-in has no ${route}` } });
  });

  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    state,
    /** What to add to the app's environment to run it against this stand-in. */
    env: { PUBLIK_ORIGIN: origin, PUBLIK_APP_TOKEN: FAKE_APP_TOKEN },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

/** `env` without anything of publik's from the environment this runs in. */
export function withoutPublik(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(PUBLIK_|DO_NOT_TRACK$)/i.test(name)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fake = await startFakePublik({ port: Number(process.argv[2] ?? 0) });
  console.log(fake.origin);
}
