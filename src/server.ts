import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPort, loadConfig, loadSecrets, saveConfig, saveSecrets, DATA_DIR } from "./config.js";
import { Logger, isLogPersistenceWritable } from "./logger.js";
import { Miner } from "./miner.js";
import { maskKey } from "./util.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const persistLogs = isLogPersistenceWritable(DATA_DIR);
const logger = new Logger({ persistDir: persistLogs ? DATA_DIR : undefined });
const miner = new Miner(logger);

const app = express();
app.use(express.json({ limit: "1mb" }));

// Static UI
app.use("/", express.static(path.resolve(__dirname, "..", "public")));

// SSE stream for logs + status
app.get("/api/stream", (req, res) => {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send("hello", { ok: true, recent: logger.getRecent(200), status: miner.getState() });

  const unsub = logger.onLog((entry) => send("log", entry));
  const statusTimer = setInterval(() => send("status", miner.getState()), 2000);

  req.on("close", () => {
    clearInterval(statusTimer);
    unsub();
  });
});

app.get("/api/status", (_req, res) => {
  res.json({ ok: true, status: miner.getState() });
});

app.get("/api/config", async (_req, res, next) => {
  try {
    const config = await loadConfig();
    res.json({ ok: true, config });
  } catch (err) {
    next(err);
  }
});

app.post("/api/config", async (req, res, next) => {
  try {
    const config = await saveConfig(req.body ?? {});
    res.json({ ok: true, config });
  } catch (err) {
    next(err);
  }
});

app.get("/api/secrets", async (_req, res, next) => {
  try {
    const s = await loadSecrets();
    res.json({
      ok: true,
      secrets: {
        bankrApiKey: s.bankrApiKey ? maskKey(s.bankrApiKey) : "",
        bankrLlmKey: s.bankrLlmKey ? maskKey(s.bankrLlmKey) : "",
        hasApiKey: Boolean(s.bankrApiKey),
        hasLlmKey: Boolean(s.bankrLlmKey),
      },
    });
  } catch (err) {
    next(err);
  }
});

app.post("/api/secrets", async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const nextSecrets = {
      bankrApiKey: typeof body.bankrApiKey === "string" ? body.bankrApiKey.trim() : undefined,
      bankrLlmKey: typeof body.bankrLlmKey === "string" ? body.bankrLlmKey.trim() : undefined,
    };
    await saveSecrets(nextSecrets);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get("/api/wallet", async (_req, res, next) => {
  try {
    const snap = await miner.getWalletSnapshot();
    res.json({ ok: true, ...snap });
  } catch (err) {
    next(err);
  }
});

app.post("/api/miner/start", async (_req, res, next) => {
  try {
    await miner.start();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.post("/api/miner/stop", async (_req, res) => {
  miner.stop();
  res.json({ ok: true });
});

app.post("/api/miner/stake", async (_req, res, next) => {
  try {
    await miner.stakeNow();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get("/api/llm/models", async (_req, res, next) => {
  try {
    const r = await miner.getModelsCached();
    res.json({ ok: true, ...r });
  } catch (err) {
    next(err);
  }
});

app.get("/api/llm/credits", async (_req, res, next) => {
  try {
    const balance = await miner.refreshCredits();
    res.json({ ok: true, balanceUsd: balance });
  } catch (err) {
    next(err);
  }
});

app.post("/api/llm/topup", async (req, res, next) => {
  try {
    const amountUsd = typeof req.body?.amountUsd === "number" ? req.body.amountUsd : undefined;
    await miner.topupNow(amountUsd);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Error handler
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const msg = err instanceof Error ? err.message : String(err);
  logger.error("http.error", { error: msg });
  res.status(500).json({ ok: false, error: msg });
});

const port = getPort();
app.listen(port, () => {
  logger.info("server.listening", { port, persistLogs });
});

