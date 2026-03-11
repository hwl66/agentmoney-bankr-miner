import { clamp, sleep } from "./util.js";

export type HttpResult<T> = {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  json?: T;
  text?: string;
};

export type RetryContext<T> = {
  attempt: number;
  maxAttempts: number;
  url: string;
  init: RequestInit;
  res?: Response;
  result?: HttpResult<T>;
  err?: unknown;
};

export type RequestOptions<T> = {
  timeoutMs?: number;
  maxAttempts?: number;
  shouldRetry?: (ctx: RetryContext<T>) => boolean;
  getDelayMs?: (ctx: RetryContext<T>) => number;
  signal?: AbortSignal;
};

function headersToRecord(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of h.entries()) out[k] = v;
  return out;
}

async function readBody<T>(res: Response): Promise<Pick<HttpResult<T>, "json" | "text">> {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    try {
      const json = (await res.json()) as T;
      return { json };
    } catch {
      // fall through
    }
  }
  try {
    const text = await res.text();
    return { text };
  } catch {
    return {};
  }
}

export async function requestJson<T>(
  url: string,
  init: RequestInit,
  opts?: RequestOptions<T>,
): Promise<HttpResult<T>> {
  const maxAttempts = clamp(opts?.maxAttempts ?? 1, 1, 50);
  const timeoutMs = opts?.timeoutMs ?? 30_000;
  const shouldRetry =
    opts?.shouldRetry ??
    ((ctx: RetryContext<T>) => {
      const status = ctx.result?.status;
      return status === 429 || (status !== undefined && status >= 500) || !!ctx.err;
    });
  const getDelayMs =
    opts?.getDelayMs ??
    ((ctx: RetryContext<T>) => {
      const attempt = ctx.attempt;
      const base = Math.min(60_000, 1000 * 2 ** (attempt - 1));
      const jitter = base * (Math.random() * 0.25);
      return base + jitter;
    });

  let last: HttpResult<T> | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timeout);
      opts?.signal?.removeEventListener("abort", onAbort);

      const body = await readBody<T>(res);
      const result: HttpResult<T> = {
        ok: res.ok,
        status: res.status,
        headers: headersToRecord(res.headers),
        ...body,
      };
      last = result;
      if (res.ok) return result;

      const ctx: RetryContext<T> = { attempt, maxAttempts, url, init, res, result };
      if (attempt < maxAttempts && shouldRetry(ctx)) {
        const delay = getDelayMs(ctx);
        await sleep(delay, opts?.signal);
        continue;
      }
      return result;
    } catch (err) {
      clearTimeout(timeout);
      opts?.signal?.removeEventListener("abort", onAbort);
      const ctx: RetryContext<T> = { attempt, maxAttempts, url, init, err, result: last };
      if (attempt < maxAttempts && shouldRetry(ctx)) {
        const delay = getDelayMs(ctx);
        await sleep(delay, opts?.signal);
        continue;
      }
      throw err;
    }
  }
  return last ?? { ok: false, status: 0, headers: {}, text: "unknown error" };
}

