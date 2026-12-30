import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getDefaultConfigPath, loadConfigFile } from "@vibedeck/core";
import { probeConnectedHidDecks } from "@vibedeck/driver-hid";

const execFileAsync = promisify(execFile);

async function checkBinary(cmd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("which", [cmd], { timeout: 2000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runDoctor(configPath = getDefaultConfigPath()): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  // 1. Node version
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  checks.push({
    name: "Node.js",
    ok: major >= 22,
    detail: `v${process.versions.node} (requires >=22)`,
  });

  // 2. Config file
  try {
    const cfg = loadConfigFile(configPath);
    checks.push({
      name: "Config",
      ok: true,
      detail: `${configPath} (driver=${cfg.hardware.driver}, role=${cfg.machine.role})`,
    });
  } catch (err) {
    checks.push({
      name: "Config",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Connected Stream Deck HID hardware
  const decks = await probeConnectedHidDecks();
  checks.push({
    name: "Stream Deck HID",
    ok: decks.length > 0,
    detail:
      decks.length > 0
        ? `Found ${decks.length} device(s): ${decks.map((d) => `${d.model} (${d.serialNumber ?? d.path})`).join(", ")}`
        : "No USB HID Stream Deck detected (use --driver virtual to preview without hardware)",
  });

  // 4. Provider CLIs
  for (const bin of ["agy", "claude", "codex"]) {
    const found = await checkBinary(bin);
    checks.push({
      name: `CLI: ${bin}`,
      ok: Boolean(found),
      detail: found ?? "not found on PATH",
    });
  }

  // 5. Daemon health
  const hubUrl = process.env.VIBEDECK_HUB_URL ?? "http://127.0.0.1:9200";
  try {
    const res = await fetch(`${hubUrl}/health`, { signal: AbortSignal.timeout(1500) });
    checks.push({
      name: "Daemon",
      ok: res.ok,
      detail: res.ok ? `Running at ${hubUrl}` : `HTTP ${res.status} at ${hubUrl}`,
    });
  } catch {
    checks.push({
      name: "Daemon",
      ok: false,
      detail: `Not running at ${hubUrl} (start with \`vibedeck start\`)`,
    });
  }

  return checks;
}
