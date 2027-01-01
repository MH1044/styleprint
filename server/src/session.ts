import { ensureSignedIn, offerPlan, publikPage, type GateAction, type GateScreen, type GateUI } from "./ai/publik.js";
import { hasDesktopShell } from "./env.js";
import { askShellToShow, listenToShell } from "./shell.js";

/**
 * The sign-in gate of this run of the app. Every page and API route except
 * the gate's own asks isOpen(), and only ensureSignedIn() opens it, after
 * publik's wallet said "claimed". The pages draw what state() says and send
 * back the button pressed; they decide nothing.
 */
export interface SessionState {
  open: boolean;
  /** What the gate shows now; null while it is checking. */
  screen: GateScreen | null;
  /** The publik page shown inside the app now: the sign-in or the plans. */
  view: { id: number; url: string } | null;
  /** Who shows it: a window of the desktop app, or the page itself when run from source in a browser. */
  viewIn: "window" | "page";
}

let open = false;
let started = false;
let screen: GateScreen | null = null;
let pressed: ((action: GateAction) => void) | null = null;
let view: SessionState["view"] = null;
let viewEnded: ((result: "done" | "closed") => void) | null = null;
let lastViewId = 0;

const ui: GateUI = {
  show(next) {
    screen = next;
    return new Promise((resolve) => {
      pressed = (action) => {
        screen = null;
        pressed = null;
        resolve(action);
      };
    });
  },
  signIn(url) {
    const page = publikPage(url, "/embed/");
    if (!page) return Promise.resolve("closed"); // never a page that is not publik's
    viewEnded?.("closed");
    const id = ++lastViewId;
    view = { id, url: page };
    if (hasDesktopShell()) askShellToShow(view);
    return new Promise((resolve) => {
      viewEnded = (result) => {
        view = null;
        viewEnded = null;
        resolve(result);
      };
    });
  },
};

listenToShell(({ id, result }) => endView(id, result));

/** Starts the gate the first time a page asks for it, not when the server starts. */
export function startGate(): void {
  if (started) return;
  started = true;
  void (async () => {
    for (;;) {
      try {
        await ensureSignedIn(ui);
        open = true;
        return;
      } catch (e) {
        // For example a folder that cannot be written to. The gate stays shut and says why.
        const message = e instanceof Error ? e.message : String(e);
        await ui.show({ id: "unreachable", title: "Sign in with publik", body: message, buttons: [{ action: "retry", label: "Retry" }] });
      }
    }
  })();
}

export const isOpen = () => open;

export function state(): SessionState {
  return { open, screen, view, viewIn: hasDesktopShell() ? "window" : "page" };
}

/** A button of the gate. Ignored when the gate does not show it now, such as a second click. */
export function press(action: unknown): void {
  const button = screen?.buttons.find((b) => b.action === action);
  if (button) pressed?.(button.action);
}

export function endView(id: unknown, result: "done" | "closed"): void {
  if (view && view.id === id) viewEnded?.(result);
}

/** Get a plan. It resolves when the plan page has closed. */
export const getPlan = () => offerPlan(ui);

/** Tests only: as if the app had just started. */
export function resetSessionForTests(): void {
  open = started = false;
  screen = view = pressed = viewEnded = null;
}
