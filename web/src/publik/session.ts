/** What the local server says about the sign-in (server/src/session.ts). */
export interface GateScreen {
  id: "sign_in" | "unreachable" | "choose";
  title: string;
  body: string;
  buttons: { action: string; label: string }[];
}
export interface SessionState {
  open: boolean;
  screen: GateScreen | null;
  view: { id: number; url: string } | null;
  viewIn: "window" | "page";
}

async function call(path: string, body?: unknown): Promise<SessionState> {
  const response = await fetch(`/api/gate${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`gate request failed: ${response.status}`);
  return (await response.json()) as SessionState;
}

export const readSession = () => call("");
export const pressButton = (action: string) => call("/press", { action });
const viewEnded = (id: number, result: "done" | "closed") => call("/view-ended", { id, result });

/** publik's own script for showing its pages in a frame of another page. */
interface PublikEmbed {
  signIn(options: { embedUrl: string }): Promise<unknown>;
}

function loadEmbed(origin: string): Promise<PublikEmbed> {
  const loaded = () => (window as { Publik?: PublikEmbed }).Publik;
  const ready = loaded();
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${origin}/embed.js`;
    script.onload = () => {
      const publik = loaded();
      if (publik) resolve(publik);
      else reject(new Error("publik's page could not be opened."));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error("publik is not reachable. Check your connection."));
    };
    document.head.append(script);
  });
}

let shown = 0;
/**
 * Run from source in a browser, this page shows publik's page itself, in a
 * frame over its own. The desktop app shows it in a window of its own, so
 * there it does nothing. Call it with every state read; each view is shown once.
 */
export async function showViewInPage({ view, viewIn }: SessionState): Promise<void> {
  if (viewIn !== "page" || !view || view.id === shown) return;
  shown = view.id;
  try {
    await (await loadEmbed(new URL(view.url).origin)).signIn({ embedUrl: view.url });
    await viewEnded(view.id, "done");
  } catch (e) {
    await viewEnded(view.id, "closed").catch(() => {});
    throw e;
  }
}
