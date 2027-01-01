import type {
  DocNode,
  PaymentDetails,
  Profile,
  Sample,
  VoiceDocument,
  ParagraphRecord,
  PipelineRunResult,
  Tag,
  VersionRecord,
  VersionSummary,
} from "@styleprint/shared";
import { noteFailure } from "../publik/BugButton.js";

export interface LearningStatus {
  decisionsLogged: number;
  untilNextCardUpdate: number;
  allowedWords: string[];
  favouritePhrases: string[];
  cardUpdatedAt: string | null;
}

export interface CardRefresh {
  refreshed: boolean;
  decisionsUsed: number;
  error?: string;
}

const BASE = "/api";

/** An AI call answered 402: App.tsx shows who was asked to pay, why, and what to do about it. */
export interface PaymentNeeded extends PaymentDetails {
  message: string;
  topUpUrl: string | null;
}
export const PAYMENT_NEEDED = "styleprint:payment-needed";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The error a failed call throws. It is also noted for a bug report, as an address and a status. */
async function failed(path: string, response: Response, fallback: string): Promise<ApiError> {
  noteFailure(path, response.status);
  const body = (await response.json().catch(() => null)) as {
    error?: { type?: string; message?: string; top_up_url?: string | null } & Partial<PaymentDetails>;
  } | null;
  const error = body?.error;
  const message = error?.message ?? fallback;
  if (error?.type === "sign_in_required") window.location.replace("/gate.html");
  if (response.status === 402) {
    const detail: PaymentNeeded = {
      message,
      topUpUrl: error?.top_up_url ?? null,
      source: error?.source ?? "publik",
      why: error?.why ?? null,
      features: error?.features ?? [],
    };
    window.dispatchEvent(new CustomEvent(PAYMENT_NEEDED, { detail }));
  }
  return new ApiError(response.status, message);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) throw await failed(path, response, `request failed: ${response.status}`);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  listProfiles: () => request<Profile[]>("/profiles"),
  createProfile: (name: string) => request<Profile>("/profiles", { method: "POST", body: JSON.stringify({ name }) }),
  getProfile: (id: string) => request<Profile>(`/profiles/${id}`),
  getMeter: (id: string) =>
    request<{ totalWords: number; sampleCount: number; band: string; minSampleWords: number }>(
      `/profiles/${id}/meter`
    ),
  buildStyle: (id: string) =>
    request<{ styleJson: unknown; styleCard: string; embeddings: { source: string; count: number } }>(
      `/profiles/${id}/build-style`,
      { method: "POST" }
    ),

  listSamples: (profileId: string) => request<Sample[]>(`/ingest/${profileId}/samples`),
  uploadFile: async (profileId: string, file: File, tag: Tag) => {
    const form = new FormData();
    form.append("file", file);
    form.append("tag", tag);
    const response = await fetch(`${BASE}/ingest/${profileId}/upload`, { method: "POST", body: form });
    if (!response.ok) throw await failed(`/ingest/${profileId}/upload`, response, "upload failed");
    return response.json();
  },
  pasteText: (profileId: string, title: string, text: string, tag: Tag) =>
    request(`/ingest/${profileId}/paste`, { method: "POST", body: JSON.stringify({ title, text, tag }) }),

  createDocument: (profileId: string, title: string, draftText: string) =>
    request<VoiceDocument>("/documents", { method: "POST", body: JSON.stringify({ profileId, title, draftText }) }),
  getDocument: (id: string) => request<{ document: VoiceDocument; paragraphs: ParagraphRecord[] }>(`/documents/${id}`),
  rewriteDocument: (id: string, highFidelity: boolean) =>
    request<PipelineRunResult>(`/documents/${id}/rewrite`, {
      method: "POST",
      body: JSON.stringify({ highFidelity }),
    }),
  selectionRewrite: (id: string, text: string, action: string) =>
    request<{ text: string; chargeMicros: number }>(`/documents/${id}/selection-rewrite`, {
      method: "POST",
      body: JSON.stringify({ text, action }),
    }),
  voiceCheck: (id: string, text: string) =>
    request<{ score: number; furthest: { label: string; current: number; target: number; diff: number }[] }>(
      `/documents/${id}/voice-check`,
      { method: "POST", body: JSON.stringify({ text }) }
    ),
  getEditor: (id: string) => request<{ editorJson: DocNode }>(`/documents/${id}/editor`),
  saveEditor: (id: string, editorJson: unknown, voiceMatch: number | null) =>
    request(`/documents/${id}/editor`, { method: "PUT", body: JSON.stringify({ editorJson, voiceMatch }) }),
  listVersions: (id: string) => request<VersionSummary[]>(`/documents/${id}/versions`),
  getVersion: (id: string, versionId: string) => request<VersionRecord>(`/documents/${id}/versions/${versionId}`),
  saveVersion: (id: string, label: string) =>
    request<VersionRecord>(`/documents/${id}/versions`, { method: "POST", body: JSON.stringify({ label }) }),
  restoreVersion: (id: string, versionId: string) =>
    request<{ editorJson: DocNode }>(`/documents/${id}/versions/${versionId}/restore`, { method: "POST" }),

  getQueue: (documentId: string) => request<{ queue: ParagraphRecord[]; total: number }>(`/wizard/${documentId}/queue`),
  keep: (documentId: string, paragraphId: string) =>
    request(`/wizard/${documentId}/paragraphs/${paragraphId}/keep`, { method: "POST" }),
  revert: (documentId: string, paragraphId: string) =>
    request<{ final: string }>(`/wizard/${documentId}/paragraphs/${paragraphId}/revert`, { method: "POST" }),
  editParagraph: (documentId: string, paragraphId: string, text: string) =>
    request<{ final: string }>(`/wizard/${documentId}/paragraphs/${paragraphId}/edit`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  blend: (documentId: string, paragraphId: string, ratio: number) =>
    request<{ final: string }>(`/wizard/${documentId}/paragraphs/${paragraphId}/blend`, {
      method: "POST",
      body: JSON.stringify({ ratio }),
    }),
  retry: (documentId: string, paragraphId: string, steer: string) =>
    request<{ final: string; confidence: number; chargeMicros: number }>(
      `/wizard/${documentId}/paragraphs/${paragraphId}/retry`,
      { method: "POST", body: JSON.stringify({ steer }) }
    ),
  wizardSummary: (documentId: string) =>
    request<{
      counts: Record<string, number>;
      totalDecisions: number;
      voiceMatch: number | null;
      remaining: number;
      learning: LearningStatus | null;
    }>(`/wizard/${documentId}/summary`),
  finishWizard: (documentId: string) =>
    request<{ cardRefresh: CardRefresh }>(`/wizard/${documentId}/finish`, { method: "POST" }),

  exportUrl: (documentId: string, format: string, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    return `${BASE}/export/${documentId}/${format}${query ? `?${query}` : ""}`;
  },

  getWallet: () =>
    request<{
      source: "mock" | "publik" | "own-key";
      handle: string | null;
      planLabel: string | null;
      planPercentLeft: number | null;
      creditPercentLeft: number | null;
    }>("/wallet"),
  getCredentialStatus: () =>
    request<{ mock: boolean; hasCredentials: boolean; source: "mock" | "own-key" | "env" | "install-file" | "none"; hasOwnKey: boolean }>(
      "/wallet/credential-status"
    ),
  setOwnKey: (apiKey: string, baseUrl?: string) =>
    request("/wallet/own-key", { method: "POST", body: JSON.stringify({ apiKey, baseUrl }) }),
  clearOwnKey: () => request("/wallet/own-key", { method: "DELETE" }),
  choosePayer: (choice: "publik" | "own_key") => request("/wallet/choice", { method: "POST", body: JSON.stringify({ choice }) }),
  /** Opens publik's plan page inside the app; answers once it has closed. */
  getPlan: () => request<{ openUrl: string | null }>("/wallet/plan", { method: "POST" }),
};
