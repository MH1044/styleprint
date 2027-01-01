export const FAKE_APP_TOKEN: string;
export interface FakePublikState {
  claimed: boolean;
  plan: { kind: string; label: string | null } | null;
  refuse: Record<string, "drop" | { status: number; body: unknown }>;
  installs: Record<string, unknown>[];
  keys: Map<string, string>;
  events: { event: string; app: string; app_version: string; install_id: string; signed: boolean }[];
  reports: {
    appSlug: string | null;
    surface: string | null;
    appVersion: string | null;
    description: string | null;
    email: string | null;
    screenshots: number;
    signed: boolean;
  }[];
  calls: { model: string; authorization: string }[];
  walletReads: number;
}
export interface FakePublik {
  origin: string;
  state: FakePublikState;
  env: Record<string, string>;
  close(): Promise<void>;
}
export function startFakePublik(options?: {
  port?: number;
  claimed?: boolean;
  plan?: FakePublikState["plan"];
}): Promise<FakePublik>;
export function withoutPublik(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
