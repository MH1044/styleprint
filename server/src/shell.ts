import { createInterface } from "node:readline";
import { hasDesktopShell } from "./env.js";

/**
 * The line to the desktop shell (src-tauri/src/main.rs), over this process's
 * own stdin and stdout, so nothing on a page or on the network can speak for
 * either side. The server asks for a publik page to be shown in a window of
 * the app; the shell says when that window has finished or was closed.
 */
const MARK = "@styleprint-shell ";

type ViewEnd = { id: number; result: "done" | "closed" };
let onViewEnd: (end: ViewEnd) => void = () => {};

export function listenToShell(handler: (end: ViewEnd) => void): void {
  onViewEnd = handler;
}

export function askShellToShow(view: { id: number; url: string }): void {
  process.stdout.write(`${MARK}${JSON.stringify({ show: view })}\n`);
}

/**
 * The desktop shell holds this process's stdin open for as long as it runs.
 * When the shell exits, normally or not, the pipe closes and the server
 * follows, so it never lingers in the background holding the port or (on
 * Windows) locking the installed files against an upgrade.
 */
export function followShell(): void {
  const lines = createInterface({ input: process.stdin });
  lines.on("close", () => process.exit(0));
  process.stdin.on("error", () => process.exit(0));
  if (!hasDesktopShell()) return;
  lines.on("line", (line) => {
    if (!line.startsWith(MARK)) return;
    try {
      const { ended } = JSON.parse(line.slice(MARK.length)) as { ended?: ViewEnd };
      if (ended && Number.isInteger(ended.id)) onViewEnd({ id: ended.id, result: ended.result === "done" ? "done" : "closed" });
    } catch {
      // not a message
    }
  });
}
