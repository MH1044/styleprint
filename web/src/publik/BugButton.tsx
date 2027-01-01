import { useEffect, useRef } from "react";
import "./publik-report.js";

declare const __APP_VERSION__: string;

/** The last pages opened, by their fixed names: never a title, never anything the user wrote. */
const visited: string[] = [];

/** The window's own colours: the app and its gate have one, light, design. */
const COLORS = { bg: "#fafaf9", surface: "#f5f5f4", text: "#1c1917", muted: "#57534e", line: "#d6d3d1", warn: "#b91c1c" };

/**
 * "Report a Bug": the round button, and the page it opens (publik-report.js).
 * The report goes through the local server, which adds this computer's publik
 * key, so the key never reaches a page. Error texts of the system could quote
 * somebody's writing, so none go with a report: only what noteFailure() gives.
 */
export default function BugButton({ page, floating = false }: { page: string; floating?: boolean }) {
  const place = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (visited[visited.length - 1] !== page) visited.push(page);
    if (visited.length > 8) visited.shift();
  }, [page]);

  useEffect(
    () =>
      PublikReport.mount({
        app: "Styleprint",
        version: __APP_VERSION__,
        target: floating ? undefined : place.current,
        send: (report) => PublikReport.post(report, { url: "/api/bug-report" }),
        signedIn: true,
        errors: false,
        pages: () => visited,
        colors: COLORS,
      }),
    [floating]
  );

  return <span ref={place} className="flex shrink-0 empty:hidden" />;
}

/** Notes a failed call for a bug report: the address without its ids, and the status. */
export function noteFailure(path: string, status: number): void {
  PublikReport.note(`${path.replace(/\?.*$/, "").replace(/\/[0-9a-f-]{16,}/gi, "/…")} failed with ${status}`);
}
