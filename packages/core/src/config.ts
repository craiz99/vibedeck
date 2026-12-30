import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";

// Allow each outer layer time to return the hub's decision, including on a spoke.
export const MAX_PERMISSION_SECONDS = 300;
export const SPOKE_TIMEOUT_SECONDS = MAX_PERMISSION_SECONDS + 5;
export const HOOK_CLIENT_TIMEOUT_SECONDS = SPOKE_TIMEOUT_SECONDS + 5;
export const PROVIDER_HOOK_TIMEOUT_SECONDS = HOOK_CLIENT_TIMEOUT_SECONDS + 5;

export const SlotRoleSchema = z.enum([
  "quota",
  "jobs",
  "session",
  "agent_slot",
  "action",
]);

export const HomeSlotConfigSchema = z.object({
  key: z.number().int().min(0).max(14),
  role: SlotRoleSchema,
  target: z.string().min(1),
  label: z.string().max(12).optional(),
});

export const VibeDeckConfigSchema = z.object({
  version: z.literal(1).default(1),
  machine: z
    .object({
      name: z.string().min(1).default(os.hostname().replace(/\.local$/, "")),
      role: z.enum(["standalone", "hub", "spoke"]).default("standalone"),
      listen: z.string().default("127.0.0.1:9200"),
      hub_url: z.string().url().optional(),
      auth_token_env: z.string().default("VIBEDECK_TOKEN"),
    })
    .default({}),
  hardware: z
    .object({
      driver: z.enum(["hid", "elgato-plugin", "virtual"]).default("hid"),
      model: z.literal("stream-deck-mk2").default("stream-deck-mk2"),
      serial: z.string().optional(),
      brightness: z.number().int().min(5).max(100).default(80),
      web_mirror_port: z.number().int().min(1024).max(65535).default(4173),
    })
    .default({}),
  providers: z
    .object({
      antigravity: z
        .object({
          enabled: z.boolean().default(true),
          quota_cmd: z.string().default("agy usage --json"),
          refresh_sec: z.number().int().min(30).default(300),
        })
        .default({}),
      claude: z
        .object({
          enabled: z.boolean().default(true),
          quota_source: z.enum(["keychain", "file", "auto"]).default("auto"),
          refresh_sec: z.number().int().min(30).default(300),
          hook_permission_timeout_sec: z.number().int().min(10).max(MAX_PERMISSION_SECONDS).default(120),
        })
        .default({}),
      codex: z
        .object({
          enabled: z.boolean().default(true),
          quota_source: z.string().default("~/.codex/auth.json"),
          refresh_sec: z.number().int().min(30).default(300),
          hook_permission_timeout_sec: z.number().int().min(10).max(MAX_PERMISSION_SECONDS).default(120),
        })
        .default({}),
    })
    .default({}),
  safety: z
    .object({
      require_hold_on_risky: z.boolean().default(true),
      hold_duration_ms: z.number().int().min(400).max(5000).default(1500),
      auto_decision_overlay: z.boolean().default(true),
      risky_patterns: z
        .array(z.string())
        .default([
          "rm\\s+-[a-zA-Z]*r[a-zA-Z]*f",
          "rm\\s+-[a-zA-Z]*f[a-zA-Z]*r",
          "git\\s+push\\s+.*(--force|-f\\b)",
          "git\\s+reset\\s+--hard",
          "DROP\\s+(TABLE|DATABASE)",
          "^sudo\\s+",
          "chmod\\s+-R\\s+777",
          "curl\\s+.*\\|\\s*(ba)?sh",
        ]),
    })
    .default({}),
  agent_canvas: z
    .object({
      allow_mcp_pages: z.boolean().default(true),
      default_slot_ttl_sec: z.number().int().min(30).max(86400).default(600),
      max_agent_pages: z.number().int().min(1).max(8).default(4),
    })
    .default({}),
  home_layout: z
    .array(HomeSlotConfigSchema)
    .length(15)
    .refine((slots) => new Set(slots.map((slot) => slot.key)).size === slots.length, {
      message: "Each home_layout key must be unique",
    })
    // The daemon indexes the rendered slots by physical key number.
    .transform((slots) => slots.sort((a, b) => a.key - b.key))
    .default([
      { key: 0, role: "quota", target: "antigravity", label: "AGY" },
      { key: 1, role: "quota", target: "claude", label: "CLAUDE" },
      { key: 2, role: "quota", target: "codex", label: "CODEX" },
      { key: 3, role: "jobs", target: "any", label: "JOBS" },
      { key: 4, role: "action", target: "pages", label: "PAGES" },
      { key: 5, role: "session", target: "any", label: "SESS 1" },
      { key: 6, role: "session", target: "any", label: "SESS 2" },
      { key: 7, role: "session", target: "any", label: "SESS 3" },
      { key: 8, role: "session", target: "any", label: "SESS 4" },
      { key: 9, role: "action", target: "focus", label: "FOCUS" },
      { key: 10, role: "agent_slot", target: "any", label: "SLOT 1" },
      { key: 11, role: "agent_slot", target: "any", label: "SLOT 2" },
      { key: 12, role: "agent_slot", target: "any", label: "SLOT 3" },
      { key: 13, role: "agent_slot", target: "any", label: "SLOT 4" },
      { key: 14, role: "action", target: "interrupt", label: "STOP" },
    ]),
});

export type VibeDeckConfig = z.infer<typeof VibeDeckConfigSchema>;
export type HomeSlotConfig = z.infer<typeof HomeSlotConfigSchema>;

export function getDefaultConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.length > 0 ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "vibedeck", "config.yaml");
}

export function createDefaultConfig(): VibeDeckConfig {
  return VibeDeckConfigSchema.parse({});
}

export function parseConfigYaml(yamlText: string): VibeDeckConfig {
  const raw = YAML.parse(yamlText);
  return VibeDeckConfigSchema.parse(raw ?? {});
}

export function serializeConfigYaml(config: VibeDeckConfig): string {
  return YAML.stringify(config, { lineWidth: 100 });
}

export function loadConfigFile(configPath = getDefaultConfigPath()): VibeDeckConfig {
  if (!fs.existsSync(configPath)) {
    return createDefaultConfig();
  }
  const text = fs.readFileSync(configPath, "utf8");
  return parseConfigYaml(text);
}

export function saveConfigFile(
  config: VibeDeckConfig,
  configPath = getDefaultConfigPath()
): void {
  const validated = VibeDeckConfigSchema.parse(config);
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath, serializeConfigYaml(validated), "utf8");
}

export function parseListenAddress(listen: string): { host: string; port: number } {
  const lastColon = listen.lastIndexOf(":");
  if (lastColon === -1) {
    return { host: "127.0.0.1", port: 9200 };
  }
  const host = listen.slice(0, lastColon) || "127.0.0.1";
  const port = Number.parseInt(listen.slice(lastColon + 1), 10);
  return {
    host,
    port: Number.isFinite(port) && port >= 0 ? port : 9200,
  };
}
