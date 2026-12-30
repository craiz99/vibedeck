import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QuotaSnapshot } from "@vibedeck/core";
import { formatCountdown } from "./time.js";

function resolveHome(p: string): string {
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

export function parseCodexUsageJson(raw: unknown): QuotaSnapshot {
  const updatedAt = new Date().toISOString();
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rateLimit = (obj.rate_limit ?? obj.rateLimit ?? obj) as Record<string, unknown>;
  const primaryWin = (rateLimit.primary_window ?? rateLimit.primaryWindow ?? rateLimit) as Record<
    string,
    unknown
  >;
  const secondaryWin = (rateLimit.secondary_window ?? rateLimit.secondaryWindow) as
    | Record<string, unknown>
    | undefined;

  const usedPct =
    typeof primaryWin.used_percent === "number"
      ? primaryWin.used_percent
      : typeof primaryWin.usedPercent === "number"
        ? primaryWin.usedPercent
        : 0;
  const resetAfter =
    typeof primaryWin.reset_after_seconds === "number"
      ? primaryWin.reset_after_seconds
      : typeof primaryWin.reset_at === "number"
        ? primaryWin.reset_at * 1000
        : undefined;

  const secondaryUsed =
    typeof secondaryWin?.used_percent === "number" ? secondaryWin.used_percent : undefined;
  const secondaryReset =
    typeof secondaryWin?.reset_after_seconds === "number"
      ? secondaryWin.reset_after_seconds
      : undefined;

  return {
    provider: "codex",
    status: "ok",
    plan: typeof obj.plan_type === "string" ? obj.plan_type : undefined,
    primary: {
      label: "7D",
      usedPercent: Math.max(0, Math.min(100, Math.round(usedPct))),
      remainingPercent: Math.max(0, Math.min(100, Math.round(100 - usedPct))),
      resetsIn: formatCountdown(resetAfter),
    },
    secondary:
      secondaryUsed !== undefined
        ? {
            label: "5H",
            usedPercent: Math.max(0, Math.min(100, Math.round(secondaryUsed))),
            remainingPercent: Math.max(0, Math.min(100, Math.round(100 - secondaryUsed))),
            resetsIn: formatCountdown(secondaryReset),
          }
        : undefined,
    updatedAt,
  };
}

export async function pollCodexQuota(
  authPath = "~/.codex/auth.json"
): Promise<QuotaSnapshot> {
  const updatedAt = new Date().toISOString();
  const fullPath = resolveHome(authPath);
  if (!fs.existsSync(fullPath)) {
    return {
      provider: "codex",
      status: "unconfigured",
      primary: { label: "7D", usedPercent: 0, remainingPercent: 0, resetsIn: "NO AUTH" },
      updatedAt,
      errorMessage: "Codex auth.json not found; sign in with `codex`.",
    };
  }

  try {
    const auth = JSON.parse(fs.readFileSync(fullPath, "utf8")) as Record<string, unknown>;
    const tokens = auth.tokens as Record<string, unknown> | undefined;
    const accessToken =
      (tokens && typeof tokens.access_token === "string" && tokens.access_token) ||
      (typeof auth.access_token === "string" && auth.access_token) ||
      undefined;

    if (!accessToken) {
      return {
        provider: "codex",
        status: "unconfigured",
        primary: { label: "7D", usedPercent: 0, remainingPercent: 0, resetsIn: "API KEY" },
        updatedAt,
        errorMessage: "Codex ChatGPT OAuth access_token missing in auth.json",
      };
    }

    const res = await fetch("https://chatgpt.com/backend-api/wham/usage", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "vibedeck/0.1",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return {
        provider: "codex",
        status: "error",
        primary: { label: "7D", usedPercent: 0, remainingPercent: 0, resetsIn: `HTTP ${res.status}` },
        updatedAt,
        errorMessage: `Codex usage API returned HTTP ${res.status}`,
      };
    }

    return parseCodexUsageJson(await res.json());
  } catch (err) {
    return {
      provider: "codex",
      status: "error",
      primary: { label: "7D", usedPercent: 0, remainingPercent: 0, resetsIn: "ERR" },
      updatedAt,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}
