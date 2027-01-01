import { useEffect, useState } from "react";
import ProfilesPage from "./pages/ProfilesPage.js";
import IngestPage from "./pages/IngestPage.js";
import RewritePage from "./pages/RewritePage.js";
import WizardPage from "./pages/WizardPage.js";
import EditorPage from "./pages/EditorPage.js";
import WalletBadge from "./components/WalletBadge.js";
import AccountDialog from "./components/AccountDialog.js";
import BugButton from "./publik/BugButton.js";
import { api, PAYMENT_NEEDED, type PaymentNeeded } from "./api/client.js";

export type View = "profiles" | "ingest" | "rewrite" | "wizard" | "editor";

const STEPS: { key: View; label: string }[] = [
  { key: "profiles", label: "Profile" },
  { key: "ingest", label: "Ingest" },
  { key: "rewrite", label: "Rewrite" },
  { key: "wizard", label: "Wizard" },
  { key: "editor", label: "Editor" },
];

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore storage errors (private mode, etc.)
  }
}

export default function App() {
  const [view, setView] = useState<View>("profiles");
  const [profileId, setProfileId] = useState<string | null>(() => readStorage("styleprint.profileId"));
  const [documentId, setDocumentId] = useState<string | null>(() => readStorage("styleprint.documentId"));
  const [editorNotice, setEditorNotice] = useState<string | null>(null);

  // Who pays for AI calls: opened from the header, by a call that needs paying for, or when no key is set.
  const [account, setAccount] = useState<{ payment: PaymentNeeded | null } | null>(null);
  const [accountVersion, setAccountVersion] = useState(0);

  useEffect(() => {
    const onPayment = (e: Event) => setAccount({ payment: (e as CustomEvent<PaymentNeeded>).detail });
    window.addEventListener(PAYMENT_NEEDED, onPayment);
    api
      .getCredentialStatus()
      .then((status) => !status.hasCredentials && setAccount({ payment: null }))
      .catch(() => {});
    return () => window.removeEventListener(PAYMENT_NEEDED, onPayment);
  }, []);

  useEffect(() => writeStorage("styleprint.profileId", profileId), [profileId]);
  useEffect(() => writeStorage("styleprint.documentId", documentId), [documentId]);

  function selectProfile(id: string) {
    setProfileId(id);
    setView("ingest");
  }

  function goToRewrite() {
    setView("rewrite");
  }

  function onDocumentCreated(id: string) {
    setDocumentId(id);
  }

  function goToWizard() {
    setView("wizard");
  }

  function goToEditor(notice: string | null) {
    setEditorNotice(notice);
    setView("editor");
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="sticky top-0 z-30 flex items-center border-b border-stone-200 bg-white pr-4">
        <div className="mx-auto flex min-w-0 max-w-4xl flex-1 items-center justify-between gap-2 px-6 py-4">
          <h1 className="text-lg font-semibold tracking-tight">Styleprint</h1>
          <nav className="flex items-center gap-1 text-sm">
            {STEPS.map((step, i) => (
              <button
                key={step.key}
                disabled={step.key !== "profiles" && !profileId}
                onClick={() => setView(step.key)}
                className={`rounded-full px-3 py-1 transition ${
                  view === step.key
                    ? "bg-stone-900 text-white"
                    : "text-stone-500 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-40"
                }`}
                data-testid={`nav-${step.key}`}
              >
                {i + 1}. {step.label}
              </button>
            ))}
          </nav>
          <WalletBadge key={accountVersion} onOpen={() => setAccount({ payment: null })} />
        </div>
        <BugButton page={view} />
      </header>

      {account && (
        <AccountDialog
          payment={account.payment}
          onClose={() => {
            setAccount(null);
            setAccountVersion((v) => v + 1);
          }}
        />
      )}

      <main className="mx-auto max-w-4xl px-6 py-8">
        {view === "profiles" && <ProfilesPage onSelect={selectProfile} />}
        {view === "ingest" && profileId && <IngestPage profileId={profileId} onReady={goToRewrite} />}
        {view === "rewrite" && profileId && (
          <RewritePage profileId={profileId} onDocumentCreated={onDocumentCreated} onRewritten={goToWizard} />
        )}
        {view === "wizard" && documentId && <WizardPage documentId={documentId} onDone={goToEditor} />}
        {view === "editor" && documentId && (
          <EditorPage documentId={documentId} notice={editorNotice} onDismissNotice={() => setEditorNotice(null)} />
        )}
      </main>
    </div>
  );
}
