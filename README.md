# Styleprint

Styleprint takes your own past writing, builds a local style profile from it, and
rewrites AI-generated drafts so they read in your voice. You sign in with
[publik](https://publikhq.com) to use it, and the AI calls run through your publik
account, or through a key of your own. Your samples, drafts and profiles are kept on your
machine; the text an AI call needs is sent when you build a style profile or rewrite (see
[Privacy](#privacy) for exactly what).

See `SPEC.md` for the full product spec and `DECISIONS.md` for every build-time choice
made where the spec was silent.

## Download

Get the latest installers from the
[Releases page](https://github.com/MH1044/styleprint/releases/latest). Nothing else
needs to be installed first: the app ships its own runtime.

**Windows 10 or 11 (64-bit):** `Styleprint_<version>_x64-setup.exe` (installs for your
user, no admin needed) or `Styleprint_<version>_x64_en-US.msi` (installs for everyone
on the machine). The installers aren't code-signed yet, so Windows SmartScreen may say
it protected your PC: choose **More info**, then **Run anyway**.

**macOS 13.5 or later (Apple Silicon or Intel):** `Styleprint_<version>_universal.dmg`.
Open it and drag Styleprint to Applications. The app isn't notarized by Apple yet, so
the first time you open it macOS warns that it can't check it. To open it anyway:

1. Open Styleprint once and dismiss the warning.
2. Go to **System Settings → Privacy & Security**, scroll down, and choose
   **Open Anyway** next to the message about Styleprint.

Or, in Terminal: `xattr -cr /Applications/Styleprint.app`. Either way, you only need to
do this once.

## Signing in

Styleprint opens with **Sign in with publik**. The sign-in is a window of the app; no
browser opens. Until it is done the app shows nothing else.

- **It needs a connection each time the app starts.** At every start Styleprint asks
  publik whether this computer is signed in. If publik can't be reached, the app says so
  and offers **Retry**; it does not open offline. Once it is open, it stays open: editing,
  versions and exports work without a connection, and only the AI calls need one.
- **Your key from 0.1.2 is kept.** If you already use Styleprint, its publik key and all
  your data stay. You sign in once if that computer wasn't linked to an account before.
- **You don't need a plan to open the app.** When an AI call needs credit, Styleprint
  says why and offers **Get a plan** (also a window of the app) or **Use my own key**.

The label at the top right shows who pays for AI calls and how much of your plan or credit
is left; click it to change that. The bug button next to it, also on the sign-in page,
opens **Report a Bug**.

## Writing drafts

Paste a draft as plain text or Markdown. Markdown headings (`#`, `##`, …) are kept as
headings and never rewritten; only paragraphs are. Markdown footnotes (`[^1]` in the
text, with `[^1]: the note` anywhere below) survive the rewrite and become real
footnotes in the editor and in every export: Word footnotes in `.docx`, `[^n]` notes in
`.md`, a Notes section in `.txt` and `.pdf`.

The editor keeps a list of versions: one when you finish the review wizard, one for
each export, and any you save yourself. Each can be compared side by side with the
current text, or restored. And the more you review, the better it gets: once you've
made 20 review decisions, finishing a review rewrites your style card to include what
you corrected. Reverting a rewrite that removed a word you like stops later rewrites
removing it, and a phrase you add in three separate edits is remembered as one of yours.

## Run from source

### 1. Install

```
git clone https://github.com/MH1044/styleprint.git
cd styleprint
npm install
```

Node 22+ is required (`better-sqlite3`'s declared minimum, see DECISIONS.md #43).
No native build step needed: `better-sqlite3` ships a prebuilt binary for your
platform directly in the package (DECISIONS.md #44).

### 2. Run in mock mode (no account, no key, no spend)

```
npm run dev:mock
```

This starts the API on `http://localhost:3001` and the app on `http://localhost:5173`.
Mock mode makes every AI call deterministic and local, and a stand-in for publik on your
computer (`scripts/fake-publik.mjs`) answers the sign-in, which is one click. You can
create a profile, add writing samples, build a style card, paste a draft, run the full
rewrite, resolve the review wizard, edit in the Tiptap editor, and export a
`.docx`/`.pdf`/`.md` with zero cost and without a call to publik.

Setting `STYLEPRINT_MOCK=1` by itself only replaces the AI calls: the app still opens with
the real sign-in.

### 3. Run for real

```
npm run dev
```

Open `http://localhost:5173` and sign in with publik. In a browser there is no app window,
so publik's page shows in a frame over Styleprint's.

The app exchanges Styleprint's **public** publik app token (`publik-app-token.txt`, safe to
commit: it only mints capped per-install keys and is not itself a usable credential) for a
key of this computer at the first start, and signing in links that key to your account. It
is kept in publik's own folder: `%LOCALAPPDATA%\publik\apps\styleprint.json` on Windows,
`~/Library/Application Support/publik/apps/` on macOS, `~/.config/publik/apps/` on Linux.

### 4. Your own key

Click the label at the top right, then **Use my own key**, and paste a key and
(optionally) a base URL. Any OpenAI-compatible service works, or a local server like Ollama
or LM Studio, as long as it answers to the model names `publik-fast`, `publik-balanced` and
`publik-smart`. The key is saved to `~/.styleprint/credential.json` (mode `0600`) and never
leaves your machine except as the `Authorization` header on each call. With your own key,
AI calls don't go through publik. Signing in is still needed to open the app.

### Credential order

Every AI call resolves credentials in this order, enforced in
`server/src/ai/client.ts` and never anywhere else:

1. Your own key, unless you chose your publik account.
2. `PUBLIK_API_KEY` / `PUBLIK_API_BASE_URL` environment variables.
3. This computer's publik key.
4. None of the above (you chose your own key and removed it) → the app asks.

`STYLEPRINT_MOCK=1` short-circuits all of this. None of it opens the app: only publik's
answer that this computer (or the key in `PUBLIK_API_KEY`) is signed in does.

## Desktop app: building it yourself

The desktop app is a [Tauri](https://tauri.app) shell around the same Express server:
a native window shows a startup page, starts the bundled server on the Node.js runtime
the app ships with, and then points the window at it. The server only listens on
`127.0.0.1` and stops when the app does.

Requirements: a Rust toolchain (`rustc`/`cargo`) on top of the steps above.

```
npm install
npm run desktop:build
```

This builds the web frontend, bundles the server into a single file
(`server/scripts/bundle-desktop.mjs`), downloads the pinned Node.js runtime the app
ships and checks it against nodejs.org's published checksums
(`scripts/fetch-node.mjs`), and runs `tauri build`. Windows installers land in
`src-tauri/target/release/bundle/`:

- `nsis/Styleprint_<version>_x64-setup.exe`
- `msi/Styleprint_<version>_x64_en-US.msi`

macOS builds run on GitHub Actions (`.github/workflows/desktop-release.yml`), since a
`.app` can't be built on Windows: a **universal** `.dmg` (Apple Silicon and Intel in
one file), ad-hoc signed, for macOS 13.5 and later (the bundled Node.js minimum).
Notarization needs a paid Apple Developer ID and is a follow-up (DECISIONS.md #42).

To check a built or installed copy, each against a stand-in for publik on your computer, so
no check signs anything up or reaches publikhq.com:

- `node scripts/check-installed.mjs <styleprint binary>` runs the app's own
  `STYLEPRINT_SMOKE_TEST` (it starts the bundled server on a throwaway data folder and
  checks that everything is refused before the sign-in, and that the app then opens, opens
  its database and serves the UI) and its `PUBLIK_SELF_TEST`.
- `node scripts/e2e-installed.mjs <bundled node> <server/index.mjs>` runs the full
  end-to-end flow against it, starting with the sign-in.
- `node scripts/check-desktop-window.mjs <styleprint.exe>` (Windows) drives the real
  window: signing in, reporting a bug, getting a plan, closing the app.

`PUBLIK_SELF_TEST=1 "<styleprint binary>"` by itself asks the real publik, with this
computer's real key, and prints `publik self-test: ok styleprint <version>` or
`publik self-test: failed: <reason>`.

The build stops if `publik-app-token.txt` is missing or doesn't hold an app token, since
nobody could sign in to such a build.

The app icon is drawn in `src-tauri/icons/icon-source.svg`; render it to a 1024×1024
`icon-source.png` next to it and run `npm run desktop:icon` to regenerate every size.

## Releasing

1. `node scripts/set-version.mjs <major.minor.patch>`, then refresh the lockfiles with
   `npm install --package-lock-only` and
   `cargo update -p styleprint --manifest-path src-tauri/Cargo.toml`.
2. Commit, tag `v<version>`, and push both.

The release workflow refuses a tag that doesn't match the app's own version. It builds
both platforms, installs every installer on a clean runner, checks each installed copy
with no system Node.js (both halves of the macOS app included) against a stand-in for
publik, runs the end-to-end flow against it, and only then publishes a GitHub Release with the installers.

## Development

- `npm run dev` — server + web together; `npm run dev:mock` in mock mode.
- `npm run build` — type-checks every workspace and builds the web bundle.
- `npm run check` — runs every gate from the build order (`PROGRESS.md` has the full
  list and real output).
- Individual gates: `npm run test:db`, `test:ingest`, `test:fingerprint`, `test:ai`,
  `test:embeddings`, `test:pipeline`, `test:export`, `test:publik`, `test:e2e`.

## Privacy

- Corpus, profiles, documents and decisions live only in `~/.styleprint/` (SQLite, mode
  `0600`).
- **What AI calls send.** Building a style profile sends the statistics of your writing and
  up to 20 of your paragraphs, to write the style card, and every paragraph of your samples
  once, to be able to find similar ones later. A rewrite sends the paragraph, its two
  neighbours, the style card, and 6-8 retrieved snippets. These calls go to publik, which
  passes them to the model provider; with your own key they go to the service you named
  instead.
- **What signing in sends.** At the first start: the app's name and version, your system
  (Windows, macOS or Linux, and its chip), the computer's name, and a random install ID.
  Your publik account is then linked to this computer. At every start the app asks publik
  for the state of that account.
- **Usage counting.** Once you are signed in, Styleprint tells publik that it was opened,
  and every 30 minutes that it is still open: the app's name and version, your system, a
  random ID shared by the publik apps on your computer, and this computer's publik key.
  Nothing about your writing. To turn it off, set `DO_NOT_TRACK=1` or `PUBLIK_TELEMETRY=0`
  in your environment before starting the app.
- **Bug reports.** Nothing is sent until you press Send Report. A report holds what you
  wrote, the screenshots and email address you chose to add, and the lines the page shows
  under "Also sent": the app's version, your system, the window's size, the names of the
  steps you had open, and failed calls as an address and a status. It also carries this
  computer's publik key, if there is one, so publik knows whose report it is. It goes to
  publik, which passes it to the people who build Styleprint. A screenshot shows whatever
  is on it, your text included.
- The desktop app's local server listens on `127.0.0.1` only, so nothing on your network
  can reach your corpus, and it refuses calls from other websites open in your browser.
- A `pk_` key never enters the repo. Only the public `pat_` app token does, on purpose.

## License

AGPL-3.0-only. See `LICENSE`.
