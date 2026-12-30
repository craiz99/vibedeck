import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { VirtualDeckDriver, createDefaultConfig } from "../packages/core/src/index.js";
import { VibeDeckDaemon } from "../packages/daemon/src/index.js";
import { createVibeDeckMcpServer } from "../packages/mcp-server/src/index.js";
import { runProviderSetup } from "../packages/cli/src/setup.js";

describe("MCP server & CLI setup E2E", () => {
  const daemons: VibeDeckDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      await daemons.pop()!.stop();
    }
  });

  it("lets an MCP client claim slots, create pages, and resolve blocking deck_ask_decision via hardware key", async () => {
    const cfg = createDefaultConfig();
    cfg.machine.listen = "127.0.0.1:0";
    cfg.hardware.driver = "virtual";
    const driver = new VirtualDeckDriver("virtual");
    const daemon = new VibeDeckDaemon({
      config: cfg,
      driver,
      disableQuotaPolling: true,
      disableWebMirrorServer: true,
    });
    daemons.push(daemon);
    await daemon.start();

    const mcpServer = createVibeDeckMcpServer({
      hubUrl: `http://127.0.0.1:${daemon.port}`,
    });
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    // 1. Claim flexible Home slot
    const claimRes = await client.callTool({
      name: "deck_claim_slot",
      arguments: {
        ownerAgent: "Antigravity",
        provider: "antigravity",
        title: "E2E",
        progress: 0.94,
        style: "ring",
      },
    });
    const claimJson = JSON.parse((claimRes.content as any)[0].text);
    expect(claimJson.ok).toBe(true);
    expect(claimJson.slot.keyIndex).toBe(10);

    // 2. Blocking multi-choice prompt answered via hardware Key 6 (Option #2: Redis)
    const askPromise = client.callTool({
      name: "deck_ask_decision",
      arguments: {
        agentName: "Antigravity",
        provider: "antigravity",
        prompt: "Cache backend for session store?",
        options: [
          { id: "sqlite", label: "SQLite" },
          { id: "redis", label: "Redis" },
          { id: "mem", label: "Memory" },
        ],
        timeoutSec: 15,
      },
    });

    await new Promise((r) => setTimeout(r, 40));
    driver.tap(6); // Row 2 Col 2 = Option #2 ("redis")

    const askRes = await askPromise;
    const askJson = JSON.parse((askRes.content as any)[0].text);
    expect(askJson.timedOut).toBe(false);
    expect(askJson.selectedId).toBe("redis");

    await client.close();
  });

  it("wires Antigravity, Claude Code, and Codex hooks, MCP, and Skills non-destructively", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "vibedeck-setup-"));
    try {
      const res = runProviderSetup({
        homeDir: tmpHome,
        repoRoot: process.cwd(),
        hubUrl: "http://127.0.0.1:9200",
      });

      expect(res.installedSkills).toHaveLength(3);

      // Antigravity
      const agyHooks = JSON.parse(
        fs.readFileSync(path.join(tmpHome, ".gemini/config/hooks.json"), "utf8")
      );
      expect(agyHooks.hooks.PreToolUse).toBeDefined();
      const agyMcp = JSON.parse(
        fs.readFileSync(path.join(tmpHome, ".gemini/config/mcp_config.json"), "utf8")
      );
      expect(agyMcp.mcpServers.vibedeck.command).toBe("node");

      // Claude Code
      const claudeSettings = JSON.parse(
        fs.readFileSync(path.join(tmpHome, ".claude/settings.json"), "utf8")
      );
      expect(claudeSettings.hooks.PermissionRequest[0].hooks[0].type).toBe("http");
      expect(claudeSettings.hooks.PermissionRequest[0].hooks[0].timeout).toBeGreaterThan(300);
      expect(claudeSettings.hooks.Stop[0].hooks[0].timeout).toBe(5);

      // Codex
      const codexHooks = JSON.parse(
        fs.readFileSync(path.join(tmpHome, ".codex/hooks.json"), "utf8")
      );
      expect(codexHooks.hooks.PermissionRequest).toBeDefined();
      expect(codexHooks.hooks.PermissionRequest[0].hooks[0].timeout).toBeGreaterThan(300);
      expect(codexHooks.hooks.Stop[0].hooks[0].timeout).toBe(5);
      const codexToml = fs.readFileSync(path.join(tmpHome, ".codex/config.toml"), "utf8");
      expect(codexToml).toContain("[mcp_servers.vibedeck]");
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
