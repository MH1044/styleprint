import { useEffect, useState } from "react";
import { api } from "../api/client.js";

type Wallet = Awaited<ReturnType<typeof api.getWallet>>;

/** What is left, as a share: publik asks apps never to show an amount of money here. */
function describe(w: Wallet): string {
  if (w.source === "mock") return "mock mode";
  if (w.source === "own-key") return "your own key";
  if (w.planPercentLeft !== null) return `${w.planLabel ?? "plan"}: ${w.planPercentLeft}% left`;
  if (w.creditPercentLeft !== null) return `credit: ${w.creditPercentLeft}% left`;
  return w.planLabel ?? "no plan yet";
}

export default function WalletBadge({ onOpen }: { onOpen: () => void }) {
  const [label, setLabel] = useState("…");

  useEffect(() => {
    let cancelled = false;
    api
      .getWallet()
      .then((w) => !cancelled && setLabel(describe(w)))
      .catch(() => !cancelled && setLabel("AI account"));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <button
      onClick={onOpen}
      title="Who pays for AI calls"
      className="shrink-0 rounded-full bg-stone-100 px-3 py-1 text-xs text-stone-600 hover:bg-stone-200"
      data-testid="wallet-badge"
    >
      {label}
    </button>
  );
}
