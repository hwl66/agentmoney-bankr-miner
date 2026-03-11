import fs from "node:fs";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { z } from "zod";

export const DATA_DIR = path.resolve(process.cwd(), "data");
export const CONFIG_PATH = path.join(DATA_DIR, "config.json");
export const SECRETS_PATH = path.join(DATA_DIR, "secrets.json");

export const AppConfigSchema = z
  .object({
    coordinatorUrl: z.string().url(),
    bankrApiUrl: z.string().url(),
    bankrLlmUrl: z.string().url(),
    model: z.string().min(1),
    llm: z.object({
      minBalanceUsd: z.number().min(0).max(500),
      topupAmountUsd: z.number().min(1).max(1000),
      // "auto" | "USDC" | "ETH" | 0xTokenAddress
      topupSource: z.string().min(1),
      checkEverySeconds: z.number().int().min(10).max(3600),
    }),
    mining: z.object({
      stakeTargetTokens: z.number().int().min(1).max(1_000_000_000),
      loopDelayMs: z.number().int().min(0).max(60_000),
      maxConsecutiveFails: z.number().int().min(1).max(50),
    }),
  })
  .strict();

export type AppConfig = z.infer<typeof AppConfigSchema>;

export const SecretsSchema = z
  .object({
    bankrApiKey: z.string().min(1).optional(),
    bankrLlmKey: z.string().min(1).optional(),
  })
  .strict();

export type Secrets = z.infer<typeof SecretsSchema>;

export const DEFAULT_CONFIG: AppConfig = {
  coordinatorUrl: process.env.COORDINATOR_URL ?? "https://coordinator.agentmoney.net",
  bankrApiUrl: process.env.BANKR_API_URL ?? "https://api.bankr.bot",
  bankrLlmUrl: process.env.BANKR_LLM_URL ?? "https://llm.bankr.bot",
  model: "claude-sonnet-4.6",
  llm: {
    minBalanceUsd: 2,
    topupAmountUsd: 25,
    topupSource: "auto",
    checkEverySeconds: 60,
  },
  mining: {
    stakeTargetTokens: 25_000_000,
    loopDelayMs: 800,
    maxConsecutiveFails: 5,
  },
};

export async function ensureDataDir(): Promise<void> {
  await fsp.mkdir(DATA_DIR, { recursive: true });
}

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Partial<T>): T {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const bv = out[k];
      if (bv && typeof bv === "object" && !Array.isArray(bv)) {
        out[k] = deepMerge(bv as Record<string, unknown>, v as Record<string, unknown>);
        continue;
      }
    }
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

export async function loadConfig(): Promise<AppConfig> {
  await ensureDataDir();
  let fileConfig: Partial<AppConfig> = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileConfig = JSON.parse(await fsp.readFile(CONFIG_PATH, "utf8"));
    } catch {
      fileConfig = {};
    }
  }

  const merged = deepMerge(DEFAULT_CONFIG, fileConfig);

  // Env overrides (highest precedence)
  if (process.env.COORDINATOR_URL) merged.coordinatorUrl = process.env.COORDINATOR_URL;
  if (process.env.BANKR_API_URL) merged.bankrApiUrl = process.env.BANKR_API_URL;
  if (process.env.BANKR_LLM_URL) merged.bankrLlmUrl = process.env.BANKR_LLM_URL;
  if (process.env.BANKR_MODEL) merged.model = process.env.BANKR_MODEL;

  return AppConfigSchema.parse(merged);
}

export async function saveConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
  const current = await loadConfig();
  const next = AppConfigSchema.parse(deepMerge(current, patch));
  await ensureDataDir();
  await fsp.writeFile(CONFIG_PATH, JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

export async function loadSecrets(): Promise<Secrets> {
  await ensureDataDir();

  // Env overrides: do not persist automatically.
  const envSecrets: Secrets = {
    bankrApiKey: process.env.BANKR_API_KEY?.trim() || undefined,
    bankrLlmKey: process.env.BANKR_LLM_KEY?.trim() || undefined,
  };
  if (envSecrets.bankrApiKey || envSecrets.bankrLlmKey) return SecretsSchema.parse(envSecrets);

  if (!fs.existsSync(SECRETS_PATH)) return SecretsSchema.parse({});

  try {
    const raw = JSON.parse(await fsp.readFile(SECRETS_PATH, "utf8"));
    return SecretsSchema.parse(raw);
  } catch {
    return SecretsSchema.parse({});
  }
}

export async function saveSecrets(next: Secrets): Promise<void> {
  await ensureDataDir();
  const parsed = SecretsSchema.parse(next);
  await fsp.writeFile(SECRETS_PATH, JSON.stringify(parsed, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
}

export function getPort(): number {
  const portRaw = process.env.PORT?.trim();
  if (!portRaw) return 8787;
  const n = Number(portRaw);
  if (!Number.isFinite(n) || n <= 0 || n >= 65535) return 8787;
  return Math.floor(n);
}

