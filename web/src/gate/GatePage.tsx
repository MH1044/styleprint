import { useCallback, useEffect, useRef, useState } from "react";
import BugButton from "../publik/BugButton.js";
import { pressButton, readSession, showViewInPage, type SessionState } from "../publik/session.js";

const LOOK_AGAIN_MS = 700;

/**
 * The first screen: Sign in with publik. It draws what the local server says
 * and sends back the button pressed. The server opens the app, and until then
 * serves nothing but this page.
 */
export default function GatePage() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const take = useCallback((next: SessionState) => {
    if (next.open) {
      window.location.replace("/");
      return;
    }
    setSession(next);
    showViewInPage(next).catch((e) => setProblem(e instanceof Error ? e.message : "publik's page could not be opened."));
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      // The server can still be starting when it is run from source: try again.
      const next = await readSession().catch(() => null);
      if (stopped) return;
      if (next) take(next);
      timer = setTimeout(look, LOOK_AGAIN_MS);
    };
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [take]);

  const screen = session?.screen ?? null;
  const view = session?.view ?? null;

  useEffect(() => {
    if (screen) heading.current?.focus();
  }, [screen?.id]);

  function press(action: string) {
    setProblem(null);
    pressButton(action)
      .then(take)
      .catch(() => setProblem("Styleprint is not answering. Close it and open it again."));
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-stone-50 px-6 py-16 text-stone-900">
      <BugButton page="sign-in" floating />
      <main className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-8 text-center" data-testid="gate">
        <img src="/favicon.svg" alt="" width={56} height={56} className="mx-auto mb-3" />
        <p className="mb-4 text-sm font-medium text-stone-500">Styleprint</p>
        {view ? (
          <>
            <h1 className="text-xl font-semibold">Sign in with publik</h1>
            <p className="mt-2 text-sm text-stone-600" role="status">
              Finish signing in on publik's page. Styleprint opens when you are done.
            </p>
          </>
        ) : screen ? (
          <>
            <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">
              {screen.title}
            </h1>
            <p className="mt-2 text-sm text-stone-600" role={screen.id === "unreachable" ? "alert" : undefined} data-testid="gate-body">
              {screen.body}
            </p>
            {problem && (
              <p className="mt-2 text-sm text-red-700" role="alert">
                {problem}
              </p>
            )}
            <div className="mt-6 flex flex-col gap-2">
              {screen.buttons.map((b) => (
                <button
                  key={b.action}
                  onClick={() => press(b.action)}
                  className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white"
                  data-testid={`gate-${b.action}`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p role="status" className="text-sm text-stone-600">
            Opening Styleprint…
          </p>
        )}
        <p className="mt-6 text-left text-xs leading-relaxed text-stone-500">
          publik runs the AI calls you ask for and counts that the app is used. Your samples, drafts and profiles are kept on
          this computer; the text an AI call needs is sent when you build a style profile or rewrite. What is sent, and how to
          turn the counting off: github.com/MH1044/styleprint, under Privacy.
        </p>
      </main>
    </div>
  );
}
