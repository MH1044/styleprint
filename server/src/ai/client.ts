import OpenAI from "openai";
import type { AiUsageHeaders, ChatCompletionRequest, ChatCompletionResult, EmbeddingResult } from "@styleprint/shared";
import { PublikPaymentError } from "@styleprint/shared";
import { isMockMode, publikApiBaseUrl, publikApiKey } from "../env.js";
import { readCredentialFile } from "./credentials.js";
import { mockChatCompletion } from "./mock.js";
import { defaultBaseUrl, readCredential, readWallet } from "./publik.js";

export type CredentialSource = "own-key" | "env" | "install-file";

export class NoCredentialsError extends Error {
  constructor() {
    super("No key to use for AI calls. Add your own key, or use your publik account.");
    this.name = "NoCredentialsError";
  }
}

interface ResolvedCredentials {
  source: CredentialSource;
  apiKey: string;
  baseURL: string;
}

/**
 * Who pays for an AI call: the user's own key, unless they chose their publik
 * account; then PUBLIK_API_KEY from the environment; then this computer's
 * publik key. Somebody who chose their own key and has none saved is asked
 * again rather than charged on publik. Mock mode is checked by the caller
 * before this function runs.
 */
export function resolveCredentials(): ResolvedCredentials {
  const own = readCredentialFile();
  const publik = readCredential();
  const envKey = publikApiKey();

  if (own?.userKey && publik?.choice !== "publik") {
    return { source: "own-key", apiKey: own.userKey, baseURL: own.userBaseUrl || publikApiBaseUrl() || defaultBaseUrl() };
  }
  if (envKey) {
    return { source: "env", apiKey: envKey, baseURL: publikApiBaseUrl() ?? defaultBaseUrl() };
  }
  if (publik && publik.choice !== "own_key") {
    return { source: "install-file", apiKey: publik.key, baseURL: publikApiBaseUrl() ?? (publik.base_url || defaultBaseUrl()) };
  }
  throw new NoCredentialsError();
}

function extractUsageHeaders(headers: Headers): AiUsageHeaders {
  const num = (name: string): number | null => {
    const value = headers.get(name);
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    model: headers.get("x-publik-model"),
    chargeMicros: num("x-publik-charge-micros"),
    balanceAfterMicros: num("x-publik-balance-after-micros"),
    weeklyUsageMicros: num("x-publik-weekly-usage-micros"),
    weeklyBudgetMicros: num("x-publik-weekly-budget-micros"),
    resetAt: headers.get("x-publik-reset-at"),
  };
}

interface PaymentErrorBody {
  message?: unknown;
  top_up_url?: unknown;
  why?: unknown;
  features?: unknown;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** A 402's message, its one link, and the listing's reason for needing credit when publik gives it. */
function toPaymentError(body: PaymentErrorBody, source: CredentialSource): PublikPaymentError {
  return new PublikPaymentError(text(body.message) ?? "Payment required.", text(body.top_up_url), {
    source: source === "own-key" ? "own-key" : "publik",
    why: text(body.why),
    features: Array.isArray(body.features) ? body.features.map(text).filter((f): f is string => f !== null) : [],
  });
}

function toPublikError(err: unknown, source: CredentialSource): unknown {
  if (!err || typeof err !== "object" || !("status" in err)) return err;
  const { status, error } = err as { status?: number; error?: PaymentErrorBody & { error?: PaymentErrorBody } };
  if (status === 402) return toPaymentError(error?.error ?? error ?? {}, source);
  if (status === 401 && source === "install-file") {
    return new Error("publik no longer accepts this computer's key. Close Styleprint and open it again to sign in.");
  }
  return err;
}

function buildClient(): { client: OpenAI; source: CredentialSource } {
  const creds = resolveCredentials();
  return { client: new OpenAI({ apiKey: creds.apiKey, baseURL: creds.baseURL }), source: creds.source };
}

export async function chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResult> {
  if (isMockMode()) return mockChatCompletion(request);

  const { client, source } = buildClient();
  try {
    const { data, response } = await client.chat.completions
      .create({
        model: request.tier,
        temperature: request.temperature,
        messages: [
          ...(request.system ? [{ role: "system" as const, content: request.system }] : []),
          { role: "user" as const, content: request.prompt },
        ],
      })
      .withResponse();

    const text = data.choices[0]?.message?.content ?? "";
    return { text, usage: extractUsageHeaders(response.headers) };
  } catch (err) {
    throw toPublikError(err, source);
  }
}

/** Primary embeddings path. Throws in mock mode so the embeddings module falls back to local TF-IDF. */
export async function createEmbeddings(texts: string[]): Promise<EmbeddingResult> {
  if (isMockMode()) {
    throw new Error("embeddings unavailable in mock mode; fall back to TF-IDF");
  }

  const { client, source } = buildClient();
  try {
    const { data, response } = await client.embeddings
      .create({ model: "publik-embed", input: texts })
      .withResponse();
    const vectors = data.data.map((d) => d.embedding as number[]);
    return { vectors, usage: extractUsageHeaders(response.headers), source: "publik" };
  } catch (err) {
    throw toPublikError(err, source);
  }
}

export interface WalletStatus {
  source: "mock" | "publik" | "own-key";
  handle: string | null;
  planLabel: string | null;
  /** 0 to 100 of the plan's month left; null without a plan. */
  planPercentLeft: number | null;
  /** 0 to 100 of prepaid money left; null without any. */
  creditPercentLeft: number | null;
}

const percent = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(100, Math.max(0, value))) : null;

/** What the header shows about who pays and how much is left: a share, never an amount of money. */
export async function getWallet(): Promise<WalletStatus> {
  const nothing = { handle: null, planLabel: null, planPercentLeft: null, creditPercentLeft: null };
  if (isMockMode()) return { ...nothing, source: "mock" };

  const creds = resolveCredentials();
  if (creds.source === "own-key") return { ...nothing, source: "own-key" };

  const { status, wallet, message } = await readWallet(creds.apiKey);
  if (!wallet) throw new Error(message ?? `publik could not say what is left (${status}).`);
  const hasPlan = wallet.plan.kind === "plan";
  return {
    source: "publik",
    handle: wallet.account?.handle ?? null,
    planLabel: hasPlan ? wallet.plan.label : null,
    planPercentLeft: hasPlan ? percent(wallet.remaining_percent) : null,
    creditPercentLeft: percent(wallet.prepaid_remaining_percent),
  };
}
