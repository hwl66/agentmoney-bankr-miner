import { BankrClient } from "./bankr.js";
import type { BankrBalancesResponse } from "./bankr.js";
import { chatCompletion, getCredits, topupCredits } from "./bankrLlm.js";
import type { GatewayModel } from "./bankrLlm.js";
import { loadConfig, loadSecrets } from "./config.js";
import { CoordinatorClient } from "./coordinator.js";
import type { ChallengeResponse, SubmitResponse } from "./coordinator.js";
import { Logger } from "./logger.js";
import { buildMessages, cleanArtifact } from "./solver.js";
import { clamp, isHexAddress, randomHex, sleep, tryParseJwtExpMs } from "./util.js";

const BOTCOIN_TOKEN = "0xA601877977340862Ca67f816eb079958E5bd0BA3";
const BASE_NATIVE_ETH_PLACEHOLDER = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export type MinerState = {
  state: "idle" | "running" | "stopping" | "error";
  minerAddress?: string;
  epochId?: string;
  creditsPerSolve?: number;
  lastChallengeId?: string;
  lastTxHash?: string;
  minedEpochIds: string[];
  totals: {
    total: number;
    pass: number;
    fail: number;
  };
  consecutiveFails: number;
  lastError?: string;
  lastArtifact?: string;
  lastFailedConstraints?: number[];
  llm: {
    lastCreditsUsd?: number;
    lastCreditsCheckAt?: string;
  };
};

type CoordinatorAuthCache = { token: string; expMs?: number };

export class Miner {
  private abort?: AbortController;
  private runPromise?: Promise<void>;
  private auth?: CoordinatorAuthCache;
  private authLock?: Promise<string>;
  private creditsCache?: { checkedAtMs: number; balanceUsd: number };
  private modelsCache?: { checkedAtMs: number; models: GatewayModel[] };

  private state: MinerState = {
    state: "idle",
    minedEpochIds: [],
    totals: { total: 0, pass: 0, fail: 0 },
    consecutiveFails: 0,
    llm: {},
  };

  constructor(private readonly logger: Logger) {}

  getState(): MinerState {
    return this.state;
  }

  isRunning(): boolean {
    return this.state.state === "running" || this.state.state === "stopping";
  }

  async start(): Promise<void> {
    if (this.runPromise) return;
    this.abort = new AbortController();
    this.state = {
      ...this.state,
      state: "running",
      lastError: undefined,
      consecutiveFails: 0,
    };
    this.logger.info("miner.start");
    this.runPromise = this.loop(this.abort.signal)
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.state = { ...this.state, state: "error", lastError: msg };
        this.logger.error("miner.crash", { error: msg });
      })
      .finally(() => {
        this.runPromise = undefined;
        this.abort = undefined;
        if (this.state.state === "stopping") {
          this.state = { ...this.state, state: "idle" };
          this.logger.info("miner.stopped");
        }
      });
  }

  stop(): void {
    if (!this.abort) return;
    this.state = { ...this.state, state: "stopping" };
    this.logger.warn("miner.stop_requested");
    this.abort.abort();
  }

  async stakeNow(): Promise<void> {
    const config = await loadConfig();
    const secrets = await loadSecrets();
    if (!secrets.bankrApiKey) throw new Error("BANKR_API_KEY missing");
    const bankr = new BankrClient(config.bankrApiUrl, secrets.bankrApiKey);
    const coordinator = new CoordinatorClient(config.coordinatorUrl);

    const me = await bankr.getMe();
    const miner = bankr.resolveBaseEvmAddress(me);
    this.state = { ...this.state, minerAddress: miner };

    const amountWei = toWei18(config.mining.stakeTargetTokens);
    await this.runStakeFlow({ bankr, coordinator, amountWei });
  }

  async getModelsCached(): Promise<{ models: GatewayModel[]; live: boolean }> {
    const config = await loadConfig();
    const secrets = await loadSecrets();
    const llmKey = secrets.bankrLlmKey ?? secrets.bankrApiKey;
    if (!llmKey) throw new Error("BANKR_LLM_KEY/BANKR_API_KEY missing");

    const ttlMs = 60_000;
    if (this.modelsCache && Date.now() - this.modelsCache.checkedAtMs < ttlMs) {
      return { models: this.modelsCache.models, live: false };
    }
    const { listModels } = await import("./bankrLlm.js");
    const models = await listModels(config.bankrLlmUrl, llmKey);
    this.modelsCache = { checkedAtMs: Date.now(), models };
    return { models, live: true };
  }

  async refreshCredits(): Promise<number> {
    const config = await loadConfig();
    const secrets = await loadSecrets();
    const llmKey = secrets.bankrLlmKey ?? secrets.bankrApiKey;
    if (!llmKey) throw new Error("BANKR_LLM_KEY/BANKR_API_KEY missing");
    const balance = await getCredits(config.bankrLlmUrl, llmKey);
    this.creditsCache = { checkedAtMs: Date.now(), balanceUsd: balance };
    this.state = {
      ...this.state,
      llm: { ...this.state.llm, lastCreditsUsd: balance, lastCreditsCheckAt: new Date().toISOString() },
    };
    return balance;
  }

  async topupNow(amountUsd?: number): Promise<void> {
    const config = await loadConfig();
    const secrets = await loadSecrets();
    if (!secrets.bankrApiKey) throw new Error("BANKR_API_KEY missing");
    const amt = clamp(amountUsd ?? config.llm.topupAmountUsd, 1, 1000);
    const sourceToken = resolveTopupSource(config.llm.topupSource);
    this.logger.info("llm.topup.start", { amountUsd: amt, source: config.llm.topupSource });
    await topupCredits(config.bankrApiUrl, secrets.bankrApiKey, { amountUsd: amt, ...(sourceToken ? { sourceToken } : {}) });
    const bal = await this.refreshCredits();
    this.logger.info("llm.topup.done", { balanceUsd: bal });
  }

  async getWalletSnapshot(): Promise<{ miner: string; balances?: BankrBalancesResponse }> {
    const config = await loadConfig();
    const secrets = await loadSecrets();
    if (!secrets.bankrApiKey) throw new Error("BANKR_API_KEY missing");
    const bankr = new BankrClient(config.bankrApiUrl, secrets.bankrApiKey);
    const me = await bankr.getMe();
    const miner = bankr.resolveBaseEvmAddress(me);
    const balances = await bankr.getBalances(["base"]);
    return { miner, balances };
  }

  private async loop(signal: AbortSignal): Promise<void> {
    const config = await loadConfig();
    const secrets = await loadSecrets();
    if (!secrets.bankrApiKey) throw new Error("BANKR_API_KEY missing");
    const llmKey = secrets.bankrLlmKey ?? secrets.bankrApiKey;
    if (!llmKey) throw new Error("BANKR_LLM_KEY/BANKR_API_KEY missing");

    const bankr = new BankrClient(config.bankrApiUrl, secrets.bankrApiKey);
    const coordinator = new CoordinatorClient(config.coordinatorUrl);

    const me = await bankr.getMe();
    const miner = bankr.resolveBaseEvmAddress(me);
    this.state = { ...this.state, minerAddress: miner };
    this.logger.info("bankr.wallet.resolved", { miner });

    // Warm credits cache.
    await this.ensureCredits({ config, apiKey: secrets.bankrApiKey, llmKey }, { force: true });

    // Mine loop.
    while (!signal.aborted) {
      const token = await this.getCoordinatorToken({ bankr, coordinator, miner, signal });

      const nonce = randomHex(16);
      const challengeRes = await coordinator.challenge({ miner, nonce, token }, signal);
      if (signal.aborted) break;

      if (challengeRes.status === 401) {
        this.logger.warn("coordinator.challenge.401_reauth");
        this.invalidateAuth();
        await sleep(1000, signal);
        continue;
      }

      if (challengeRes.status === 403) {
        this.logger.warn("coordinator.challenge.403_not_eligible", { body: challengeRes.json ?? challengeRes.text });

        // Try stake flow as a best-effort recovery.
        const amountWei = toWei18(config.mining.stakeTargetTokens);
        try {
          await this.runStakeFlow({ bankr, coordinator, amountWei, signal });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.state = { ...this.state, state: "error", lastError: msg };
          this.logger.error("stake.failed", { error: msg });
          return;
        }
        continue;
      }

      if (challengeRes.status !== 200 || !challengeRes.json) {
        this.logger.warn("coordinator.challenge.failed", { status: challengeRes.status, body: challengeRes.json ?? challengeRes.text });
        await sleep(2000, signal);
        continue;
      }

      const challenge = challengeRes.json;
      this.onChallenge(challenge);

      // Ensure LLM credits before inference.
      await this.ensureCredits({ config, apiKey: secrets.bankrApiKey, llmKey }, { force: false, signal });

      const { system, user, allowMultiLine } = buildMessages(challenge);

      const llmRes = await chatCompletion({
        llmUrl: config.bankrLlmUrl,
        llmKey,
        model: config.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0,
        maxTokens: 1024,
        signal,
      });

      if (!llmRes.ok) {
        // If credits exhausted mid-flight, top up then retry once.
        if (llmRes.status === 402) {
          this.logger.warn("llm.402_credits_exhausted");
          await this.ensureCredits({ config, apiKey: secrets.bankrApiKey, llmKey }, { force: true, signal });
          continue;
        }
        if (llmRes.status === 401 || llmRes.status === 403) {
          const msg = `LLM auth failed (HTTP ${llmRes.status}). Check BANKR_LLM_KEY / permissions.`;
          this.state = { ...this.state, state: "error", lastError: msg };
          this.logger.error("llm.auth_failed", { status: llmRes.status });
          return;
        }
        this.logger.warn("llm.failed", { status: llmRes.status, body: llmRes.raw });
        await sleep(2000, signal);
        continue;
      }

      let artifact: string;
      try {
        artifact = cleanArtifact(llmRes.content, allowMultiLine);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn("llm.artifact.invalid", { error: msg, raw: llmRes.content.slice(0, 500) });
        this.bumpFail({ failedConstraints: undefined });
        if (this.state.consecutiveFails >= config.mining.maxConsecutiveFails) {
          this.state = { ...this.state, state: "error", lastError: "Too many consecutive failures (artifact formatting)." };
          return;
        }
        await sleep(config.mining.loopDelayMs, signal);
        continue;
      }

      this.state = { ...this.state, lastArtifact: artifact };
      this.logger.info("llm.artifact", { len: artifact.length, artifact: artifact.slice(0, 500) });

      const body = { miner, challengeId: challenge.challengeId, artifact, nonce };
      let submit = await coordinator.submit({ token, body }, signal);
      if (signal.aborted) break;

      if (submit.status === 401) {
        this.logger.warn("coordinator.submit.401_reauth_retry");
        this.invalidateAuth();
        const token2 = await this.getCoordinatorToken({ bankr, coordinator, miner, signal });
        submit = await coordinator.submit({ token: token2, body }, signal);
      }

      if (signal.aborted) break;

      if (submit.status === 404) {
        this.logger.warn("coordinator.submit.404_stale_challenge");
        await sleep(config.mining.loopDelayMs, signal);
        continue;
      }

      if (submit.status !== 200 || !submit.json) {
        this.logger.warn("coordinator.submit.failed", { status: submit.status, body: submit.json ?? submit.text });
        await sleep(2000, signal);
        continue;
      }

      const submitRes = submit.json;
      if (submitRes.pass) {
        const tx = submitRes.transaction;
        if (!tx) {
          this.logger.error("coordinator.submit.missing_transaction");
          await sleep(2000, signal);
          continue;
        }
        const receipt = await bankr.submitTx({
          transaction: tx,
          description: "Post BOTCOIN mining receipt",
          waitForConfirmation: true,
        });
        this.state = { ...this.state, lastTxHash: receipt.transactionHash ?? this.state.lastTxHash };
        if (receipt.status === "success") {
          this.logger.info("receipt.posted", { txHash: receipt.transactionHash, status: receipt.status });
          this.bumpPass();
        } else {
          this.logger.error("receipt.failed", { txHash: receipt.transactionHash, status: receipt.status, error: receipt.error });
          this.bumpFail({ failedConstraints: undefined });
        }
      } else if (submitRes && submitRes.pass === false) {
        this.logger.info("solve.failed_constraints", { indices: submitRes.failedConstraintIndices });
        this.bumpFail({ failedConstraints: submitRes.failedConstraintIndices });
      }

      if (this.state.consecutiveFails >= config.mining.maxConsecutiveFails) {
        this.state = {
          ...this.state,
          state: "error",
          lastError: `Too many consecutive failures (${this.state.consecutiveFails}). Consider switching model / increasing reasoning budget.`,
        };
        return;
      }

      await sleep(config.mining.loopDelayMs, signal);
    }
  }

  private onChallenge(ch: ChallengeResponse): void {
    const minedEpochIds = this.state.minedEpochIds.includes(ch.epochId)
      ? this.state.minedEpochIds
      : [...this.state.minedEpochIds, ch.epochId];
    this.state = {
      ...this.state,
      epochId: ch.epochId,
      creditsPerSolve: ch.creditsPerSolve,
      lastChallengeId: ch.challengeId,
      minedEpochIds,
    };
    this.logger.info("challenge.received", {
      epochId: ch.epochId,
      challengeId: ch.challengeId,
      creditsPerSolve: ch.creditsPerSolve,
    });
  }

  private bumpPass(): void {
    this.state = {
      ...this.state,
      totals: { total: this.state.totals.total + 1, pass: this.state.totals.pass + 1, fail: this.state.totals.fail },
      consecutiveFails: 0,
      lastFailedConstraints: undefined,
    };
  }

  private bumpFail(args: { failedConstraints?: number[] }): void {
    this.state = {
      ...this.state,
      totals: { total: this.state.totals.total + 1, pass: this.state.totals.pass, fail: this.state.totals.fail + 1 },
      consecutiveFails: this.state.consecutiveFails + 1,
      lastFailedConstraints: args.failedConstraints,
    };
  }

  private invalidateAuth(): void {
    this.auth = undefined;
  }

  private async getCoordinatorToken(args: {
    bankr: BankrClient;
    coordinator: CoordinatorClient;
    miner: string;
    signal: AbortSignal;
  }): Promise<string> {
    const cached = this.auth;
    const now = Date.now();
    const expSoon = cached?.expMs ? now >= cached.expMs - 60_000 : false;
    if (cached?.token && !expSoon) return cached.token;

    if (this.authLock) return this.authLock;
    this.authLock = (async () => {
      const nonce = await args.coordinator.authNonce(args.miner, args.signal);
      const sig = await args.bankr.signPersonal(nonce.message);
      const verify = await args.coordinator.authVerify(
        { miner: args.miner, message: nonce.message, signature: sig },
        args.signal,
      );
      const expMs = tryParseJwtExpMs(verify.token);
      this.auth = { token: verify.token, expMs };
      this.logger.info("coordinator.auth.ok", { exp: expMs ? new Date(expMs).toISOString() : "unknown" });
      return verify.token;
    })();
    try {
      return await this.authLock;
    } finally {
      this.authLock = undefined;
    }
  }

  // submitSolve removed; handled inline to support 401 re-auth retry and avoid
  // counting transport issues as solver failures.

  private async runStakeFlow(args: { bankr: BankrClient; coordinator: CoordinatorClient; amountWei: string; signal?: AbortSignal }): Promise<void> {
    this.logger.info("stake.start", { amountWei: args.amountWei, token: BOTCOIN_TOKEN });
    const approve = await args.coordinator.stakeApproveCalldata(args.amountWei, args.signal);
    const approveRes = await args.bankr.submitTx({
      transaction: approve.transaction,
      description: "Approve BOTCOIN for staking",
      waitForConfirmation: true,
    });
    this.logger.info("stake.approve.mined", { txHash: approveRes.transactionHash, status: approveRes.status });

    const stake = await args.coordinator.stakeCalldata(args.amountWei, args.signal);
    const stakeRes = await args.bankr.submitTx({
      transaction: stake.transaction,
      description: "Stake BOTCOIN",
      waitForConfirmation: true,
    });
    this.logger.info("stake.mined", { txHash: stakeRes.transactionHash, status: stakeRes.status });
  }

  private async ensureCredits(
    ctx: { config: Awaited<ReturnType<typeof loadConfig>>; apiKey: string; llmKey: string },
    opts: { force: boolean; signal?: AbortSignal } = { force: false },
  ): Promise<number> {
    const now = Date.now();
    const ttlMs = ctx.config.llm.checkEverySeconds * 1000;
    if (!opts.force && this.creditsCache && now - this.creditsCache.checkedAtMs < ttlMs) {
      return this.creditsCache.balanceUsd;
    }

    let balance = await getCredits(ctx.config.bankrLlmUrl, ctx.llmKey);
    this.creditsCache = { checkedAtMs: now, balanceUsd: balance };
    this.state = {
      ...this.state,
      llm: { ...this.state.llm, lastCreditsUsd: balance, lastCreditsCheckAt: new Date().toISOString() },
    };
    this.logger.debug("llm.credits", { balanceUsd: balance });

    if (balance >= ctx.config.llm.minBalanceUsd) return balance;

    const amountUsd = ctx.config.llm.topupAmountUsd;
    const sourceToken = resolveTopupSource(ctx.config.llm.topupSource);

    this.logger.warn("llm.credits.low_topup", {
      balanceUsd: balance,
      minUsd: ctx.config.llm.minBalanceUsd,
      addUsd: amountUsd,
      source: ctx.config.llm.topupSource,
    });

    try {
      await topupCredits(ctx.config.bankrApiUrl, ctx.apiKey, {
        amountUsd,
        ...(sourceToken ? { sourceToken } : {}),
      });
    } catch (err) {
      // If auto mode and USDC default fails, try ETH once.
      if (ctx.config.llm.topupSource === "auto" && !sourceToken) {
        this.logger.warn("llm.topup.retry_with_eth");
        await topupCredits(ctx.config.bankrApiUrl, ctx.apiKey, {
          amountUsd,
          sourceToken: BASE_NATIVE_ETH_PLACEHOLDER,
        });
      } else {
        throw err;
      }
    }

    balance = await getCredits(ctx.config.bankrLlmUrl, ctx.llmKey);
    this.creditsCache = { checkedAtMs: Date.now(), balanceUsd: balance };
    this.state = {
      ...this.state,
      llm: { ...this.state.llm, lastCreditsUsd: balance, lastCreditsCheckAt: new Date().toISOString() },
    };
    this.logger.info("llm.credits.topped_up", { balanceUsd: balance });
    return balance;
  }
}

function toWei18(tokens: number): string {
  const amount = BigInt(tokens) * 10n ** 18n;
  return amount.toString(10);
}

function resolveTopupSource(source: string): string | undefined {
  const s = source.trim();
  if (!s) return undefined;
  if (s === "auto") return undefined; // default behavior on server-side is USDC
  if (s.toUpperCase() === "USDC") return undefined;
  if (s.toUpperCase() === "ETH") return BASE_NATIVE_ETH_PLACEHOLDER;
  if (isHexAddress(s)) return s;
  return undefined;
}
