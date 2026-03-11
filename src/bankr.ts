import { requestJson } from "./http.js";

export type BankrUserInfoResponse = {
  success: boolean;
  wallets: { chain: string; address: string }[];
};

export type BankrBalancesResponse = {
  success: boolean;
  evmAddress: string;
  balances: Record<
    string,
    {
      nativeBalance: string;
      nativeUsd: string;
      total: string;
      tokenBalances: Array<{
        network: string;
        token: {
          balance: number;
          balanceUSD: number;
          baseToken: {
            name: string;
            address: string;
            symbol: string;
            price: number;
            imgUrl: string;
            decimals: number;
          };
        };
      }>;
    }
  >;
};

export type BankrPromptResponse = {
  success: boolean;
  jobId: string;
  threadId?: string;
  status: string;
  message: string;
};

export type BankrJobStatusResponse = {
  success: boolean;
  jobId: string;
  threadId?: string;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  prompt: string;
  response?: string;
  error?: string;
  richData?: unknown[];
  transactions?: unknown[];
};

export type BankrSignRequest = {
  signatureType: "personal_sign";
  message: string;
};

export type BankrSignResponse = {
  success: boolean;
  signature?: string;
  signer: string;
  error?: string;
};

export type BankrSubmitRequest = {
  transaction: {
    to: string;
    chainId: number;
    value?: string;
    data?: string;
    gas?: string;
    gasPrice?: string;
    maxFeePerGas?: string;
    maxPriorityFeePerGas?: string;
    nonce?: number;
  };
  description?: string;
  waitForConfirmation?: boolean;
};

export type BankrSubmitResponse = {
  success: boolean;
  transactionHash?: string;
  status?: "success" | "reverted" | "pending";
  blockNumber?: string;
  gasUsed?: string;
  signer: string;
  chainId: number;
  error?: string;
};

export class BankrClient {
  constructor(
    private readonly apiUrl: string,
    private readonly apiKey: string,
  ) {}

  private headers(): Record<string, string> {
    return {
      "X-API-Key": this.apiKey,
      "Content-Type": "application/json",
      "User-Agent": "agentmoney-bankr-miner/0.1.0",
    };
  }

  async getMe(): Promise<BankrUserInfoResponse> {
    const res = await requestJson<BankrUserInfoResponse>(
      `${this.apiUrl}/agent/me`,
      { method: "GET", headers: this.headers() },
      { timeoutMs: 15_000, maxAttempts: 3 },
    );
    if (!res.ok) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Bankr /agent/me failed: ${msg}`);
    }
    return res.json!;
  }

  async getBalances(chains?: string[]): Promise<BankrBalancesResponse> {
    const qs = chains?.length ? `?chains=${encodeURIComponent(chains.join(","))}` : "";
    const res = await requestJson<BankrBalancesResponse>(
      `${this.apiUrl}/agent/balances${qs}`,
      { method: "GET", headers: this.headers() },
      { timeoutMs: 20_000, maxAttempts: 3 },
    );
    if (!res.ok) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Bankr /agent/balances failed: ${msg}`);
    }
    return res.json!;
  }

  async signPersonal(message: string): Promise<string> {
    const res = await requestJson<BankrSignResponse>(
      `${this.apiUrl}/agent/sign`,
      { method: "POST", headers: this.headers(), body: JSON.stringify({ signatureType: "personal_sign", message } satisfies BankrSignRequest) },
      { timeoutMs: 20_000, maxAttempts: 3 },
    );
    if (!res.ok || !res.json?.success || !res.json.signature) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Bankr /agent/sign failed: ${msg}`);
    }
    return res.json.signature;
  }

  async submitTx(req: BankrSubmitRequest): Promise<BankrSubmitResponse> {
    const res = await requestJson<BankrSubmitResponse>(
      `${this.apiUrl}/agent/submit`,
      { method: "POST", headers: this.headers(), body: JSON.stringify(req) },
      { timeoutMs: 120_000, maxAttempts: 2 },
    );
    if (!res.ok || !res.json?.success) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Bankr /agent/submit failed: ${msg}`);
    }
    return res.json!;
  }

  async prompt(prompt: string, threadId?: string): Promise<BankrPromptResponse> {
    const body = { prompt, ...(threadId ? { threadId } : {}) };
    const res = await requestJson<BankrPromptResponse>(
      `${this.apiUrl}/agent/prompt`,
      { method: "POST", headers: this.headers(), body: JSON.stringify(body) },
      { timeoutMs: 30_000, maxAttempts: 2 },
    );
    if (!res.ok || !res.json?.success) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Bankr /agent/prompt failed: ${msg}`);
    }
    return res.json!;
  }

  async getJob(jobId: string): Promise<BankrJobStatusResponse> {
    const res = await requestJson<BankrJobStatusResponse>(
      `${this.apiUrl}/agent/job/${encodeURIComponent(jobId)}`,
      { method: "GET", headers: this.headers() },
      { timeoutMs: 20_000, maxAttempts: 3 },
    );
    if (!res.ok || !res.json?.success) {
      const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
      throw new Error(`Bankr /agent/job failed: ${msg}`);
    }
    return res.json!;
  }

  resolveBaseEvmAddress(me: BankrUserInfoResponse): string {
    const base = me.wallets.find((w) => w.chain.toLowerCase() === "base");
    if (base?.address) return base.address;
    const evm = me.wallets.find((w) => w.chain.toLowerCase().includes("base"));
    if (evm?.address) return evm.address;
    if (me.wallets[0]?.address) return me.wallets[0].address;
    throw new Error("No wallet address found in Bankr /agent/me response");
  }
}

