#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export interface McpBridgeConfig {
  hubUrl: string;
  authToken?: string;
}

async function callDaemon(
  cfg: McpBridgeConfig,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
  timeoutMs = 190_000
): Promise<unknown> {
  const url = `${cfg.hubUrl.replace(/\/$/, "")}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cfg.authToken ? { Authorization: `Bearer ${cfg.authToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`VibeDeck daemon HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

export function createVibeDeckMcpServer(cfg: McpBridgeConfig): McpServer {
  const server = new McpServer({
    name: "vibedeck",
    version: "0.1.0",
  });

  server.tool(
    "deck_get_state",
    "Inspect the Stream Deck MK.2 state: active view, quotas (Antigravity/Claude/Codex), active sessions, pending decisions, and open agent-claimable slots.",
    {},
    async () => {
      const state = (await callDaemon(cfg, "GET", "/api/state", undefined, 10_000)) as Record<
        string,
        unknown
      >;
      // Omit raw SVGs to keep agent context compact
      const { renderedKeys: _omit, ...compact } = state;
      return {
        content: [{ type: "text", text: JSON.stringify(compact, null, 2) }],
      };
    }
  );

  server.tool(
    "deck_claim_slot",
    "Claim or update a flexible agent slot on the Stream Deck Home grid to display a live metric, progress ring, status badge, or interactive button.",
    {
      slotId: z.string().optional().describe("Stable ID to update an existing slot you own"),
      preferredKey: z
        .union([z.number().int().min(0).max(14), z.literal("auto")])
        .optional()
        .describe("Specific agent_slot key index or 'auto'"),
      ownerAgent: z.string().default("agent").describe("Short name of your agent/task"),
      provider: z.enum(["antigravity", "claude", "codex", "custom"]).optional(),
      title: z.string().max(12).describe("Short 1-2 word headline (fits 72x72 LCD)"),
      value: z.string().max(12).optional().describe("Primary readout e.g. '42/42 ✓' or '142 KB'"),
      subtitle: z.string().max(12).optional().describe("Short footer label"),
      progress: z.number().min(0).max(1).optional().describe("Optional 0..1 progress ring value"),
      style: z.enum(["status", "ring", "bar", "action"]).optional(),
      color: z.string().optional().describe("Hex accent color e.g. '#22c55e'"),
      bg: z.string().optional().describe("Hex background color e.g. '#0b221a'"),
      icon: z.string().max(2).optional().describe("Single glyph/emoji for action style"),
      danger: z.boolean().optional().describe("If true, pressing requires Hold-to-Confirm"),
      ttlSec: z.number().int().min(30).max(86400).optional(),
      eventName: z
        .string()
        .optional()
        .describe("Optional event name emitted when the user presses this key"),
      openUrl: z.string().url().optional().describe("Optional URL opened on macOS when pressed"),
    },
    async (args) => {
      const onPress = args.openUrl
        ? { action: "open_url", url: args.openUrl }
        : args.eventName
          ? { action: "emit_event", eventName: args.eventName }
          : undefined;

      const result = await callDaemon(cfg, "POST", "/api/slots/claim", {
        ...args,
        onPress,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "deck_release_slot",
    "Release a previously claimed flexible agent slot when your task completes.",
    {
      slotId: z.string().describe("The slotId returned by deck_claim_slot"),
    },
    async ({ slotId }) => {
      const result = await callDaemon(
        cfg,
        "DELETE",
        `/api/slots/${encodeURIComponent(slotId)}`
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "deck_create_page",
    "Create or update a temporary multi-key agent dashboard page (keys 1..14; key 0 is always Home) for custom workflows like release checklists, test matrices, or deploy controls.",
    {
      pageId: z.string().describe("Unique page identifier"),
      title: z.string().max(12).describe("Short page title"),
      ownerAgent: z.string().default("agent"),
      provider: z.enum(["antigravity", "claude", "codex", "custom"]).optional(),
      switchImmediately: z.boolean().default(false),
      ttlSec: z.number().int().min(30).max(7200).optional(),
      keys: z.array(
        z.object({
          index: z.number().int().min(1).max(14),
          title: z.string().max(12),
          value: z.string().max(12).optional(),
          subtitle: z.string().max(12).optional(),
          progress: z.number().min(0).max(1).optional(),
          style: z.enum(["status", "ring", "bar", "action"]).optional(),
          color: z.string().optional(),
          bg: z.string().optional(),
          icon: z.string().max(2).optional(),
          danger: z.boolean().optional(),
          eventName: z.string().optional(),
          openUrl: z.string().url().optional(),
        })
      ),
    },
    async (args) => {
      const result = await callDaemon(cfg, "POST", "/api/pages", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "deck_ask_decision",
    "Pop an interactive multi-choice Decision Overlay on the Stream Deck MK.2 (plus macOS banner) and block until the user presses one of the hardware option keys.",
    {
      prompt: z.string().describe("Clear question shown in the macOS banner and deck inspector"),
      agentName: z.string().default("Agent"),
      provider: z.enum(["antigravity", "claude", "codex", "custom"]).optional(),
      options: z
        .array(
          z.object({
            id: z.string(),
            label: z.string().max(10).describe("Short label for the LCD key"),
            subtitle: z.string().max(10).optional(),
            color: z.string().optional(),
            danger: z.boolean().optional(),
          })
        )
        .min(1)
        .max(4),
      timeoutSec: z.number().int().min(5).max(300).default(120),
    },
    async (args) => {
      const result = await callDaemon(
        cfg,
        "POST",
        "/api/decisions/ask",
        args,
        (args.timeoutSec + 10) * 1000
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "deck_wait_button",
    "Wait for the user to press an agent-created custom action button on the Stream Deck.",
    {
      eventName: z.string().optional().describe("Specific eventName to wait for, or omit for any"),
      timeoutSec: z.number().int().min(1).max(300).default(60),
    },
    async (args) => {
      const result = await callDaemon(
        cfg,
        "POST",
        "/api/events/wait",
        args,
        (args.timeoutSec + 10) * 1000
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  return server;
}

export async function runStdioMcpServer(): Promise<void> {
  const hubUrl = process.env.VIBEDECK_HUB_URL ?? "http://127.0.0.1:9200";
  const authToken = process.env.VIBEDECK_TOKEN;
  const server = createVibeDeckMcpServer({ hubUrl, authToken });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Run when invoked directly as a CLI binary
const isDirectRun =
  process.argv[1]?.endsWith("index.js") || process.argv[1]?.endsWith("vibedeck-mcp");
if (isDirectRun) {
  runStdioMcpServer().catch((err) => {
    console.error("vibedeck-mcp fatal:", err);
    process.exit(1);
  });
}
