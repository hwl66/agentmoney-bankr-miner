import fs from "node:fs";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { nowIso } from "./util.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogEntry = {
  ts: string;
  level: LogLevel;
  msg: string;
  data?: Record<string, unknown>;
};

function redactString(s: string): string {
  // Bankr keys: bk_...
  s = s.replace(/\bbk_[A-Za-z0-9]+\b/g, "bk_***");
  // Bearer tokens / JWTs: keep short prefix only
  s = s.replace(/\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g, "jwt_***");
  return s;
}

function redactValue(v: unknown): unknown {
  if (typeof v === "string") return redactString(v);
  if (Array.isArray(v)) return v.map(redactValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, vv] of Object.entries(v as Record<string, unknown>)) {
      out[k] = redactValue(vv);
    }
    return out;
  }
  return v;
}

export class Logger {
  private entries: LogEntry[] = [];
  private listeners = new Set<(entry: LogEntry) => void>();
  private logPath?: string;

  constructor(opts?: { maxEntries?: number; persistDir?: string }) {
    const maxEntries = opts?.maxEntries ?? 1000;
    this.maxEntries = maxEntries;
    if (opts?.persistDir) {
      this.logPath = path.join(opts.persistDir, "logs.jsonl");
    }
  }

  readonly maxEntries: number;

  onLog(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getRecent(limit = 200): LogEntry[] {
    return this.entries.slice(-limit);
  }

  debug(msg: string, data?: Record<string, unknown>): void {
    this.log("debug", msg, data);
  }
  info(msg: string, data?: Record<string, unknown>): void {
    this.log("info", msg, data);
  }
  warn(msg: string, data?: Record<string, unknown>): void {
    this.log("warn", msg, data);
  }
  error(msg: string, data?: Record<string, unknown>): void {
    this.log("error", msg, data);
  }

  log(level: LogLevel, msg: string, data?: Record<string, unknown>): void {
    const entry: LogEntry = {
      ts: nowIso(),
      level,
      msg: redactString(msg),
      ...(data ? { data: redactValue(data) as Record<string, unknown> } : {}),
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    for (const l of this.listeners) {
      try {
        l(entry);
      } catch {
        // ignore
      }
    }

    if (this.logPath) {
      // Best-effort append, don't block miner loop.
      const line = JSON.stringify(entry) + "\n";
      void (async () => {
        try {
          await fsp.mkdir(path.dirname(this.logPath!), { recursive: true });
          await fsp.appendFile(this.logPath!, line, "utf8");
        } catch {
          // ignore
        }
      })();
    }
  }
}

export function isLogPersistenceWritable(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

