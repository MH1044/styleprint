import { useEffect, useRef, useState } from "react";
import { api, type PaymentNeeded } from "../api/client.js";
import { readSession, showViewInPage } from "../publik/session.js";

type Status = Awaited<ReturnType<typeof api.getCredentialStatus>>;

const LOOK_FOR_VIEW_MS = 500;
const PRIMARY = "rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
const SECONDARY = "rounded-md border border-stone-300 px-3 py-1.5 text-sm disabled:opacity-40";

/**
 * Who pays for AI calls: the publik account or a key of the user's own. After
 * a call that needs paying for, `payment` holds what publik said about it,
 * and this is the only place the app offers a plan.
 */
export default function AccountDialog({ payment, onClose }: { payment: PaymentNeeded | null; onClose: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [askKey, setAskKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [choosingPlan, setChoosingPlan] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
    api.getCredentialStatus().then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function change(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
      setStatus(await api.getCredentialStatus());
      setAskKey(false);
      setApiKey("");
      setNotice(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "that did not work");
    } finally {
      setBusy(false);
    }
  }

  async function getPlan() {
    setBusy(true);
    setChoosingPlan(true);
    setError(null);
    setNotice(null);
    setBrowserUrl(null);
    // The call answers when the plan page closes. Run from source in a browser, this page shows that page itself.
    const timer = setInterval(() => {
      readSession()
        .then(showViewInPage)
        .catch((e) => setError(e instanceof Error ? e.message : "publik's page could not be opened."));
    }, LOOK_FOR_VIEW_MS);
    try {
      const { openUrl } = await api.getPlan();
      setBrowserUrl(openUrl && (payment?.topUpUrl ?? openUrl));
      if (!openUrl) setNotice("AI calls use your publik account. You can try again now.");
      setStatus(await api.getCredentialStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : "publik is not reachable. Check your connection.");
    } finally {
      clearInterval(timer);
      setChoosingPlan(false);
      setBusy(false);
    }
  }

  const ownKey = status?.source === "own-key";
  const ranOut = payment !== null && !notice;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/30 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-title"
        className="w-full max-w-lg space-y-4 rounded-md bg-white p-6 text-sm"
        data-testid="account-dialog"
      >
        <h2 id="account-title" ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
          {ranOut ? "This needs credit" : "Who pays for AI"}
        </h2>

        {ranOut && payment.why && (
          <div>
            <h3 className="font-medium">Why you may need credit</h3>
            <p className="text-stone-600">{payment.why}</p>
          </div>
        )}
        {ranOut && payment.features.length > 0 && (
          <div>
            <h3 className="font-medium">Credit powers these features:</h3>
            <ul className="list-disc pl-5 text-stone-600">
              {payment.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
        {ranOut && <p data-testid="payment-message">{payment.message}</p>}

        {!ranOut && status && (
          <p className="text-stone-600" data-testid="account-source">
            {ownKey
              ? "AI calls use your own key. publik does not see or charge for them."
              : status.source === "none"
                ? "You chose to use your own key, and none is saved. Add one, or use your publik account."
                : status.mock
                  ? "Mock mode: no AI call leaves this computer."
                  : "AI calls use your publik account."}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {(ownKey || status?.source === "none") && (
            <button
              className={PRIMARY}
              disabled={busy}
              onClick={() => change(() => api.choosePayer("publik"), "AI calls use your publik account now.")}
              data-testid="use-publik"
            >
              Use my publik account
            </button>
          )}
          {!ownKey && (
            <button className={PRIMARY} disabled={busy} onClick={getPlan} data-testid="get-plan">
              Get a plan
            </button>
          )}
          {!ownKey && status?.hasOwnKey && (
            <button
              className={SECONDARY}
              disabled={busy}
              onClick={() => change(() => api.choosePayer("own_key"), "AI calls use your own key now.")}
              data-testid="use-saved-key"
            >
              Use my saved key
            </button>
          )}
          <button className={SECONDARY} disabled={busy} onClick={() => setAskKey((v) => !v)} data-testid="use-own-key">
            {status?.hasOwnKey ? "Change my own key" : "Use my own key"}
          </button>
          {status?.hasOwnKey && (
            <button
              className={SECONDARY}
              disabled={busy}
              onClick={() => change(() => api.clearOwnKey(), "Your own key is removed. AI calls use your publik account now.")}
              data-testid="remove-own-key"
            >
              Remove my key
            </button>
          )}
        </div>

        {askKey && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (apiKey.trim()) void change(() => api.setOwnKey(apiKey.trim(), baseUrl.trim() || undefined), "AI calls use your own key now.");
            }}
          >
            <p className="text-stone-600">
              Any OpenAI-compatible service, or a local server such as Ollama or LM Studio. It has to know the model names
              publik-fast, publik-balanced and publik-smart.
            </p>
            <input
              type="password"
              autoFocus
              autoComplete="off"
              aria-label="API key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="API key"
              className="w-full rounded-md border border-stone-300 px-2 py-1"
              data-testid="own-key-input"
            />
            <input
              aria-label="Base URL"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="Base URL (optional; publik's without one)"
              className="w-full rounded-md border border-stone-300 px-2 py-1"
              data-testid="own-key-base-url"
            />
            <button className={PRIMARY} disabled={busy || !apiKey.trim()} data-testid="own-key-save">
              Save key
            </button>
          </form>
        )}

        {choosingPlan && <p role="status">Finish on publik's page, then close it to come back.</p>}
        {browserUrl && (
          <p>
            publik gave no page to show here. Open{" "}
            <a href={browserUrl} target="_blank" rel="noreferrer" className="break-all underline">
              {browserUrl}
            </a>{" "}
            in your browser.
          </p>
        )}
        {notice && (
          <p role="status" className="text-emerald-800" data-testid="account-notice">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}

        <button onClick={onClose} className="text-stone-500 underline" data-testid="account-close">
          Close
        </button>
      </div>
    </div>
  );
}
