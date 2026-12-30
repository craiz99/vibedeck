import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { QuotaSnapshot } from "@vibedeck/core";
import { formatCountdown } from "./time.js";

const execFileAsync = promisify(execFile);

let cachedToken: { token: string; fetchedAt: number } | null = null;
let keychainBackoffUntil = 0;

function extractTokenFromJson(text: string): string | undefined {
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    const claudeOauth = obj.claudeAiOauth as Record<string, unknown> | undefined;
    if (claudeOauth && typeof claudeOauth.accessToken === "string") {
      return claudeOauth.accessToken;
    }
    if (typeof obj.accessToken === "string") return obj.accessToken;
    if (typeof obj.access_token === "string") return obj.access_token;
  } catch {
    // Plain token string fallback
    const trimmed = text.trim();
    if (trimmed.length > 20 && !trimmed.includes(" ")) return trimmed;
  }
  return undefined;
}

async function readClaudeOAuthToken(
  source: "keychain" | "file" | "auto"
): Promise<string | undefined> {
  const now = Date.now();
  if (cachedToken && now - cachedToken.fetchedAt < 30 * 60 * 1000) {
    return cachedToken.token;
  }

  // 1. Check ~/.claude/.credentials.json first (avoids Keychain prompts when present)
  if (source === "file" || source === "auto") {
    const credPath = path.join(os.homedir(), ".claude", ".credentials.json");
    if (fs.existsSync(credPath)) {
      const token = extractTokenFromJson(fs.readFileSync(credPath, "utf8"));
      if (token) {
        cachedToken = { token, fetchedAt: now };
        return token;
      }
    }
  }

  // 2. Fallback to macOS Keychain via /usr/bin/security with 6h failure backoff
  if ((source === "keychain" || source === "auto") && process.platform === "darwin") {
    if (now < keychainBackoffUntil) return undefined;
    try {
      const { stdout } = await execFileAsync(
        "/usr/bin/security",
        ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
        { timeout: 5000 }
      );
      const token = extractTokenFromJson(stdout);
      if (token) {
        cachedToken = { token, fetchedAt: now };
        return token;
      }
    } catch {
      keychainBackoffUntil = now + 6 * 60 * 60 * 1000;
    }
  }

  return undefined;
}

export function parseClaudeUsageJson(raw: unknown): QuotaSnapshot {
  const updatedAt = new Date().toISOString();
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fiveHour = obj.five_hour as Record<string, unknown> | undefined;
  const sevenDay = obj.seven_day as Record<string, unknown> | undefined;

  const used5h =
    typeof fiveHour?.utilization === "number" ? Math.round(fiveHour.utilization) : 0;
  const resets5h = typeof fiveHour?.resets_at === "string" ? fiveHour.resets_at : undefined;

  const used7d =
    typeof sevenDay?.utilization === "number" ? Math.round(sevenDay.utilization) : undefined;
  const resets7d = typeof sevenDay?.resets_at === "string" ? sevenDay.resets_at : undefined;

  return {
    provider: "claude",
    status: "ok",
    primary: {
      label: "5H",
      usedPercent: Math.max(0, Math.min(100, used5h)),
      remainingPercent: Math.max(0, Math.min(100, 100 - used5h)),
      resetsAt: resets5h,
      resetsIn: formatCountdown(resets5h),
    },
    secondary:
      used7d !== undefined
        ? {
            label: "7D",
            usedPercent: Math.max(0, Math.min(100, used7d)),
            remainingPercent: Math.max(0, Math.min(100, 100 - used7d)),
            resetsAt: resets7d,
            resetsIn: formatCountdown(resets7d),
          }
        : undefined,
    updatedAt,
  };
}

export async function pollClaudeQuota(
  source: "keychain" | "file" | "auto" = "auto"
): Promise<QuotaSnapshot> {
  const updatedAt = new Date().toISOString();
  const token = await readClaudeOAuthToken(source);
  if (!token) {
    return {
      provider: "claude",
      status: "unconfigured",
      primary: { label: "5H", usedPercent: 0, remainingPercent: 0, resetsIn: "NO AUTH" },
      updatedAt,
      errorMessage: "Claude Code credentials not found; sign in with `claude`.",
    };
  }

  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return {
        provider: "claude",
        status: "error",
        primary: { label: "5H", usedPercent: 0, remainingPercent: 0, resetsIn: `HTTP ${res.status}` },
        updatedAt,
        errorMessage: `Claude usage API returned HTTP ${res.status}`,
      };
    }

    const data = await res.json();
    return parseClaudeUsageJson(data);
  } catch (err) {
    return {
      provider: "claude",
      status: "error",
      primary: { label: "5H", usedPercent: 0, remainingPercent: 0, resetsIn: "ERR" },
      updatedAt,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}
