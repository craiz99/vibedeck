import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DeckStateStore,
  VirtualDeckDriver,
  VibeDeckConfigSchema,
  SPOKE_TIMEOUT_SECONDS,
  getDefaultConfigPath,
  parseListenAddress,
  saveConfigFile,
  serializeConfigYaml,
  type DeckDriver,
  type DecisionResolution,
  type LogicalKeySlot,
  type Provider,
  type RenderedKeyFrame,
  type VibeDeckConfig,
} from "@vibedeck/core";
import { KeyRenderer } from "@vibedeck/renderer";
import {
  focusMacApplication,
  formatPermissionHookResponse,
  normalizeHookPayload,
  openUrlOnMac,
  pollAntigravityQuota,
  pollClaudeQuota,
  pollCodexQuota,
  sendMacNotification,
} from "@vibedeck/adapters";
import { HidDeckDriver } from "@vibedeck/driver-hid";
import { ElgatoBridgeDriver } from "@vibedeck/elgato-plugin";
import { HoldController } from "./hold-controller.js";

export interface VibeDeckDaemonOptions {
  config: VibeDeckConfig;
  configPath?: string;
  driver?: DeckDriver;
  webUiDir?: string;
  disableQuotaPolling?: boolean;
  disableWebMirrorServer?: boolean;
}

interface PendingWaiter<T> {
  resolve: (value: T) => void;
  timer: ReturnType<typeof setTimeout>;
  createdAt: number;
}

interface ButtonEventPayload {
  eventName: string;
  source: "agent_slot" | "agent_page";
  slotId?: string;
  pageId?: string;
  keyIndex: number;
  machineName: string;
  payload?: Record<string, unknown>;
  timestamp: string;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

export class VibeDeckDaemon {
  readonly store: DeckStateStore;
  readonly renderer: KeyRenderer;
  readonly driver: DeckDriver;
  private readonly configPath: string;
  private readonly opts: VibeDeckDaemonOptions;
  private readonly holdController: HoldController;

  private httpServer: http.Server | null = null;
  private mirrorServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private mirrorClients = new Set<WebSocket>();
  private decisionWaiters = new Map<string, PendingWaiter<DecisionResolution | null>>();
  private buttonWaiters: Array<{
    eventName?: string;
    resolve: (ev: ButtonEventPayload | null) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private quotaTimer: ReturnType<typeof setInterval> | null = null;
  private latestFrames: RenderedKeyFrame[] = [];
  private boundPort = 0;
  private boundMirrorPort = 0;

  constructor(opts: VibeDeckDaemonOptions) {
    this.opts = opts;
    this.configPath = opts.configPath ?? getDefaultConfigPath();
    this.renderer = new KeyRenderer();
    this.driver = opts.driver ?? this.createDriver(opts.config);
    this.store = new DeckStateStore(opts.config, this.driver.kind);

    this.holdController = new HoldController({
      getSlot: (keyIndex) => this.store.buildLogicalKeys()[keyIndex],
      // A slot can be reclaimed with a different action under the same ID.
      getHoldTarget: ({ onPress }) =>
        onPress.type === "agent_slot_press" ? this.store.getAgentSlotById(onPress.slotId) : undefined,
      onProgress: (keyIndex, progress) => this.store.setHoldProgress(keyIndex, progress),
      onTrigger: (slot) => {
        void this.executeSlotBehavior(slot);
      },
      onShortTapBlocked: (slot) => {
        this.store.log(
          "safety",
          `Safety rail blocked 1-tap on key ${slot.keyIndex} — hold ${((slot.holdDurationMs ?? 1500) / 1000).toFixed(1)}s to confirm`
        );
      },
    });

    this.driver.onKeyDown((idx) => this.holdController.handleKeyDown(idx));
    this.driver.onKeyUp((idx) => this.holdController.handleKeyUp(idx));
    this.store.on("change", () => {
      void this.syncDisplay();
    });
  }

  get port(): number {
    return this.boundPort;
  }

  get mirrorPort(): number {
    return this.boundMirrorPort;
  }

  private createDriver(config: VibeDeckConfig): DeckDriver {
    if (config.hardware.driver === "hid") {
      return new HidDeckDriver({
        serial: config.hardware.serial,
        brightness: config.hardware.brightness,
        onStatusChange: ({ connected, serial, message }) => {
          this.store.setHardwareStatus(connected, serial, "hid");
          if (message) this.store.log("daemon", message);
        },
      });
    }
    if (config.hardware.driver === "elgato-plugin") {
      return new ElgatoBridgeDriver();
    }
    return new VirtualDeckDriver("virtual");
  }

  async start(): Promise<void> {
    await this.driver.start();
    this.store.setHardwareStatus(this.driver.isConnected, this.driver.serial, this.driver.kind);
    await this.driver.setBrightness(this.store.getConfig().hardware.brightness);

    const { host, port } = parseListenAddress(this.store.getConfig().machine.listen);
    this.httpServer = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    this.wss = new WebSocketServer({ noServer: true });
    this.httpServer.on("upgrade", (req, socket, head) => {
      const urlPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (urlPath === "/ws/mirror") {
        if (!this.isAuthorizedRequest(req)) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
        this.wss!.handleUpgrade(req, socket, head, (ws) => {
          this.attachMirrorSocket(ws);
        });
      } else if (urlPath === "/bridge/elgato") {
        this.wss!.handleUpgrade(req, socket, head, (ws) => {
          if (this.driver instanceof ElgatoBridgeDriver) {
            this.driver.attachClient(ws);
            this.store.setHardwareStatus(true, "ELGATO-SDPLUGIN-BRIDGE", "elgato-plugin");
            this.store.log("daemon", "Elgato .sdPlugin bridge attached");
          } else {
            ws.close(1011, "Daemon is not running in elgato-plugin driver mode");
          }
        });
      } else {
        socket.destroy();
      }
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once("error", reject);
      this.httpServer!.listen(port, host, () => {
        const addr = this.httpServer!.address();
        this.boundPort = typeof addr === "object" && addr ? addr.port : port;
        resolve();
      });
    });

    if (!this.opts.disableWebMirrorServer && this.opts.webUiDir && fs.existsSync(this.opts.webUiDir)) {
      await this.startWebMirrorServer(this.opts.webUiDir);
    }

    await this.syncDisplay();

    this.pruneTimer = setInterval(() => {
      this.store.pruneExpired();
    }, 5000);

    if (!this.opts.disableQuotaPolling) {
      void this.refreshAllQuotas();
      const intervalMs =
        Math.min(
          this.store.getConfig().providers.antigravity.refresh_sec,
          this.store.getConfig().providers.claude.refresh_sec,
          this.store.getConfig().providers.codex.refresh_sec
        ) * 1000;
      this.quotaTimer = setInterval(() => {
        void this.refreshAllQuotas();
      }, Math.max(30_000, intervalMs));
    }

    this.store.log(
      "daemon",
      `VibeDeck listening on http://${host}:${this.boundPort} (driver=${this.driver.kind}, role=${this.store.getConfig().machine.role})`
    );
  }

  async stop(): Promise<void> {
    this.holdController.dispose();
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    if (this.quotaTimer) clearInterval(this.quotaTimer);

    for (const waiter of this.decisionWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.decisionWaiters.clear();

    for (const bw of this.buttonWaiters) {
      clearTimeout(bw.timer);
      bw.resolve(null);
    }
    this.buttonWaiters = [];

    for (const ws of this.mirrorClients) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.mirrorClients.clear();

    await this.driver.stop();
    if (this.mirrorServer) {
      await new Promise<void>((resolve) => this.mirrorServer!.close(() => resolve()));
      this.mirrorServer = null;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
    }
  }

  async refreshQuota(provider: Exclude<Provider, "custom">): Promise<void> {
    const cfg = this.store.getConfig().providers;
    if (provider === "antigravity" && cfg.antigravity.enabled) {
      const snap = await pollAntigravityQuota(cfg.antigravity.quota_cmd);
      this.store.updateQuota(snap);
    } else if (provider === "claude" && cfg.claude.enabled) {
      const snap = await pollClaudeQuota(cfg.claude.quota_source);
      this.store.updateQuota(snap);
    } else if (provider === "codex" && cfg.codex.enabled) {
      const snap = await pollCodexQuota(cfg.codex.quota_source);
      this.store.updateQuota(snap);
    }
  }

  async refreshAllQuotas(): Promise<void> {
    await Promise.allSettled([
      this.refreshQuota("antigravity"),
      this.refreshQuota("claude"),
      this.refreshQuota("codex"),
    ]);
  }

  private isAuthorizedRequest(req: http.IncomingMessage): boolean {
    const cfg = this.store.getConfig();
    const { host } = parseListenAddress(cfg.machine.listen);
    const requiresToken = cfg.machine.role === "hub" || !isLoopbackHost(host);
    if (!requiresToken) return true;

    const expected = process.env[cfg.machine.auth_token_env];
    if (!expected) {
      // Allow local loopback calls even in hub mode if token env var is unset
      const remote = req.socket.remoteAddress ?? "";
      return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    }

    const authHeader = req.headers.authorization ?? "";
    const queryToken = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("token");
    return authHeader === `Bearer ${expected}` || queryToken === expected;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        machine: this.store.getConfig().machine.name,
        role: this.store.getConfig().machine.role,
        driver: this.driver.kind,
        connectedHardware: this.driver.isConnected,
      });
      return;
    }

    if (!this.isAuthorizedRequest(req)) {
      sendJson(res, 401, { error: "Unauthorized: missing or invalid Bearer token" });
      return;
    }

    try {
      // State & rendered frames
      if (pathname === "/api/state" && req.method === "GET") {
        sendJson(res, 200, this.getClientStatePayload());
        return;
      }

      // Config read & transactional update
      if (pathname === "/api/config" && req.method === "GET") {
        const cfg = this.store.getConfig();
        sendJson(res, 200, { config: cfg, yaml: serializeConfigYaml(cfg), path: this.configPath });
        return;
      }

      if (pathname === "/api/config" && req.method === "PUT") {
        const body = await readJsonBody(req);
        const parsed = VibeDeckConfigSchema.parse(body.config ?? body);
        saveConfigFile(parsed, this.configPath);
        this.store.updateConfig(parsed);
        await this.driver.setBrightness(parsed.hardware.brightness);
        sendJson(res, 200, { ok: true, config: parsed, yaml: serializeConfigYaml(parsed) });
        return;
      }

      // Provider lifecycle hooks (/hooks/claude, /hooks/codex, /hooks/antigravity)
      const hookMatch = pathname.match(/^\/hooks\/(antigravity|claude|codex|custom)$/);
      if (hookMatch && req.method === "POST") {
        const provider = hookMatch[1] as Provider;
        const body = await readJsonBody(req);
        await this.handleHookPost(provider, body, res);
        return;
      }

      // MCP / API: Claim or release flexible agent slots
      if (pathname === "/api/slots/claim" && req.method === "POST") {
        const body = await readJsonBody(req);
        const slot = this.store.claimAgentSlot({
          slotId: typeof body.slotId === "string" ? body.slotId : undefined,
          preferredKey:
            typeof body.slot === "number"
              ? body.slot
              : typeof body.preferredKey === "number"
                ? body.preferredKey
                : "auto",
          ownerAgent: String(body.ownerAgent ?? body.agent ?? "agent"),
          provider: (body.provider as Provider) ?? "custom",
          machineName:
            typeof body.machineName === "string"
              ? body.machineName
              : this.store.getConfig().machine.name,
          title: String(body.title ?? "AGENT"),
          value: typeof body.value === "string" ? body.value : undefined,
          subtitle: typeof body.subtitle === "string" ? body.subtitle : undefined,
          progress: typeof body.progress === "number" ? body.progress : undefined,
          style: body.style as "status" | "ring" | "bar" | "action" | undefined,
          color: typeof body.color === "string" ? body.color : undefined,
          bg: typeof body.bg === "string" ? body.bg : undefined,
          icon: typeof body.icon === "string" ? body.icon : undefined,
          danger: Boolean(body.danger),
          ttlSec: typeof body.ttlSec === "number" ? body.ttlSec : undefined,
          onPress: body.onPress as any,
        });
        sendJson(res, 200, { ok: true, slot });
        return;
      }

      const slotDelMatch = pathname.match(/^\/api\/slots\/([^/]+)$/);
      if (slotDelMatch && req.method === "DELETE") {
        const removed = this.store.releaseAgentSlot(decodeURIComponent(slotDelMatch[1]!));
        sendJson(res, removed ? 200 : 404, { ok: removed });
        return;
      }

      // MCP / API: Agent custom pages
      if (pathname === "/api/pages" && req.method === "POST") {
        const body = await readJsonBody(req);
        const page = this.store.upsertAgentPage({
          pageId: String(body.pageId ?? `page-${Date.now()}`),
          title: String(body.title ?? "Agent Page"),
          ownerAgent: String(body.ownerAgent ?? body.agent ?? "agent"),
          provider: (body.provider as Provider) ?? "custom",
          machineName:
            typeof body.machineName === "string"
              ? body.machineName
              : this.store.getConfig().machine.name,
          keys: Array.isArray(body.keys) ? (body.keys as any) : [],
          ttlSec: typeof body.ttlSec === "number" ? body.ttlSec : undefined,
          switchImmediately: Boolean(body.switchImmediately),
        });
        sendJson(res, 200, { ok: true, page });
        return;
      }

      const pageDelMatch = pathname.match(/^\/api\/pages\/([^/]+)$/);
      if (pageDelMatch && req.method === "DELETE") {
        const removed = this.store.deleteAgentPage(decodeURIComponent(pageDelMatch[1]!));
        sendJson(res, removed ? 200 : 404, { ok: removed });
        return;
      }

      // MCP / API: Blocking multi-choice decision prompt
      if (pathname === "/api/decisions/ask" && req.method === "POST") {
        const body = await readJsonBody(req);
        const options = Array.isArray(body.options) ? (body.options as any[]) : [];
        if (options.length < 1) {
          sendJson(res, 400, { error: "options must contain at least 1 choice" });
          return;
        }
        const timeoutSec =
          typeof body.timeoutSec === "number" ? Math.min(600, Math.max(5, body.timeoutSec)) : 180;
        const decision = this.store.addMcpChoiceDecision({
          provider: (body.provider as Provider) ?? "custom",
          agentName: String(body.agentName ?? body.agent ?? "Agent"),
          machineName:
            typeof body.machineName === "string"
              ? body.machineName
              : this.store.getConfig().machine.name,
          prompt: String(body.prompt ?? "Select an option on your Stream Deck"),
          options,
          timeoutSec,
        });

        void sendMacNotification(`VibeDeck · ${decision.agentName}`, decision.prompt);

        const resolution = await this.waitForDecision(decision.id, timeoutSec * 1000);
        if (!resolution || resolution.kind !== "mcp_choice") {
          sendJson(res, 200, { timedOut: true, decisionId: decision.id });
          return;
        }
        sendJson(res, 200, {
          timedOut: false,
          decisionId: decision.id,
          selectedId: resolution.selectedId,
          pressedBy: resolution.pressedBy,
          elapsedMs: resolution.elapsedMs,
        });
        return;
      }

      // MCP / API: Wait for a custom button event
      if (pathname === "/api/events/wait" && req.method === "POST") {
        const body = await readJsonBody(req);
        const timeoutSec =
          typeof body.timeoutSec === "number" ? Math.min(600, Math.max(1, body.timeoutSec)) : 120;
        const eventName = typeof body.eventName === "string" ? body.eventName : undefined;
        const event = await this.waitForButtonEvent(eventName, timeoutSec * 1000);
        sendJson(res, 200, event ? { timedOut: false, event } : { timedOut: true });
        return;
      }

      // Virtual key triggers via HTTP
      const keyMatch = pathname.match(/^\/api\/keys\/(\d+)\/(down|up|tap)$/);
      if (keyMatch && req.method === "POST") {
        const keyIndex = Number.parseInt(keyMatch[1]!, 10);
        const action = keyMatch[2]!;
        if (keyIndex < 0 || keyIndex > 14) {
          sendJson(res, 400, { error: "keyIndex must be 0..14" });
          return;
        }
        if (action === "down") this.holdController.handleKeyDown(keyIndex);
        else if (action === "up") this.holdController.handleKeyUp(keyIndex);
        else {
          this.holdController.handleKeyDown(keyIndex);
          this.holdController.handleKeyUp(keyIndex);
        }
        sendJson(res, 200, { ok: true, keyIndex, action });
        return;
      }

      // Synthetic event simulator for quick local testing
      const simMatch = pathname.match(/^\/api\/simulate\/([^/]+)$/);
      if (simMatch && req.method === "POST") {
        const result = this.runSimulation(simMatch[1]!);
        sendJson(res, 200, { ok: true, scenario: simMatch[1], result });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: msg });
    }
  }

  private async handleHookPost(
    provider: Provider,
    rawBody: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    const cfg = this.store.getConfig();

    // If running in Spoke mode, forward transparently to the configured Hub MacBook
    if (cfg.machine.role === "spoke" && cfg.machine.hub_url) {
      const token = process.env[cfg.machine.auth_token_env];
      const hubEndpoint = `${cfg.machine.hub_url.replace(/\/$/, "")}/hooks/${provider}`;
      const forwarded = await fetch(hubEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ ...rawBody, machine_name: cfg.machine.name }),
        signal: AbortSignal.timeout(SPOKE_TIMEOUT_SECONDS * 1000),
      });
      const text = await forwarded.text();
      res.writeHead(forwarded.status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(text);
      return;
    }

    const ev = normalizeHookPayload(provider, rawBody, cfg.machine.name);
    const nowIso = new Date().toISOString();

    if (ev.eventName === "SessionEnd") {
      this.store.removeSession(ev.sessionId);
      this.store.log("hook", `${provider} [${ev.repo}] SessionEnd`);
      sendJson(res, 200, {});
      return;
    }

    const existing = this.store.getSession(ev.sessionId);
    const subagents = existing?.activeSubagents ?? 0;

    if (ev.eventName === "PermissionRequest") {
      const timeoutSec =
        provider === "claude"
          ? cfg.providers.claude.hook_permission_timeout_sec
          : provider === "codex"
            ? cfg.providers.codex.hook_permission_timeout_sec
            : 120;

      const decision = this.store.addPermissionDecision({
        provider,
        sessionId: ev.sessionId,
        machineName: ev.machineName,
        repo: ev.repo,
        toolName: ev.toolName ?? "Tool",
        commandPreview: ev.commandPreview ?? "",
        description: ev.description,
        timeoutSec,
      });

      void sendMacNotification(
        `VibeDeck · ${decision.risk === "risky" ? "RISKY " : ""}${provider.toUpperCase()} Approval`,
        `${ev.repo}: ${decision.toolName}(${decision.commandPreview.slice(0, 80)})`
      );

      // Hold the HTTP hook open until the user presses Approve/Always/Deny or timeout
      const resolution = await this.waitForDecision(decision.id, timeoutSec * 1000);
      if (!resolution || resolution.kind !== "permission") {
        // Return empty JSON so the agent falls back cleanly to its normal interactive prompt
        sendJson(res, 200, {});
        return;
      }
      sendJson(res, 200, formatPermissionHookResponse(provider, resolution));
      return;
    }

    // Regular lifecycle state transitions
    let nextStatus = existing?.status ?? "working";
    let nextSubagents = subagents;

    switch (ev.eventName) {
      case "SessionStart":
      case "Stop":
        nextStatus = "idle";
        break;
      case "UserPromptSubmit":
      case "PreToolUse":
      case "PostToolUse":
        nextStatus = "working";
        break;
      case "SubagentStart":
        nextStatus = "working";
        nextSubagents = subagents + 1;
        break;
      case "SubagentStop":
        nextSubagents = Math.max(0, subagents - 1);
        break;
      case "Notification":
        nextStatus = "awaiting_choice";
        break;
    }

    this.store.upsertSession({
      sessionId: ev.sessionId,
      provider,
      machineName: ev.machineName,
      repo: ev.repo,
      cwd: ev.cwd,
      status: nextStatus,
      activeTool: ev.toolName ?? existing?.activeTool,
      activeSubagents: nextSubagents,
      model: ev.model ?? existing?.model,
      windowHint: ev.windowHint ?? existing?.windowHint,
      startedAt: existing?.startedAt ?? nowIso,
      lastActivityAt: nowIso,
    });

    this.store.log("hook", `${provider} [${ev.repo}] ${ev.eventName}${ev.toolName ? ` (${ev.toolName})` : ""}`);
    sendJson(res, 200, {});
  }

  private waitForDecision(
    decisionId: string,
    timeoutMs: number
  ): Promise<DecisionResolution | null> {
    return new Promise((resolve) => {
      const createdAt = Date.now();
      const timer = setTimeout(() => {
        this.decisionWaiters.delete(decisionId);
        this.store.removeDecision(decisionId);
        this.store.log("daemon", `Decision ${decisionId.slice(0, 8)} timed out`);
        resolve(null);
      }, timeoutMs);

      this.decisionWaiters.set(decisionId, { resolve, timer, createdAt });
    });
  }

  private resolveDecisionWaiter(decisionId: string, resolution: DecisionResolution): void {
    const waiter = this.decisionWaiters.get(decisionId);
    this.store.removeDecision(decisionId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.decisionWaiters.delete(decisionId);
    waiter.resolve(resolution);
  }

  private waitForButtonEvent(
    eventName: string | undefined,
    timeoutMs: number
  ): Promise<ButtonEventPayload | null> {
    return new Promise((resolve) => {
      const entry = {
        eventName,
        resolve,
        timer: setTimeout(() => {
          this.buttonWaiters = this.buttonWaiters.filter((w) => w !== entry);
          resolve(null);
        }, timeoutMs),
      };
      this.buttonWaiters.push(entry);
    });
  }

  private emitButtonEvent(ev: ButtonEventPayload): void {
    const remaining: typeof this.buttonWaiters = [];
    for (const w of this.buttonWaiters) {
      if (!w.eventName || w.eventName === ev.eventName) {
        clearTimeout(w.timer);
        w.resolve(ev);
      } else {
        remaining.push(w);
      }
    }
    this.buttonWaiters = remaining;
  }

  private async executeSlotBehavior(slot: LogicalKeySlot): Promise<void> {
    const b = slot.onPress;
    switch (b.type) {
      case "none":
        return;
      case "refresh_quota":
        this.store.log("hardware", `Manual quota refresh: ${b.provider}`);
        await this.refreshQuota(b.provider);
        return;
      case "cycle_page":
        this.store.cyclePage();
        return;
      case "go_home":
        this.store.goHome();
        return;
      case "open_decision":
        this.store.openDecision(b.decisionId);
        return;
      case "resolve_permission": {
        const dec = this.store.getDecision(b.decisionId);
        this.store.log(
          dec?.kind === "permission" && dec.risk === "risky" ? "safety" : "hardware",
          `Permission ${b.behavior.toUpperCase()} for decision ${b.decisionId.slice(0, 8)}`
        );
        this.resolveDecisionWaiter(b.decisionId, {
          kind: "permission",
          behavior: b.behavior,
        });
        return;
      }
      case "resolve_mcp_choice": {
        const waiter = this.decisionWaiters.get(b.decisionId);
        const elapsedMs = waiter ? Date.now() - waiter.createdAt : 0;
        this.store.log("mcp", `Selected MCP option "${b.optionId}" via hardware key`);
        this.resolveDecisionWaiter(b.decisionId, {
          kind: "mcp_choice",
          selectedId: b.optionId,
          pressedBy: this.store.getConfig().machine.name,
          elapsedMs,
        });
        return;
      }
      case "focus_session": {
        const session = b.sessionId
          ? this.store.getSession(b.sessionId)
          : this.store.getOrderedSessions()[0];
        const appName = b.appName ?? session?.windowHint ?? "Terminal";
        this.store.log("hardware", `Focus window -> ${appName}`);
        await focusMacApplication(appName);
        return;
      }
      case "interrupt_active":
        this.store.log("safety", "Hold-confirmed STOP interrupt triggered");
        this.emitButtonEvent({
          eventName: "vibedeck.interrupt",
          source: "agent_slot",
          keyIndex: slot.keyIndex,
          machineName: this.store.getConfig().machine.name,
          timestamp: new Date().toISOString(),
        });
        return;
      case "agent_slot_press": {
        const spec = this.store.getAgentSlotById(b.slotId);
        if (!spec) return;
        this.store.log("mcp", `Pressed agent slot "${spec.title}" (owner=${spec.ownerAgent})`);
        if (spec.onPress?.action === "open_url") {
          await openUrlOnMac(spec.onPress.url);
        } else if (spec.onPress?.action === "focus_window") {
          await focusMacApplication(spec.onPress.appName ?? "Antigravity");
        } else {
          this.emitButtonEvent({
            eventName: spec.onPress?.action === "emit_event" ? spec.onPress.eventName : spec.slotId,
            source: "agent_slot",
            slotId: spec.slotId,
            keyIndex: slot.keyIndex,
            machineName: this.store.getConfig().machine.name,
            payload: spec.onPress?.action === "emit_event" ? spec.onPress.payload : undefined,
            timestamp: new Date().toISOString(),
          });
        }
        return;
      }
      case "agent_page_press":
        this.store.log("mcp", `Pressed agent page "${b.pageId}" key ${b.keyIndex}`);
        if (b.openUrl) {
          await openUrlOnMac(b.openUrl);
        }
        if (b.eventName) {
          this.emitButtonEvent({
            eventName: b.eventName,
            source: "agent_page",
            pageId: b.pageId,
            keyIndex: b.keyIndex,
            machineName: this.store.getConfig().machine.name,
            timestamp: new Date().toISOString(),
          });
        }
        return;
      case "close_agent_page":
        this.store.deleteAgentPage(b.pageId);
        return;
    }
  }

  private runSimulation(scenario: string): string {
    const machine = this.store.getConfig().machine.name;
    if (scenario === "quotas") {
      const now = new Date().toISOString();
      this.store.updateQuota({
        provider: "antigravity",
        status: "ok",
        plan: "PRO",
        primary: { label: "GEMINI", usedPercent: 28, remainingPercent: 72, resetsIn: "2h 14m" },
        updatedAt: now,
      });
      this.store.updateQuota({
        provider: "claude",
        status: "ok",
        primary: { label: "5H", usedPercent: 44, remainingPercent: 56, resetsIn: "1h 40m" },
        secondary: { label: "7D", usedPercent: 28, remainingPercent: 72, resetsIn: "4d 2h" },
        updatedAt: now,
      });
      this.store.updateQuota({
        provider: "codex",
        status: "ok",
        plan: "PLUS",
        primary: { label: "7D", usedPercent: 19, remainingPercent: 81, resetsIn: "4d 06h" },
        updatedAt: now,
      });
      return "Populated realistic sample quotas";
    }
    if (scenario === "perm-safe") {
      this.store.addPermissionDecision({
        provider: "claude",
        sessionId: "sim-claude-1",
        machineName: machine,
        repo: "api-server",
        toolName: "Bash",
        commandPreview: "npm test -- --watch=0",
      });
      return "Triggered safe Claude permission overlay";
    }
    if (scenario === "perm-risky") {
      this.store.addPermissionDecision({
        provider: "codex",
        sessionId: "sim-codex-1",
        machineName: "home-mbp",
        repo: "infra",
        toolName: "Bash",
        commandPreview: "git push --force origin main",
      });
      return "Triggered risky Codex permission overlay (Hold required)";
    }
    if (scenario === "mcp-choice") {
      this.store.addMcpChoiceDecision({
        provider: "antigravity",
        agentName: "Antigrav",
        machineName: machine,
        prompt: "Cache backend for session store?",
        options: [
          { id: "sqlite", label: "SQLite", subtitle: "LOCAL", color: "#38bdf8" },
          { id: "redis", label: "Redis", subtitle: "SHARED", color: "#f87171" },
          { id: "mem", label: "Memory", subtitle: "DEV", color: "#4ade80" },
        ],
      });
      return "Triggered Antigravity MCP choice overlay";
    }
    if (scenario === "agent-page") {
      this.store.upsertAgentPage({
        pageId: "release-v2",
        title: "Rel v2.4",
        ownerAgent: "Claude",
        provider: "claude",
        switchImmediately: true,
        keys: [
          { index: 1, title: "UNIT", value: "184/184", subtitle: "PASS", color: "#4ade80" },
          { index: 2, title: "TSC", value: "0 ERR", subtitle: "STRICT", color: "#4ade80" },
          { index: 5, title: "CANARY", value: "10%", style: "action", icon: "▶", eventName: "canary_10", color: "#4ade80", bg: "#14532d" },
          { index: 7, title: "ROLLBACK", value: "HOLD", style: "action", icon: "↩", danger: true, eventName: "rollback" },
        ],
      });
      return "Created and switched to Release v2.4 agent page";
    }
    throw new Error(`Unknown simulation scenario: ${scenario}`);
  }

  private async syncDisplay(): Promise<void> {
    const slots = this.store.buildLogicalKeys();
    const needsRaster = this.driver.kind === "hid";
    const frames = this.renderer.renderAll(slots, { rasterize: needsRaster });
    this.latestFrames = frames;

    await Promise.all(frames.map((frame) => this.driver.setKeyImage(frame.keyIndex, frame)));
    this.broadcastMirrorState();
  }

  private getClientStatePayload() {
    const snapshot = this.store.getSnapshot();
    return {
      ...snapshot,
      renderedKeys: this.latestFrames.map((f) => ({
        keyIndex: f.keyIndex,
        hash: f.hash,
        svg: f.svg,
        description: f.description,
        requireHold: f.requireHold,
        holdDurationMs: f.holdDurationMs,
        pulse: f.pulse,
      })),
    };
  }

  private attachMirrorSocket(ws: WebSocket): void {
    this.mirrorClients.add(ws);
    ws.send(JSON.stringify({ type: "state", payload: this.getClientStatePayload() }));

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; keyIndex?: number };
        if (typeof msg.keyIndex !== "number" || msg.keyIndex < 0 || msg.keyIndex > 14) return;
        if (msg.type === "keyDown") this.holdController.handleKeyDown(msg.keyIndex);
        else if (msg.type === "keyUp") this.holdController.handleKeyUp(msg.keyIndex);
      } catch {
        // ignore
      }
    });

    ws.on("close", () => {
      this.mirrorClients.delete(ws);
    });
  }

  private broadcastMirrorState(): void {
    if (this.mirrorClients.size === 0) return;
    const message = JSON.stringify({ type: "state", payload: this.getClientStatePayload() });
    for (const ws of this.mirrorClients) {
      if (ws.readyState === 1) ws.send(message);
    }
  }

  private async startWebMirrorServer(webUiDir: string): Promise<void> {
    const mirrorPort = this.store.getConfig().hardware.web_mirror_port;
    const mimeTypes: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".json": "application/json",
    };

    this.mirrorServer = http.createServer((req, res) => {
      const reqPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      const safeRel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const fullPath = path.resolve(webUiDir, safeRel);
      if (!fullPath.startsWith(path.resolve(webUiDir)) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(fullPath);
      let content = fs.readFileSync(fullPath, "utf8");
      if (ext === ".html") {
        content = content.replace("__VIBEDECK_DAEMON_PORT__", String(this.boundPort));
      }
      res.writeHead(200, { "Content-Type": mimeTypes[ext] ?? "application/octet-stream" });
      res.end(content);
    });

    await new Promise<void>((resolve, reject) => {
      this.mirrorServer!.once("error", reject);
      this.mirrorServer!.listen(mirrorPort, "127.0.0.1", () => {
        const addr = this.mirrorServer!.address();
        this.boundMirrorPort = typeof addr === "object" && addr ? addr.port : mirrorPort;
        resolve();
      });
    });
  }
}
