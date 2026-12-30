#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  HOOK_CLIENT_TIMEOUT_SECONDS,
  getDefaultConfigPath,
  loadConfigFile,
  saveConfigFile,
  serializeConfigYaml,
  type DriverKind,
} from "@vibedeck/core";
import { VibeDeckDaemon } from "@vibedeck/daemon";
import { runProviderSetup } from "./setup.js";
import { runDoctor } from "./doctor.js";
import { writeLaunchAgentFile } from "./launchagent.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    const chunks: Buffer[] = [];
    process.stdin.on("data", (c: Buffer) => chunks.push(c));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", () => resolve(""));
  });
}

async function cmdStart(args: string[]): Promise<void> {
  const configPath = getFlag(args, "--config") ?? getDefaultConfigPath();
  const config = loadConfigFile(configPath);
  const driverOverride = getFlag(args, "--driver") as DriverKind | undefined;
  if (driverOverride && ["hid", "elgato-plugin", "virtual"].includes(driverOverride)) {
    config.hardware.driver = driverOverride as "hid" | "elgato-plugin" | "virtual";
  }

  if (!fs.existsSync(configPath)) {
    saveConfigFile(config, configPath);
  }

  const webUiDir = path.resolve(REPO_ROOT, "packages/web-ui");
  const daemon = new VibeDeckDaemon({
    config,
    configPath,
    webUiDir,
  });

  await daemon.start();
  console.log(`VibeDeck daemon started:`);
  console.log(`  API / Hooks:  http://${config.machine.listen}`);
  console.log(`  Web Mirror:   http://127.0.0.1:${daemon.mirrorPort}`);
  console.log(`  Driver:       ${daemon.driver.kind}`);
  console.log(`  Config:       ${configPath}`);

  const shutdown = async () => {
    console.log("\nShutting down VibeDeck...");
    await daemon.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function cmdHook(args: string[]): Promise<void> {
  const provider = args[0] ?? "custom";
  const raw = await readStdin();
  const hubUrl = (process.env.VIBEDECK_HUB_URL ?? "http://127.0.0.1:9200").replace(/\/$/, "");
  const token = process.env.VIBEDECK_TOKEN;

  try {
    const res = await fetch(`${hubUrl}/hooks/${provider}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: raw.trim() || "{}",
      signal: AbortSignal.timeout(HOOK_CLIENT_TIMEOUT_SECONDS * 1000),
    });
    const text = await res.text();
    if (text && text !== "{}") {
      process.stdout.write(text);
    }
  } catch {
    // Fail open silently if VibeDeck daemon is not running so coding agents are never blocked.
  }
}

async function cmdSetup(args: string[]): Promise<void> {
  const hubUrl = getFlag(args, "--hub-url") ?? "http://127.0.0.1:9200";
  const homeDir = getFlag(args, "--home");
  const res = runProviderSetup({ repoRoot: REPO_ROOT, hubUrl, homeDir });

  console.log("VibeDeck setup complete!\n");
  console.log("Modified config files:");
  for (const f of res.modifiedFiles) console.log(`  ✓ ${f}`);
  if (res.installedSkills.length > 0) {
    console.log("\nInstalled vibedeck-agent Skill:");
    for (const s of res.installedSkills) console.log(`  ✓ ${s}`);
  }
  if (res.backups.length > 0) {
    console.log("\nBackups created:");
    for (const b of res.backups) console.log(`  • ${b}`);
  }
  console.log("\nNote for OpenAI Codex: run `/hooks` inside Codex once to review and trust the new hooks.");
}

async function cmdDoctor(args: string[]): Promise<void> {
  const configPath = getFlag(args, "--config") ?? getDefaultConfigPath();
  const checks = await runDoctor(configPath);
  for (const c of checks) {
    console.log(`${c.ok ? "✓" : "✗"} ${c.name.padEnd(18)} ${c.detail}`);
  }
}

async function cmdSimulate(args: string[]): Promise<void> {
  const scenario = args[0] ?? "perm-safe";
  const hubUrl = (process.env.VIBEDECK_HUB_URL ?? "http://127.0.0.1:9200").replace(/\/$/, "");
  const token = process.env.VIBEDECK_TOKEN;
  const res = await fetch(`${hubUrl}/api/simulate/${encodeURIComponent(scenario)}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  console.log(await res.text());
}

async function cmdInstallAgent(args: string[]): Promise<void> {
  const homeDir = getFlag(args, "--home");
  const noLoad = args.includes("--no-load");
  const plistPath = writeLaunchAgentFile(REPO_ROOT, homeDir);
  console.log(`Wrote LaunchAgent plist: ${plistPath}`);
  if (process.platform === "darwin" && !noLoad) {
    try {
      execFileSync("launchctl", ["unload", plistPath], { stdio: "ignore" });
    } catch {
      // ignore if not loaded
    }
    execFileSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });
    console.log("Loaded com.vibedeck.daemon LaunchAgent.");
  }
}

async function cmdUninstallAgent(): Promise<void> {
  const plistPath = path.join(process.env.HOME ?? "", "Library", "LaunchAgents", "com.vibedeck.daemon.plist");
  if (process.platform === "darwin" && fs.existsSync(plistPath)) {
    try {
      execFileSync("launchctl", ["unload", "-w", plistPath], { stdio: "ignore" });
    } catch {
      // ignore
    }
  }
  if (fs.existsSync(plistPath)) {
    fs.unlinkSync(plistPath);
    console.log(`Removed ${plistPath}`);
  } else {
    console.log("LaunchAgent plist not found.");
  }
}

function printHelp(): void {
  console.log(`VibeDeck CLI — Drive an Elgato Stream Deck MK.2 for Antigravity, Codex & Claude Code

Usage:
  vibedeck start [--driver hid|elgato-plugin|virtual] [--config <path>]
  vibedeck setup [--hub-url http://127.0.0.1:9200]
  vibedeck doctor [--config <path>]
  vibedeck simulate <quotas|perm-safe|perm-risky|mcp-choice|agent-page>
  vibedeck hook <antigravity|claude|codex>
  vibedeck config
  vibedeck install-agent
  vibedeck uninstall-agent
`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "start":
      return cmdStart(rest);
    case "setup":
      return cmdSetup(rest);
    case "doctor":
      return cmdDoctor(rest);
    case "simulate":
      return cmdSimulate(rest);
    case "hook":
      return cmdHook(rest);
    case "config":
      console.log(serializeConfigYaml(loadConfigFile(getFlag(rest, "--config") ?? getDefaultConfigPath())));
      return;
    case "install-agent":
      return cmdInstallAgent(rest);
    case "uninstall-agent":
      return cmdUninstallAgent();
    default:
      printHelp();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
