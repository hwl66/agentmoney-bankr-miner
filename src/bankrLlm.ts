import { requestJson } from "./http.js";

export type GatewayModel = {
  id: string;
  owned_by: string;
  name?: string;
  pricing?: {
    input: number;
    output: number;
    cache_read?: number;
    cache_write?: number;
  };
};

export type ModelsResponse = {
  object: "list";
  data: GatewayModel[];
};

export type CreditsResponse = {
  balanceUsd: number;
};

export type CreditsTopupResponse = {
  creditsGranted: number;
  newBalance: number;
  txHash?: string;
};

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type ChatCompletionsResponse = {
  choices?: Array<{
    message?: { content?: string | Array<{ type: string; text?: string }> };
  }>;
  error?: { message?: string };
};

export async function listModels(llmUrl: string, llmKey: string): Promise<GatewayModel[]> {
  const res = await requestJson<ModelsResponse>(
    `${llmUrl}/v1/models`,
    {
      method: "GET",
      headers: { "X-API-Key": llmKey, "User-Agent": "agentmoney-bankr-miner/0.1.0" },
    },
    { timeoutMs: 10_000, maxAttempts: 2 },
  );
  if (!res.ok || !res.json?.data) {
    const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
    throw new Error(`LLM Gateway /v1/models failed: ${msg}`);
  }
  return res.json.data;
}

export async function getCredits(llmUrl: string, llmKey: string): Promise<number> {
  const res = await requestJson<CreditsResponse>(
    `${llmUrl}/v1/credits`,
    {
      method: "GET",
      headers: { "X-API-Key": llmKey, "User-Agent": "agentmoney-bankr-miner/0.1.0" },
    },
    { timeoutMs: 10_000, maxAttempts: 2 },
  );

  if (res.status === 402) return 0;
  if (!res.ok || typeof res.json?.balanceUsd !== "number") {
    const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
    throw new Error(`LLM Gateway /v1/credits failed: ${msg}`);
  }
  return res.json.balanceUsd;
}

export async function topupCredits(
  apiUrl: string,
  apiKey: string,
  body: { amountUsd: number; sourceToken?: string },
): Promise<CreditsTopupResponse> {
  const res = await requestJson<CreditsTopupResponse>(
    `${apiUrl}/llm/credits/topup`,
    {
      method: "POST",
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
        "User-Agent": "agentmoney-bankr-miner/0.1.0",
      },
      body: JSON.stringify(body),
    },
    { timeoutMs: 90_000, maxAttempts: 2 },
  );

  if (!res.ok || typeof res.json?.newBalance !== "number") {
    const msg = res.json ? JSON.stringify(res.json) : res.text ?? `HTTP ${res.status}`;
    throw new Error(`Bankr credits topup failed: ${msg}`);
  }
  return res.json;
}

export async function chatCompletion(opts: {
  llmUrl: string;
  llmKey: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; content: string; status: number; raw?: ChatCompletionsResponse }> {
  const url = `${opts.llmUrl}/v1/chat/completions`;
  const res = await requestJson<ChatCompletionsResponse>(
    url,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.llmKey}`,
        "Content-Type": "application/json",
        "User-Agent": "agentmoney-bankr-miner/0.1.0",
      },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        temperature: opts.temperature ?? 0,
        max_tokens: opts.maxTokens ?? 1024,
      }),
    },
    {
      timeoutMs: 300_000,
      maxAttempts: 3,
      signal: opts.signal,
      shouldRetry: (ctx) => {
        const status = ctx.result?.status;
        // Do not retry auth/credits errors here.
        if (status === 401 || status === 403 || status === 402) return false;
        return status === 429 || (status !== undefined && status >= 500) || !!ctx.err;
      },
      getDelayMs: (ctx) => {
        const status = ctx.result?.status;
        if (status === 429) {
          // 30–60s
          return 30_000 + Math.random() * 30_000;
        }
        // 5xx: 30s fixed, max 2 retries
        return 30_000;
      },
    },
  );

  const content = extractContent(res.json);
  return { ok: res.ok, content, status: res.status, raw: res.json };
}

function extractContent(body?: ChatCompletionsResponse): string {
  const choice = body?.choices?.[0];
  const msg = choice?.message?.content;
  if (typeof msg === "string") return msg;
  if (Array.isArray(msg)) {
    const texts = msg
      .map((p) => (typeof p?.text === "string" ? p.text : ""))
      .filter(Boolean);
    if (texts.length) return texts.join("");
  }
  const err = body?.error?.message;
  if (err) return err;
  return "";
}
