const $ = (id) => document.getElementById(id);

const els = {
  pill: $("pill-state"),
  logbox: $("logbox"),

  bankrApiKey: $("bankrApiKey"),
  bankrLlmKey: $("bankrLlmKey"),
  secretsHint: $("secrets-hint"),
  btnSaveSecrets: $("btn-save-secrets"),

  model: $("model"),
  minBalanceUsd: $("minBalanceUsd"),
  topupAmountUsd: $("topupAmountUsd"),
  topupSource: $("topupSource"),
  btnRefreshModels: $("btn-refresh-models"),
  btnRefreshCredits: $("btn-refresh-credits"),
  btnTopup: $("btn-topup"),
  llmHint: $("llm-hint"),

  coordinatorUrl: $("coordinatorUrl"),
  stakeTargetTokens: $("stakeTargetTokens"),
  loopDelayMs: $("loopDelayMs"),
  maxConsecutiveFails: $("maxConsecutiveFails"),
  btnSaveConfig: $("btn-save-config"),
  btnWallet: $("btn-wallet"),
  btnStake: $("btn-stake"),
  btnStart: $("btn-start"),
  btnStop: $("btn-stop"),
  minerHint: $("miner-hint"),

  walletMiner: $("wallet-miner"),
  walletEth: $("wallet-eth"),
  walletBotcoin: $("wallet-botcoin"),
  walletUsdc: $("wallet-usdc"),
};

function logLine(entry) {
  const div = document.createElement("div");
  div.className = `logline ${entry.level}`;
  const ts = document.createElement("span");
  ts.className = "ts";
  ts.textContent = entry.ts;
  const lvl = document.createElement("span");
  lvl.className = "lvl";
  lvl.textContent = entry.level.toUpperCase().padEnd(5, " ");
  const msg = document.createElement("span");
  msg.textContent =
    entry.msg + (entry.data ? " " + JSON.stringify(entry.data) : "");
  div.appendChild(ts);
  div.appendChild(lvl);
  div.appendChild(document.createTextNode(" "));
  div.appendChild(msg);
  return div;
}

function appendLog(entry) {
  els.logbox.appendChild(logLine(entry));
  els.logbox.scrollTop = els.logbox.scrollHeight;
}

function setHint(el, text, type) {
  el.textContent = text || "";
  el.style.color =
    type === "ok"
      ? "rgba(45,212,191,.9)"
      : type === "bad"
        ? "rgba(251,113,133,.9)"
        : "rgba(255,255,255,.62)";
}

async function api(path, opts) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `HTTP ${res.status}`);
  }
  return json;
}

function renderStatus(st) {
  const s = st.state;
  els.pill.textContent =
    s === "running"
      ? "RUNNING"
      : s === "stopping"
        ? "STOPPING"
        : s === "error"
          ? "ERROR"
          : "IDLE";

  if (s === "error") els.pill.style.borderColor = "rgba(251,113,133,.6)";
  else if (s === "running") els.pill.style.borderColor = "rgba(45,212,191,.6)";
  else els.pill.style.borderColor = "rgba(255,255,255,.14)";
}

function setModels(models, selected) {
  els.model.innerHTML = "";
  for (const m of models) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.id} (${m.owned_by})`;
    if (m.id === selected) opt.selected = true;
    els.model.appendChild(opt);
  }
}

async function loadAll() {
  const [configRes, secretsRes, statusRes] = await Promise.all([
    api("/api/config"),
    api("/api/secrets"),
    api("/api/status"),
  ]);
  const config = configRes.config;
  const secrets = secretsRes.secrets;
  renderStatus(statusRes.status);

  els.bankrApiKey.value = "";
  els.bankrLlmKey.value = "";
  setHint(
    els.secretsHint,
    secrets.hasApiKey
      ? `已保存: API=${secrets.bankrApiKey} LLM=${secrets.bankrLlmKey || "(same as API)"}`
      : "未保存密钥",
    secrets.hasApiKey ? "ok" : "warn",
  );

  els.coordinatorUrl.value = config.coordinatorUrl;
  els.minBalanceUsd.value = config.llm.minBalanceUsd;
  els.topupAmountUsd.value = config.llm.topupAmountUsd;
  els.topupSource.value = config.llm.topupSource;
  els.stakeTargetTokens.value = String(config.mining.stakeTargetTokens);
  els.loopDelayMs.value = config.mining.loopDelayMs;
  els.maxConsecutiveFails.value = config.mining.maxConsecutiveFails;

  try {
    const modelsRes = await api("/api/llm/models");
    setModels(modelsRes.models, config.model);
  } catch (e) {
    setModels(
      [
        { id: config.model, owned_by: "unknown" },
        { id: "claude-sonnet-4.6", owned_by: "anthropic" },
        { id: "gpt-5-mini", owned_by: "openai" },
      ],
      config.model,
    );
    setHint(els.llmHint, `模型列表获取失败: ${e.message}`, "warn");
  }
}

async function saveSecrets() {
  const bankrApiKey = els.bankrApiKey.value.trim();
  const bankrLlmKey = els.bankrLlmKey.value.trim();
  await api("/api/secrets", {
    method: "POST",
    body: JSON.stringify({
      bankrApiKey: bankrApiKey || undefined,
      bankrLlmKey: bankrLlmKey || undefined,
    }),
  });
  setHint(els.secretsHint, "已保存（本地 data/secrets.json）", "ok");
  els.bankrApiKey.value = "";
  els.bankrLlmKey.value = "";
}

async function saveConfig() {
  const patch = {
    coordinatorUrl: els.coordinatorUrl.value.trim(),
    model: els.model.value,
    llm: {
      minBalanceUsd: Number(els.minBalanceUsd.value),
      topupAmountUsd: Number(els.topupAmountUsd.value),
      topupSource: els.topupSource.value,
    },
    mining: {
      stakeTargetTokens: Number(els.stakeTargetTokens.value),
      loopDelayMs: Number(els.loopDelayMs.value),
      maxConsecutiveFails: Number(els.maxConsecutiveFails.value),
    },
  };
  await api("/api/config", { method: "POST", body: JSON.stringify(patch) });
  setHint(els.minerHint, "配置已保存", "ok");
}

function fmt(n) {
  if (n === undefined || n === null) return "-";
  if (typeof n === "number") return String(n);
  return String(n);
}

async function refreshWallet() {
  const r = await api("/api/wallet");
  els.walletMiner.textContent = r.miner;
  const base = r.balances?.balances?.base;
  els.walletEth.textContent = base ? `${base.nativeBalance} ETH` : "-";

  let bot = "-";
  let usdc = "-";
  const tbs = base?.tokenBalances || [];
  for (const tb of tbs) {
    const sym = tb?.token?.baseToken?.symbol?.toUpperCase?.() || "";
    const addr = (tb?.token?.baseToken?.address || "").toLowerCase();
    if (addr === "0xa601877977340862ca67f816eb079958e5bd0ba3") {
      bot = `${fmt(tb.token.balance)} BOTCOIN`;
    }
    if (sym === "USDC") {
      usdc = `${fmt(tb.token.balance)} USDC`;
    }
  }
  els.walletBotcoin.textContent = bot;
  els.walletUsdc.textContent = usdc;
  setHint(els.minerHint, "钱包信息已刷新", "ok");
}

async function refreshCredits() {
  const r = await api("/api/llm/credits");
  setHint(els.llmHint, `credits: $${r.balanceUsd.toFixed(2)}`, "ok");
}

async function topup() {
  await api("/api/llm/topup", {
    method: "POST",
    body: JSON.stringify({ amountUsd: Number(els.topupAmountUsd.value) }),
  });
  setHint(els.llmHint, "已触发 topup（稍后再查询 credits）", "ok");
}

async function refreshModels() {
  const r = await api("/api/llm/models");
  setModels(r.models, els.model.value);
  setHint(els.llmHint, `models: ${r.models.length}`, "ok");
}

async function stake() {
  await api("/api/miner/stake", { method: "POST" });
  setHint(els.minerHint, "Stake 已提交（查看 logs）", "ok");
}

async function startMiner() {
  await api("/api/miner/start", { method: "POST" });
  setHint(els.minerHint, "已启动", "ok");
}

async function stopMiner() {
  await api("/api/miner/stop", { method: "POST" });
  setHint(els.minerHint, "已请求停止", "warn");
}

els.btnSaveSecrets.addEventListener("click", async () => {
  try {
    await saveSecrets();
  } catch (e) {
    setHint(els.secretsHint, e.message, "bad");
  }
});

els.btnSaveConfig.addEventListener("click", async () => {
  try {
    await saveConfig();
  } catch (e) {
    setHint(els.minerHint, e.message, "bad");
  }
});

els.btnWallet.addEventListener("click", async () => {
  try {
    await refreshWallet();
  } catch (e) {
    setHint(els.minerHint, e.message, "bad");
  }
});

els.btnRefreshModels.addEventListener("click", async () => {
  try {
    await refreshModels();
  } catch (e) {
    setHint(els.llmHint, e.message, "bad");
  }
});

els.btnRefreshCredits.addEventListener("click", async () => {
  try {
    await refreshCredits();
  } catch (e) {
    setHint(els.llmHint, e.message, "bad");
  }
});

els.btnTopup.addEventListener("click", async () => {
  try {
    await topup();
  } catch (e) {
    setHint(els.llmHint, e.message, "bad");
  }
});

els.btnStake.addEventListener("click", async () => {
  try {
    await stake();
  } catch (e) {
    setHint(els.minerHint, e.message, "bad");
  }
});

els.btnStart.addEventListener("click", async () => {
  try {
    await startMiner();
  } catch (e) {
    setHint(els.minerHint, e.message, "bad");
  }
});

els.btnStop.addEventListener("click", async () => {
  try {
    await stopMiner();
  } catch (e) {
    setHint(els.minerHint, e.message, "bad");
  }
});

function connectStream() {
  const es = new EventSource("/api/stream");
  es.addEventListener("hello", (ev) => {
    const data = JSON.parse(ev.data);
    els.logbox.innerHTML = "";
    for (const e of data.recent || []) appendLog(e);
    renderStatus(data.status || {});
  });
  es.addEventListener("log", (ev) => {
    const e = JSON.parse(ev.data);
    appendLog(e);
  });
  es.addEventListener("status", (ev) => {
    const data = JSON.parse(ev.data);
    renderStatus(data || {});
  });
  es.onerror = () => {
    // reconnect
    es.close();
    setTimeout(connectStream, 1500);
  };
}

await loadAll();
connectStream();

