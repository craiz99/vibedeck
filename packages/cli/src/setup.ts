import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROVIDER_HOOK_TIMEOUT_SECONDS } from "@vibedeck/core";

export interface SetupOptions {
  homeDir?: string;
  repoRoot: string;
  hubUrl?: string;
  providers?: Array<"antigravity" | "claude" | "codex">;
}

export interface SetupResult {
  modifiedFiles: string[];
  backups: string[];
  installedSkills: string[];
}

function backupIfExists(filePath: string, backups: string[]): void {
  if (fs.existsSync(filePath)) {
    const bak = `${filePath}.vibedeck.bak`;
    if (!fs.existsSync(bak)) {
      fs.copyFileSync(filePath, bak);
      backups.push(bak);
    }
  }
}

function requireObject(value: unknown, location: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected a JSON object at ${location}`);
  }
  return value as Record<string, unknown>;
}

function readSettings(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  const contents = fs.readFileSync(filePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (cause) {
    throw new Error(`Invalid JSON in ${filePath}`, { cause });
  }
  return requireObject(parsed, filePath);
}

function settingsSection(settings: Record<string, unknown>, name: string, filePath: string) {
  return settings[name] === undefined ? {} : requireObject(settings[name], `${filePath}.${name}`);
}

function hookEntries(hooks: Record<string, unknown>, event: string, filePath: string): unknown[] {
  const entries = hooks[event];
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) throw new Error(`Expected an array at ${filePath}.hooks.${event}`);
  return entries;
}

function writeJson(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function copySkill(skillSrc: string, destDir: string, installedSkills: string[]): void {
  if (!fs.existsSync(skillSrc)) return;
  fs.mkdirSync(destDir, { recursive: true });
  const destFile = path.join(destDir, "SKILL.md");
  fs.copyFileSync(skillSrc, destFile);
  installedSkills.push(destFile);
}

/**
 * Non-destructively wires VibeDeck hooks, MCP server entries, and the vibedeck-agent
 * Skill into Google Antigravity, Claude Code, and OpenAI Codex.
 */
export function runProviderSetup(opts: SetupOptions): SetupResult {
  const home = opts.homeDir ?? os.homedir();
  const hubUrl = (opts.hubUrl ?? "http://127.0.0.1:9200").replace(/\/$/, "");
  const providers = opts.providers ?? ["antigravity", "claude", "codex"];
  const nodeBin = process.env.VIBEDECK_NODE_BIN || "node";
  const quotedNode = nodeBin.includes(" ") ? `"${nodeBin}"` : nodeBin;

  const cliEntry = path.resolve(opts.repoRoot, "packages/cli/dist/index.js");
  const mcpEntry = path.resolve(opts.repoRoot, "packages/mcp-server/dist/index.js");
  const skillSrc = path.resolve(opts.repoRoot, "skills/vibedeck-agent/SKILL.md");

  const modifiedFiles: string[] = [];
  const backups: string[] = [];
  const installedSkills: string[] = [];

  // 1. Google Antigravity (~/.gemini/config/{hooks.json, mcp_config.json, skills/vibedeck-agent/SKILL.md})
  if (providers.includes("antigravity")) {
    const agyConfigDir = path.join(home, ".gemini", "config");
    const agyHooksPath = path.join(agyConfigDir, "hooks.json");
    backupIfExists(agyHooksPath, backups);
    const agyHooks = readSettings(agyHooksPath);
    const hooksObj = settingsSection(agyHooks, "hooks", agyHooksPath);
    const agyCmd = `${quotedNode} "${cliEntry}" hook antigravity`;
    for (const ev of ["SessionStart", "PreInvocation", "PostInvocation", "Stop"]) {
      const existing = hookEntries(hooksObj, ev, agyHooksPath);
      if (!existing.some((h) => JSON.stringify(h).includes("vibedeck"))) {
        existing.push({ type: "command", command: agyCmd, timeout: 5 });
      }
      hooksObj[ev] = existing;
    }
    for (const ev of ["PreToolUse", "PostToolUse"]) {
      const existing = hookEntries(hooksObj, ev, agyHooksPath);
      if (!existing.some((h) => JSON.stringify(h).includes("vibedeck"))) {
        existing.push({ matcher: "*", hooks: [{ type: "command", command: agyCmd, timeout: 5 }] });
      }
      hooksObj[ev] = existing;
    }
    agyHooks.hooks = hooksObj;
    writeJson(agyHooksPath, agyHooks);
    modifiedFiles.push(agyHooksPath);

    const agyMcpPath = path.join(agyConfigDir, "mcp_config.json");
    backupIfExists(agyMcpPath, backups);
    const agyMcp = readSettings(agyMcpPath);
    const servers = settingsSection(agyMcp, "mcpServers", agyMcpPath);
    servers.vibedeck = {
      command: nodeBin,
      args: [mcpEntry],
      env: { VIBEDECK_HUB_URL: hubUrl },
    };
    agyMcp.mcpServers = servers;
    writeJson(agyMcpPath, agyMcp);
    modifiedFiles.push(agyMcpPath);

    copySkill(skillSrc, path.join(agyConfigDir, "skills", "vibedeck-agent"), installedSkills);
  }

  // 2. Claude Code (~/.claude/settings.json HTTP hooks + ~/.claude.json MCP + skill)
  if (providers.includes("claude")) {
    const claudeDir = path.join(home, ".claude");
    const settingsPath = path.join(claudeDir, "settings.json");
    backupIfExists(settingsPath, backups);
    const settings = readSettings(settingsPath);
    const hooksObj = settingsSection(settings, "hooks", settingsPath);
    const hookUrl = `${hubUrl}/hooks/claude`;

    const claudeEvents = [
      "SessionStart",
      "SessionEnd",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PermissionRequest",
      "Notification",
      "Stop",
    ];
    for (const ev of claudeEvents) {
      const existing = hookEntries(hooksObj, ev, settingsPath);
      if (!existing.some((h) => JSON.stringify(h).includes("/hooks/claude"))) {
        existing.push({
          matcher: "",
          hooks: [
            {
              type: "http",
              url: hookUrl,
              timeout: ev === "PermissionRequest" ? PROVIDER_HOOK_TIMEOUT_SECONDS : 5,
            },
          ],
        });
      }
      hooksObj[ev] = existing;
    }
    settings.hooks = hooksObj;
    writeJson(settingsPath, settings);
    modifiedFiles.push(settingsPath);

    const claudeJsonPath = path.join(home, ".claude.json");
    backupIfExists(claudeJsonPath, backups);
    const claudeJson = readSettings(claudeJsonPath);
    const mcpServers = settingsSection(claudeJson, "mcpServers", claudeJsonPath);
    mcpServers.vibedeck = {
      command: nodeBin,
      args: [mcpEntry],
      env: { VIBEDECK_HUB_URL: hubUrl },
    };
    claudeJson.mcpServers = mcpServers;
    writeJson(claudeJsonPath, claudeJson);
    modifiedFiles.push(claudeJsonPath);

    copySkill(skillSrc, path.join(claudeDir, "skills", "vibedeck-agent"), installedSkills);
  }

  // 3. OpenAI Codex (~/.codex/hooks.json + ~/.codex/config.toml MCP + skill)
  if (providers.includes("codex")) {
    const codexDir = path.join(home, ".codex");
    const codexHooksPath = path.join(codexDir, "hooks.json");
    backupIfExists(codexHooksPath, backups);
    const codexHooks = readSettings(codexHooksPath);
    const hooksObj = settingsSection(codexHooks, "hooks", codexHooksPath);
    const codexCmd = `${quotedNode} "${cliEntry}" hook codex`;

    const codexEvents = [
      "SessionStart",
      "SessionEnd",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PermissionRequest",
      "SubagentStart",
      "SubagentStop",
      "Stop",
    ];
    for (const ev of codexEvents) {
      const existing = hookEntries(hooksObj, ev, codexHooksPath);
      if (!existing.some((h) => JSON.stringify(h).includes("hook codex"))) {
        existing.push({
          hooks: [
            {
              type: "command",
              command: codexCmd,
              timeout: ev === "PermissionRequest" ? PROVIDER_HOOK_TIMEOUT_SECONDS : 5,
            },
          ],
        });
      }
      hooksObj[ev] = existing;
    }
    codexHooks.hooks = hooksObj;
    writeJson(codexHooksPath, codexHooks);
    modifiedFiles.push(codexHooksPath);

    const codexTomlPath = path.join(codexDir, "config.toml");
    backupIfExists(codexTomlPath, backups);
    const currentToml = fs.existsSync(codexTomlPath) ? fs.readFileSync(codexTomlPath, "utf8") : "";
    if (!currentToml.includes("[mcp_servers.vibedeck]")) {
      const block = `\n# Added by vibedeck setup\n[mcp_servers.vibedeck]\ncommand = "${nodeBin.replace(/\\/g, "\\\\")}"\nargs = ["${mcpEntry.replace(/\\/g, "\\\\")}"]\n\n[mcp_servers.vibedeck.env]\nVIBEDECK_HUB_URL = "${hubUrl}"\n`;
      fs.mkdirSync(codexDir, { recursive: true });
      fs.writeFileSync(codexTomlPath, currentToml + block, "utf8");
      modifiedFiles.push(codexTomlPath);
    }

    copySkill(skillSrc, path.join(codexDir, "skills", "vibedeck-agent"), installedSkills);
  }

  return { modifiedFiles, backups, installedSkills };
}
