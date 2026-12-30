import { exec } from "node:child_process";
import { promisify } from "node:util";
import type { QuotaSnapshot } from "@vibedeck/core";
import { formatCountdown } from "./time.js";

const execAsync = promisify(exec);

export function parseAntigravityUsageJson(raw: unknown): QuotaSnapshot {
  const updatedAt = new Date().toISOString();
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  // Support both pool arrays ({ pools: [...] }) and model arrays ({ models: [...] })
  const buckets = (
    Array.isArray(obj.pools)
      ? obj.pools
      : Array.isArray(obj.models)
        ? obj.models
        : Array.isArray(obj.quotas)
          ? obj.quotas
          : []
  ) as Array<Record<string, unknown>>;

  const plan = typeof obj.plan === "string" ? obj.plan : undefined;

  if (buckets.length > 0) {
    // Pick the most constrained (lowest remaining %) pool so the user sees the tightest limit first
    let lowestRemaining = 100;
    let primaryLabel = "POOL";
    let resetsAt: string | undefined;

    for (const b of buckets) {
      let rem: number | undefined;
      if (typeof b.remainingPercent === "number") rem = b.remainingPercent;
      else if (typeof b.remaining_percent === "number") rem = b.remaining_percent;
      else if (typeof b.remainingFraction === "number") rem = b.remainingFraction * 100;
      else if (typeof b.usedPercent === "number") rem = 100 - b.usedPercent;
      else if (typeof b.used_percent === "number") rem = 100 - b.used_percent;

      if (rem !== undefined && rem <= lowestRemaining) {
        lowestRemaining = Math.max(0, Math.min(100, rem));
        primaryLabel = String(b.name ?? b.pool ?? b.model ?? "POOL").slice(0, 6).toUpperCase();
        const r = b.resetTime ?? b.resetsAt ?? b.resets_at;
        if (typeof r === "string") resetsAt = r;
      }
    }

    return {
      provider: "antigravity",
      status: "ok",
      plan,
      primary: {
        label: primaryLabel,
        usedPercent: Math.round(100 - lowestRemaining),
        remainingPercent: Math.round(lowestRemaining),
        resetsAt,
        resetsIn: formatCountdown(resetsAt),
      },
      updatedAt,
    };
  }

  // Fallback for direct top-level percentage fields
  const remaining =
    typeof obj.remainingPercent === "number"
      ? obj.remainingPercent
      : typeof obj.remaining_percent === "number"
        ? obj.remaining_percent
        : typeof obj.usedPercent === "number"
          ? 100 - obj.usedPercent
          : undefined;

  if (remaining !== undefined) {
    const clamped = Math.max(0, Math.min(100, remaining));
    const resetsAt = typeof obj.resetsAt === "string" ? obj.resetsAt : undefined;
    return {
      provider: "antigravity",
      status: "ok",
      plan,
      primary: {
        label: "AGY",
        usedPercent: Math.round(100 - clamped),
        remainingPercent: Math.round(clamped),
        resetsAt,
        resetsIn: formatCountdown(resetsAt),
      },
      updatedAt,
    };
  }

  return {
    provider: "antigravity",
    status: "error",
    primary: { label: "AGY", usedPercent: 0, remainingPercent: 0, resetsIn: "ERR" },
    updatedAt,
    errorMessage: "Unrecognized agy usage JSON format",
  };
}

export async function pollAntigravityQuota(
  quotaCmd = "agy usage --json"
): Promise<QuotaSnapshot> {
  const updatedAt = new Date().toISOString();
  try {
    const { stdout } = await execAsync(quotaCmd, {
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${process.env.HOME ?? ""}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
      },
    });
    const parsed = JSON.parse(stdout.trim());
    return parseAntigravityUsageJson(parsed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const missing = msg.includes("not found") || msg.includes("ENOENT");
    return {
      provider: "antigravity",
      status: missing ? "unconfigured" : "error",
      primary: { label: "AGY", usedPercent: 0, remainingPercent: 0, resetsIn: missing ? "NO CLI" : "ERR" },
      updatedAt,
      errorMessage: msg.slice(0, 140),
    };
  }
}
