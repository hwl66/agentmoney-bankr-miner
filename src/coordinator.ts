import { requestJson } from "./http.js";

export type CoordinatorTx = {
  to: string;
  chainId: number;
  value: string;
  data: string;
};

export type AuthNonceResponse = {
  miner: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  message: string;
};

export type AuthVerifyResponse = {
  token: string;
};

export type ChallengeResponse = {
  epochId: string;
  challengeId: string;
  creditsPerSolve: number;
  doc: string;
  questions: string[];
  constraints: string[];
  companies: string[];
  solveInstructions?: string;
  proposal?: unknown;
};

export type SubmitRequest = {
  miner: string;
  challengeId: string;
  artifact: string;
  nonce: string;
  pool?: boolean;
};

export type SubmitResponse = {
  pass: boolean;
  failedConstraintIndices?: number[];
  receipt?: unknown;
  signature?: string;
  transaction?: CoordinatorTx;
  mode?: "eoa" | "pool";
  calldata?: string;
  rawCalldata?: string;
  wrappedTransaction?: CoordinatorTx;
  error?: string;
};

export type CalldataResponse = {
  calldata: string;
  transaction: CoordinatorTx;
};

function coordinatorBackoffMs(attempt: number, retryAfterSeconds?: number): number {
  const schedule = [2000, 4000, 8000, 16000, 30000, 60000];
  const base = schedule[Math.min(schedule.length - 1, attempt - 1)] ?? 60_000;
  const ra = retryAfterSeconds ? retryAfterSeconds * 1000 : 0;
  const step = Math.max(base, ra);
  const jitter = step * (Math.random() * 0.25);
  return step + jitter;
}

export class CoordinatorClient {
  constructor(private readonly baseUrl: string) {}

  async authNonce(miner: string, signal?: AbortSignal): Promise<AuthNonceResponse> {
    const res = await requestJson<AuthNonceResponse>(
      `${this.baseUrl}/v1/auth/nonce`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ miner }),
      },
      {
        timeoutMs: 20_000,
        maxAttempts: 6,
        signal,
        shouldRetry: (ctx) => {
          const s = ctx.result?.status;
          // Retry 429/5xx/timeouts only.
          return s === 429 || (s !== undefined && s >= 500) || !!ctx.err;
        },
        getDelayMs: (ctx) => {
          const retryAfterSeconds =
            typeof (ctx.result?.json as any)?.retryAfterSeconds === "number"
              ? (ctx.result?.json as any).retryAfterSeconds
              : undefined;
          return coordinatorBackoffMs(ctx.attempt, retryAfterSeconds);
        },
      },
    );
    if (!res.ok || !res.json?.message) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Coordinator /v1/auth/nonce failed: ${msg}`);
    }
    return res.json;
  }

  async authVerify(args: { miner: string; message: string; signature: string }, signal?: AbortSignal): Promise<AuthVerifyResponse> {
    const res = await requestJson<AuthVerifyResponse>(
      `${this.baseUrl}/v1/auth/verify`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      },
      {
        timeoutMs: 20_000,
        maxAttempts: 6,
        signal,
        shouldRetry: (ctx) => {
          const s = ctx.result?.status;
          // Retry 429/5xx/timeouts only.
          return s === 429 || (s !== undefined && s >= 500) || !!ctx.err;
        },
        getDelayMs: (ctx) => {
          const retryAfterSeconds =
            typeof (ctx.result?.json as any)?.retryAfterSeconds === "number"
              ? (ctx.result?.json as any).retryAfterSeconds
              : undefined;
          return coordinatorBackoffMs(ctx.attempt, retryAfterSeconds);
        },
      },
    );
    if (!res.ok || !res.json?.token) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Coordinator /v1/auth/verify failed: ${msg}`);
    }
    return res.json;
  }

  async challenge(args: { miner: string; nonce: string; token: string }, signal?: AbortSignal): Promise<{ status: number; json?: ChallengeResponse; text?: string }> {
    const res = await requestJson<ChallengeResponse>(
      `${this.baseUrl}/v1/challenge?miner=${encodeURIComponent(args.miner)}&nonce=${encodeURIComponent(args.nonce)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${args.token}` },
      },
      {
        timeoutMs: 30_000,
        maxAttempts: 6,
        signal,
        shouldRetry: (ctx) => {
          const s = ctx.result?.status;
          // Retry transport + 429 + 5xx only.
          return s === 429 || (s !== undefined && s >= 500) || !!ctx.err;
        },
        getDelayMs: (ctx) => {
          const retryAfterSeconds =
            typeof (ctx.result?.json as any)?.retryAfterSeconds === "number"
              ? (ctx.result?.json as any).retryAfterSeconds
              : undefined;
          return coordinatorBackoffMs(ctx.attempt, retryAfterSeconds);
        },
      },
    );
    return { status: res.status, json: res.json, text: res.text };
  }

  async submit(args: { token: string; body: SubmitRequest }, signal?: AbortSignal): Promise<{ status: number; json?: SubmitResponse; text?: string }> {
    const res = await requestJson<SubmitResponse>(
      `${this.baseUrl}/v1/submit`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${args.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args.body),
      },
      {
        timeoutMs: 30_000,
        maxAttempts: 6,
        signal,
        shouldRetry: (ctx) => {
          const s = ctx.result?.status;
          // Retry transport + 429 + 5xx only.
          return s === 429 || (s !== undefined && s >= 500) || !!ctx.err;
        },
        getDelayMs: (ctx) => {
          const retryAfterSeconds =
            typeof (ctx.result?.json as any)?.retryAfterSeconds === "number"
              ? (ctx.result?.json as any).retryAfterSeconds
              : undefined;
          return coordinatorBackoffMs(ctx.attempt, retryAfterSeconds);
        },
      },
    );
    return { status: res.status, json: res.json, text: res.text };
  }

  async stakeApproveCalldata(amountWei: string, signal?: AbortSignal): Promise<CalldataResponse> {
    const res = await requestJson<CalldataResponse>(
      `${this.baseUrl}/v1/stake-approve-calldata?amount=${encodeURIComponent(amountWei)}`,
      { method: "GET" },
      { timeoutMs: 20_000, maxAttempts: 6, signal, getDelayMs: (ctx) => coordinatorBackoffMs(ctx.attempt) },
    );
    if (!res.ok || !res.json?.transaction?.to) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Coordinator stake-approve-calldata failed: ${msg}`);
    }
    return res.json;
  }

  async stakeCalldata(amountWei: string, signal?: AbortSignal): Promise<CalldataResponse> {
    const res = await requestJson<CalldataResponse>(
      `${this.baseUrl}/v1/stake-calldata?amount=${encodeURIComponent(amountWei)}`,
      { method: "GET" },
      { timeoutMs: 20_000, maxAttempts: 6, signal, getDelayMs: (ctx) => coordinatorBackoffMs(ctx.attempt) },
    );
    if (!res.ok || !res.json?.transaction?.to) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Coordinator stake-calldata failed: ${msg}`);
    }
    return res.json;
  }
}

