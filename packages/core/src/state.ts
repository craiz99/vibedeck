import { EventEmitter } from "node:events";
import crypto from "node:crypto";
import type { VibeDeckConfig } from "./config.js";
import type {
  AgentPage,
  AgentPageKeySpec,
  AgentSession,
  AgentSlotSpec,
  DeckEventLogEntry,
  DeckSnapshot,
  DriverKind,
  LogicalKeySlot,
  McpChoiceDecision,
  McpChoiceOption,
  PendingDecision,
  PermissionDecision,
  Provider,
  QuotaSnapshot,
} from "./types.js";
import { classifyCommandRisk } from "./safety.js";

function truncate(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, Math.max(1, max - 1)) + "…";
}

function quotaColor(remainingPercent: number): string {
  if (remainingPercent <= 15) return "#ef4444";
  if (remainingPercent <= 35) return "#f59e0b";
  return "#22c55e";
}

function providerAccent(provider: Provider): string {
  switch (provider) {
    case "antigravity":
      return "#38bdf8";
    case "claude":
      return "#f59e0b";
    case "codex":
      return "#22c55e";
    default:
      return "#a855f7";
  }
}

function providerTag(provider: Provider): string {
  switch (provider) {
    case "antigravity":
      return "AGY";
    case "claude":
      return "CLAUDE";
    case "codex":
      return "CODEX";
    default:
      return "AGENT";
  }
}

function defaultQuota(provider: Exclude<Provider, "custom">): QuotaSnapshot {
  return {
    provider,
    status: "unconfigured",
    primary: { label: "5H", usedPercent: 0, remainingPercent: 100, resetsIn: "--" },
    updatedAt: new Date().toISOString(),
  };
}

export class DeckStateStore extends EventEmitter {
  private config: VibeDeckConfig;
  private driverKind: DriverKind;
  private connectedHardware = false;
  private hardwareSerial?: string;

  private quotas: Record<Exclude<Provider, "custom">, QuotaSnapshot> = {
    antigravity: defaultQuota("antigravity"),
    claude: defaultQuota("claude"),
    codex: defaultQuota("codex"),
  };

  private sessions = new Map<string, AgentSession>();
  private decisions = new Map<string, PendingDecision>();
  private agentSlots = new Map<number, AgentSlotSpec>(); // keyIndex -> slot
  private agentPages = new Map<string, AgentPage>(); // pageId -> page
  private logs: DeckEventLogEntry[] = [];

  private activeView: DeckSnapshot["activeView"] = { kind: "home" };
  private holdProgressByKey = new Map<number, number>(); // keyIndex -> 0..1

  constructor(config: VibeDeckConfig, driverKind: DriverKind = config.hardware.driver) {
    super();
    this.config = config;
    this.driverKind = driverKind;
  }

  getConfig(): VibeDeckConfig {
    return this.config;
  }

  updateConfig(next: VibeDeckConfig): void {
    this.config = next;
    this.log("daemon", "Reloaded config.yaml");
    this.emitChange();
  }

  setHardwareStatus(connected: boolean, serial?: string, kind?: DriverKind): void {
    this.connectedHardware = connected;
    this.hardwareSerial = serial;
    if (kind) this.driverKind = kind;
    this.emitChange();
  }

  setHoldProgress(keyIndex: number, progress: number | null): void {
    if (progress === null || progress <= 0) {
      if (!this.holdProgressByKey.has(keyIndex)) return;
      this.holdProgressByKey.delete(keyIndex);
    } else {
      this.holdProgressByKey.set(keyIndex, Math.min(1, Math.max(0, progress)));
    }
    this.emitChange();
  }

  log(source: DeckEventLogEntry["source"], message: string): void {
    this.logs.unshift({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      source,
      message,
    });
    if (this.logs.length > 60) {
      this.logs.length = 60;
    }
  }

  updateQuota(snapshot: QuotaSnapshot): void {
    this.quotas[snapshot.provider] = snapshot;
    this.emitChange();
  }

  upsertSession(session: AgentSession): void {
    this.sessions.set(session.sessionId, session);
    this.emitChange();
  }

  removeSession(sessionId: string): void {
    if (this.sessions.delete(sessionId)) {
      this.emitChange();
    }
  }

  getSession(sessionId: string): AgentSession | undefined {
    return this.sessions.get(sessionId);
  }

  addPermissionDecision(input: {
    id?: string;
    provider: Provider;
    sessionId: string;
    machineName: string;
    repo: string;
    toolName: string;
    commandPreview: string;
    description?: string;
    timeoutSec?: number;
  }): PermissionDecision {
    const id = input.id ?? crypto.randomUUID();
    const assessment = classifyCommandRisk(
      input.toolName,
      input.commandPreview,
      this.config.safety
    );
    const now = Date.now();
    const timeoutMs = (input.timeoutSec ?? 120) * 1000;

    const decision: PermissionDecision = {
      id,
      kind: "permission",
      provider: input.provider,
      sessionId: input.sessionId,
      machineName: input.machineName,
      repo: input.repo,
      toolName: input.toolName,
      commandPreview: input.commandPreview,
      description: input.description,
      risk: assessment.risk,
      riskReason: assessment.reason,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + timeoutMs).toISOString(),
    };

    this.decisions.set(id, decision);

    const existing = this.sessions.get(input.sessionId);
    if (existing) {
      existing.status = "awaiting_permission";
      existing.activeTool = input.toolName;
      existing.lastActivityAt = decision.createdAt;
    } else {
      this.sessions.set(input.sessionId, {
        sessionId: input.sessionId,
        provider: input.provider,
        machineName: input.machineName,
        repo: input.repo,
        cwd: input.repo,
        status: "awaiting_permission",
        activeTool: input.toolName,
        activeSubagents: 0,
        startedAt: decision.createdAt,
        lastActivityAt: decision.createdAt,
      });
    }

    if (this.config.safety.auto_decision_overlay) {
      this.activeView = { kind: "decision", decisionId: id };
    }

    this.log(
      assessment.risk === "risky" ? "safety" : "hook",
      `${providerTag(input.provider)} [${input.repo}] ${assessment.risk.toUpperCase()} PermissionRequest: ${input.toolName}(${truncate(input.commandPreview, 48)})`
    );
    this.emitChange();
    return decision;
  }

  addMcpChoiceDecision(input: {
    id?: string;
    provider: Provider;
    agentName: string;
    machineName: string;
    prompt: string;
    options: McpChoiceOption[];
    timeoutSec?: number;
  }): McpChoiceDecision {
    const id = input.id ?? crypto.randomUUID();
    const now = Date.now();
    const timeoutMs = (input.timeoutSec ?? 180) * 1000;
    const decision: McpChoiceDecision = {
      id,
      kind: "mcp_choice",
      provider: input.provider,
      agentName: input.agentName,
      machineName: input.machineName,
      prompt: input.prompt,
      options: input.options.slice(0, 4),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + timeoutMs).toISOString(),
    };

    this.decisions.set(id, decision);
    if (this.config.safety.auto_decision_overlay) {
      this.activeView = { kind: "decision", decisionId: id };
    }
    this.log("mcp", `${input.agentName} asked decision: "${truncate(input.prompt, 50)}"`);
    this.emitChange();
    return decision;
  }

  getDecision(decisionId: string): PendingDecision | undefined {
    return this.decisions.get(decisionId);
  }

  removeDecision(decisionId: string): PendingDecision | undefined {
    const dec = this.deleteDecision(decisionId);
    if (dec) this.emitChange();
    return dec;
  }

  // Expiration batches changes so listeners only see the final queue.
  private deleteDecision(decisionId: string): PendingDecision | undefined {
    const dec = this.decisions.get(decisionId);
    if (!dec) return undefined;
    this.decisions.delete(decisionId);

    if (dec.kind === "permission") {
      const sess = this.sessions.get(dec.sessionId);
      const stillWaiting = Array.from(this.decisions.values()).some(
        (pending) => pending.kind === "permission" && pending.sessionId === dec.sessionId
      );
      if (sess?.status === "awaiting_permission" && !stillWaiting) {
        sess.status = "working";
      }
    }

    if (this.activeView.kind === "decision" && this.activeView.decisionId === decisionId) {
      const nextPending = this.getOrderedDecisions()[0];
      this.activeView = nextPending
        ? { kind: "decision", decisionId: nextPending.id }
        : { kind: "home" };
    }
    return dec;
  }

  claimAgentSlot(input: {
    slotId?: string;
    preferredKey?: number | "auto";
    ownerAgent: string;
    provider?: Provider;
    machineName?: string;
    title: string;
    value?: string;
    subtitle?: string;
    progress?: number;
    style?: AgentSlotSpec["style"];
    color?: string;
    bg?: string;
    icon?: string;
    danger?: boolean;
    ttlSec?: number;
    onPress?: AgentSlotSpec["onPress"];
  }): AgentSlotSpec {
    this.pruneExpired();

    const claimableKeys = this.config.home_layout
      .filter((s) => s.role === "agent_slot")
      .map((s) => s.key);

    if (claimableKeys.length === 0) {
      throw new Error("No agent_slot keys are configured in home_layout");
    }

    // Reuse existing slot if slotId matches
    let chosenKey: number | undefined;
    if (input.slotId) {
      for (const [k, existing] of this.agentSlots.entries()) {
        if (existing.slotId === input.slotId) {
          chosenKey = k;
          break;
        }
      }
    }

    if (chosenKey === undefined && typeof input.preferredKey === "number") {
      if (!claimableKeys.includes(input.preferredKey)) {
        throw new Error(
          `Key ${input.preferredKey} is not an agent_slot key. Available: ${claimableKeys.join(", ")}`
        );
      }
      chosenKey = input.preferredKey;
    }

    if (chosenKey === undefined) {
      chosenKey = claimableKeys.find((k) => !this.agentSlots.has(k));
    }
    if (chosenKey === undefined) {
      // Evict oldest claimed slot
      let oldestKey = claimableKeys[0]!;
      let oldestTime = Infinity;
      for (const k of claimableKeys) {
        const slot = this.agentSlots.get(k);
        const ts = slot ? Date.parse(slot.createdAt) : 0;
        if (ts < oldestTime) {
          oldestTime = ts;
          oldestKey = k;
        }
      }
      chosenKey = oldestKey;
    }

    const now = Date.now();
    const ttlMs = (input.ttlSec ?? this.config.agent_canvas.default_slot_ttl_sec) * 1000;
    const spec: AgentSlotSpec = {
      slotId: input.slotId ?? crypto.randomUUID(),
      keyIndex: chosenKey,
      ownerAgent: input.ownerAgent,
      provider: input.provider ?? "custom",
      machineName: input.machineName ?? this.config.machine.name,
      title: input.title,
      value: input.value,
      subtitle: input.subtitle,
      progress: input.progress,
      style: input.style ?? (typeof input.progress === "number" ? "ring" : "status"),
      color: input.color ?? providerAccent(input.provider ?? "custom"),
      bg: input.bg ?? "#0d1b24",
      icon: input.icon,
      danger: input.danger,
      onPress: input.onPress,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };

    this.agentSlots.set(chosenKey, spec);
    this.log("mcp", `${input.ownerAgent} claimed key ${chosenKey} -> "${input.title}"`);
    this.emitChange();
    return spec;
  }

  releaseAgentSlot(slotId: string): boolean {
    for (const [keyIndex, slot] of this.agentSlots.entries()) {
      if (slot.slotId === slotId) {
        this.agentSlots.delete(keyIndex);
        this.log("mcp", `Released agent slot ${slotId} (key ${keyIndex})`);
        this.emitChange();
        return true;
      }
    }
    return false;
  }

  getAgentSlotById(slotId: string): AgentSlotSpec | undefined {
    for (const slot of this.agentSlots.values()) {
      if (slot.slotId === slotId) return slot;
    }
    return undefined;
  }

  upsertAgentPage(input: {
    pageId: string;
    title: string;
    ownerAgent: string;
    provider?: Provider;
    machineName?: string;
    keys: AgentPageKeySpec[];
    ttlSec?: number;
    switchImmediately?: boolean;
  }): AgentPage {
    if (!this.config.agent_canvas.allow_mcp_pages) {
      throw new Error("Agent MCP pages are disabled in config.yaml");
    }
    this.pruneExpired();

    if (
      !this.agentPages.has(input.pageId) &&
      this.agentPages.size >= this.config.agent_canvas.max_agent_pages
    ) {
      const oldest = Array.from(this.agentPages.values()).sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
      )[0];
      if (oldest) this.agentPages.delete(oldest.pageId);
    }

    const now = Date.now();
    const ttlMs = (input.ttlSec ?? 900) * 1000;
    const page: AgentPage = {
      pageId: input.pageId,
      title: input.title,
      ownerAgent: input.ownerAgent,
      provider: input.provider ?? "custom",
      machineName: input.machineName ?? this.config.machine.name,
      keys: input.keys.filter((k) => k.index >= 1 && k.index <= 14),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };

    this.agentPages.set(page.pageId, page);
    if (input.switchImmediately) {
      this.activeView = { kind: "agent_page", pageId: page.pageId, title: page.title };
    }
    this.log("mcp", `${input.ownerAgent} created page "${page.title}" (${page.keys.length} keys)`);
    this.emitChange();
    return page;
  }

  deleteAgentPage(pageId: string): boolean {
    const removed = this.agentPages.delete(pageId);
    if (removed) {
      if (this.activeView.kind === "agent_page" && this.activeView.pageId === pageId) {
        this.activeView = { kind: "home" };
      }
      this.log("mcp", `Closed agent page "${pageId}"`);
      this.emitChange();
    }
    return removed;
  }

  openDecision(decisionId: string): void {
    if (this.decisions.has(decisionId)) {
      this.activeView = { kind: "decision", decisionId };
      this.emitChange();
    }
  }

  goHome(): void {
    this.activeView = { kind: "home" };
    this.emitChange();
  }

  cyclePage(): void {
    this.pruneExpired();
    const pages = Array.from(this.agentPages.values());
    if (pages.length === 0) {
      this.activeView = { kind: "home" };
      this.emitChange();
      return;
    }
    if (this.activeView.kind !== "agent_page") {
      const first = pages[0]!;
      this.activeView = { kind: "agent_page", pageId: first.pageId, title: first.title };
    } else {
      const currentPageId = this.activeView.pageId;
      const idx = pages.findIndex((p) => p.pageId === currentPageId);
      if (idx === -1 || idx === pages.length - 1) {
        this.activeView = { kind: "home" };
      } else {
        const next = pages[idx + 1]!;
        this.activeView = { kind: "agent_page", pageId: next.pageId, title: next.title };
      }
    }
    this.emitChange();
  }

  pruneExpired(nowMs = Date.now()): boolean {
    let changed = false;
    for (const [k, slot] of this.agentSlots.entries()) {
      if (Date.parse(slot.expiresAt) <= nowMs) {
        this.agentSlots.delete(k);
        changed = true;
      }
    }
    for (const [pageId, page] of this.agentPages.entries()) {
      if (Date.parse(page.expiresAt) <= nowMs) {
        this.agentPages.delete(pageId);
        if (this.activeView.kind === "agent_page" && this.activeView.pageId === pageId) {
          this.activeView = { kind: "home" };
        }
        changed = true;
      }
    }
    for (const [id, dec] of this.decisions.entries()) {
      if (Date.parse(dec.expiresAt) <= nowMs) {
        this.deleteDecision(id);
        changed = true;
      }
    }
    if (changed) this.emitChange();
    return changed;
  }

  getOrderedDecisions(): PendingDecision[] {
    return Array.from(this.decisions.values()).sort((a, b) => {
      // Risky permissions sort first, then oldest first
      const aRisk = a.kind === "permission" && a.risk === "risky" ? 0 : 1;
      const bRisk = b.kind === "permission" && b.risk === "risky" ? 0 : 1;
      if (aRisk !== bRisk) return aRisk - bRisk;
      return Date.parse(a.createdAt) - Date.parse(b.createdAt);
    });
  }

  getOrderedSessions(): AgentSession[] {
    const priority: Record<AgentSession["status"], number> = {
      awaiting_permission: 0,
      awaiting_choice: 1,
      error: 2,
      working: 3,
      idle: 4,
    };
    return Array.from(this.sessions.values()).sort((a, b) => {
      const pDiff = priority[a.status] - priority[b.status];
      if (pDiff !== 0) return pDiff;
      return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
    });
  }

  buildLogicalKeys(): LogicalKeySlot[] {
    if (this.activeView.kind === "decision") {
      const decision = this.decisions.get(this.activeView.decisionId);
      if (decision) {
        return decision.kind === "permission"
          ? this.buildPermissionOverlay(decision)
          : this.buildMcpChoiceOverlay(decision);
      }
      this.activeView = { kind: "home" };
    }

    if (this.activeView.kind === "agent_page") {
      const page = this.agentPages.get(this.activeView.pageId);
      if (page) {
        return this.buildAgentPageKeys(page);
      }
      this.activeView = { kind: "home" };
    }

    return this.buildHomeKeys();
  }

  getSnapshot(): DeckSnapshot {
    return {
      activeView: this.activeView,
      machineName: this.config.machine.name,
      role: this.config.machine.role,
      driver: this.driverKind,
      connectedHardware: this.connectedHardware,
      hardwareSerial: this.hardwareSerial,
      quotas: { ...this.quotas },
      sessions: this.getOrderedSessions(),
      pendingDecisions: this.getOrderedDecisions(),
      agentSlots: Array.from(this.agentSlots.values()),
      agentPages: Array.from(this.agentPages.values()),
      keys: this.buildLogicalKeys(),
      logs: [...this.logs],
    };
  }

  private emitChange(): void {
    this.emit("change", this.getSnapshot());
  }

  private buildHomeKeys(): LogicalKeySlot[] {
    const orderedSessions = this.getOrderedSessions();
    const orderedDecisions = this.getOrderedDecisions();
    let sessionCursor = 0;

    return this.config.home_layout.map((slotCfg) => {
      const idx = slotCfg.key;
      const holdProgress = this.holdProgressByKey.get(idx);

      if (slotCfg.role === "quota") {
        const provider = (
          slotCfg.target === "antigravity" ||
          slotCfg.target === "claude" ||
          slotCfg.target === "codex"
            ? slotCfg.target
            : "antigravity"
        ) as Exclude<Provider, "custom">;
        const q = this.quotas[provider];
        const title = slotCfg.label ?? providerTag(provider);

        if (provider === "claude" && q.secondary) {
          return {
            keyIndex: idx,
            visual: {
              kind: "quota_dual_bars",
              title,
              labelA: q.primary.label,
              percentA: Math.round(q.primary.usedPercent),
              colorA: quotaColor(q.primary.remainingPercent),
              labelB: q.secondary.label,
              percentB: Math.round(q.secondary.usedPercent),
              colorB: quotaColor(q.secondary.remainingPercent),
            },
            description: `Claude quota: ${q.primary.label} ${Math.round(q.primary.usedPercent)}% used, ${q.secondary.label} ${Math.round(q.secondary.usedPercent)}% used`,
            onPress: { type: "refresh_quota", provider },
          };
        }

        const pct = Math.round(q.primary.remainingPercent);
        return {
          keyIndex: idx,
          visual: {
            kind: "quota_ring",
            title,
            percent: q.status === "ok" ? pct : 0,
            subtitle: q.status === "ok" ? (q.primary.resetsIn ?? "LEFT") : "NO AUTH",
            color: q.status === "ok" ? quotaColor(pct) : "#64748b",
            badge: q.plan ? truncate(q.plan.toUpperCase(), 5) : undefined,
          },
          description: `${title} quota (${q.status}): ${pct}% left`,
          onPress: { type: "refresh_quota", provider },
        };
      }

      if (slotCfg.role === "jobs") {
        const runningCount = orderedSessions.filter((s) => s.status === "working").length;
        const waitingCount = orderedDecisions.length;
        const machines = new Set(orderedSessions.map((s) => s.machineName));
        const macText =
          machines.size > 1 ? `${machines.size} MACS` : truncate(this.config.machine.name, 9);
        return {
          keyIndex: idx,
          visual: {
            kind: "status",
            tag: slotCfg.label ?? "JOBS",
            title: `${runningCount} RUN`,
            value: waitingCount > 0 ? `${waitingCount} WAIT` : "CLEAR",
            subtitle: macText,
            bg: "#101827",
            accent: waitingCount > 0 ? "#f59e0b" : "#22c55e",
            pill: waitingCount > 0 ? "ACT" : "LIVE",
            pulse: waitingCount > 0 ? "amber" : undefined,
          },
          description: `${runningCount} running jobs, ${waitingCount} pending decisions`,
          onPress:
            waitingCount > 0
              ? { type: "open_decision", decisionId: orderedDecisions[0]!.id }
              : { type: "focus_session" },
        };
      }

      if (slotCfg.role === "session") {
        // Prioritize pending MCP choices if there are fewer sessions than slots
        const matchingSession =
          slotCfg.target === "any"
            ? orderedSessions[sessionCursor++]
            : orderedSessions.find((s) => s.provider === slotCfg.target);

        if (matchingSession) {
          const pendingForSession = orderedDecisions.find(
            (d) => d.kind === "permission" && d.sessionId === matchingSession.sessionId
          );
          if (pendingForSession && pendingForSession.kind === "permission") {
            const isRisky = pendingForSession.risk === "risky";
            return {
              keyIndex: idx,
              visual: {
                kind: "status",
                tag: providerTag(matchingSession.provider),
                title: truncate(matchingSession.repo, 9),
                value: isRisky ? "RISKY!" : "APPROVE?",
                subtitle: truncate(pendingForSession.commandPreview, 10),
                bg: isRisky ? "#2b0d11" : "#261b0b",
                accent: isRisky ? "#ef4444" : "#f59e0b",
                pill: isRisky ? "RISK" : "OK?",
                pulse: isRisky ? "red" : "amber",
              },
              description: `Pending ${pendingForSession.risk} approval for ${matchingSession.repo}`,
              onPress: { type: "open_decision", decisionId: pendingForSession.id },
            };
          }

          return {
            keyIndex: idx,
            visual: {
              kind: "status",
              tag: providerTag(matchingSession.provider),
              title: truncate(matchingSession.repo, 9),
              value:
                matchingSession.status === "working"
                  ? "RUNNING"
                  : matchingSession.status === "error"
                    ? "ERROR"
                    : "IDLE",
              subtitle:
                matchingSession.activeSubagents > 0
                  ? `${matchingSession.activeSubagents} SUBAGT`
                  : truncate(matchingSession.machineName, 10),
              bg: matchingSession.status === "error" ? "#2a0e12" : "#0d1b2a",
              accent:
                matchingSession.status === "error"
                  ? "#ef4444"
                  : providerAccent(matchingSession.provider),
              pill: matchingSession.status === "working" ? "WORK" : "IDLE",
            },
            description: `${matchingSession.provider} session in ${matchingSession.repo} (${matchingSession.status})`,
            onPress: {
              type: "focus_session",
              sessionId: matchingSession.sessionId,
              appName: matchingSession.windowHint,
            },
          };
        }

        // Check if an unshown MCP choice can occupy this slot
        const mcpChoice = orderedDecisions.find((d) => d.kind === "mcp_choice");
        if (mcpChoice && mcpChoice.kind === "mcp_choice" && idx === 7) {
          return {
            keyIndex: idx,
            visual: {
              kind: "status",
              tag: providerTag(mcpChoice.provider),
              title: truncate(mcpChoice.agentName, 9),
              value: `${mcpChoice.options.length} OPTS`,
              subtitle: "MCP ASK",
              bg: "#1e102e",
              accent: "#a855f7",
              pill: "ASK",
              pulse: "purple",
            },
            description: `MCP decision waiting: ${mcpChoice.prompt}`,
            onPress: { type: "open_decision", decisionId: mcpChoice.id },
          };
        }

        return {
          keyIndex: idx,
          visual: {
            kind: "action",
            icon: "·",
            title: slotCfg.label ?? "IDLE",
            subtitle: "NO SESS",
            bg: "#0b0f17",
            accent: "#475569",
          },
          description: "No active coding session in this slot",
          onPress: { type: "none" },
        };
      }

      if (slotCfg.role === "agent_slot") {
        const claimed = this.agentSlots.get(idx);
        if (claimed) {
          return this.renderClaimedAgentSlot(idx, claimed, holdProgress);
        }
        return {
          keyIndex: idx,
          visual: {
            kind: "action",
            icon: "◌",
            title: slotCfg.label ?? "OPEN",
            subtitle: "MCP SLOT",
            bg: "#0c1017",
            accent: "#475569",
          },
          description: "Open flexible agent slot (claimable via MCP deck_claim_slot)",
          onPress: { type: "none" },
        };
      }

      // System actions
      if (slotCfg.target === "pages") {
        const pageCount = this.agentPages.size;
        return {
          keyIndex: idx,
          visual: {
            kind: "action",
            icon: "◫",
            title: slotCfg.label ?? "PAGES",
            subtitle: pageCount > 0 ? `1/${pageCount + 1}` : "HOME",
            bg: "#172033",
            accent: "#60a5fa",
          },
          description: `Cycle pages (${pageCount} agent page${pageCount === 1 ? "" : "s"} active)`,
          onPress: { type: "cycle_page" },
        };
      }

      if (slotCfg.target === "focus") {
        return {
          keyIndex: idx,
          visual: {
            kind: "action",
            icon: "⌘",
            title: slotCfg.label ?? "FOCUS",
            subtitle: "ACTIVE",
            bg: "#132238",
            accent: "#60a5fa",
          },
          description: "Bring active coding agent window to foreground",
          onPress: { type: "focus_session" },
        };
      }

      if (slotCfg.target === "interrupt") {
        const holdSec = (this.config.safety.hold_duration_ms / 1000).toFixed(1);
        return {
          keyIndex: idx,
          visual: {
            kind: "action",
            icon: "■",
            title: slotCfg.label ?? "STOP",
            subtitle: `HOLD ${holdSec}s`,
            bg: "#3b1218",
            accent: "#fb7185",
            holdProgress,
          },
          description: `Hold ${holdSec}s to interrupt active agent job`,
          requireHold: true,
          holdDurationMs: this.config.safety.hold_duration_ms,
          onPress: { type: "interrupt_active" },
        };
      }

      return {
        keyIndex: idx,
        visual: { kind: "blank" },
        description: "Unassigned key",
        onPress: { type: "none" },
      };
    });
  }

  private renderClaimedAgentSlot(
    keyIndex: number,
    slot: AgentSlotSpec,
    holdProgress?: number
  ): LogicalKeySlot {
    const requireHold = Boolean(slot.danger && this.config.safety.require_hold_on_risky);
    const visual: LogicalKeySlot["visual"] =
      slot.style === "ring" && typeof slot.progress === "number"
        ? {
            kind: "quota_ring",
            title: truncate(slot.title, 7),
            percent: Math.round(slot.progress * 100),
            subtitle: truncate(slot.subtitle ?? "MCP", 8),
            color: slot.color ?? "#22c55e",
            badge: "MCP",
            bg: slot.bg,
          }
        : slot.style === "action"
          ? {
              kind: "action",
              icon: slot.icon ?? "▶",
              title: truncate(slot.title, 8),
              subtitle: truncate(slot.value ?? slot.subtitle ?? "PRESS", 9),
              bg: slot.bg ?? "#172033",
              accent: slot.color ?? "#38bdf8",
              holdProgress,
            }
          : {
              kind: "status",
              tag: `MCP·${truncate(slot.ownerAgent.toUpperCase(), 5)}`,
              title: truncate(slot.title, 9),
              value: truncate(slot.value ?? "", 9),
              subtitle: truncate(slot.subtitle ?? slot.machineName, 10),
              bg: slot.bg ?? "#0b221a",
              accent: slot.color ?? "#2dd4bf",
              pill: slot.danger ? "HOLD" : "LIVE",
            };

    return {
      keyIndex,
      visual,
      description: `Agent slot owned by ${slot.ownerAgent}: ${slot.title} ${slot.value ?? ""}`.trim(),
      requireHold,
      holdDurationMs: requireHold ? this.config.safety.hold_duration_ms : undefined,
      onPress: { type: "agent_slot_press", slotId: slot.slotId },
    };
  }

  private buildPermissionOverlay(dec: PermissionDecision): LogicalKeySlot[] {
    const isRisky = dec.risk === "risky" && this.config.safety.require_hold_on_risky;
    const holdSec = (this.config.safety.hold_duration_ms / 1000).toFixed(1);
    const blanks = (idx: number): LogicalKeySlot => ({
      keyIndex: idx,
      visual: { kind: "blank", bg: isRisky ? "#0c0809" : "#0a0c10" },
      description: "Spacer key",
      onPress: { type: "none" },
    });

    const keys: LogicalKeySlot[] = Array.from({ length: 15 }, (_, i) => blanks(i));

    keys[0] = {
      keyIndex: 0,
      visual: {
        kind: "status",
        tag: providerTag(dec.provider),
        title: truncate(dec.repo, 9),
        value: truncate(dec.toolName, 9),
        subtitle: truncate(dec.machineName, 10),
        bg: isRisky ? "#2a0e12" : "#1e1b10",
        accent: isRisky ? "#ef4444" : "#f59e0b",
        pill: isRisky ? "RISKY" : "HOOK",
        pulse: isRisky ? "red" : "amber",
      },
      description: `${dec.provider} permission request in ${dec.repo} (${dec.machineName})`,
      onPress: { type: "none" },
    };

    keys[1] = {
      keyIndex: 1,
      visual: {
        kind: "status",
        tag: "COMMAND",
        title: truncate(dec.commandPreview.split(/\s+/)[0] ?? dec.toolName, 9),
        value: truncate(dec.commandPreview.split(/\s+/).slice(1).join(" ") || dec.toolName, 9),
        subtitle: isRisky ? "GUARDRAIL" : "SAFE RULE",
        bg: isRisky ? "#2a0e12" : "#111827",
        accent: isRisky ? "#f87171" : "#38bdf8",
      },
      description: `Command: ${dec.commandPreview}`,
      onPress: { type: "none" },
    };

    keys[2] = {
      keyIndex: 2,
      visual: {
        kind: "status",
        tag: "RISK",
        title: isRisky ? "LOCKED" : "LOW",
        value: isRisky ? `HOLD ${holdSec}s` : "1-TAP OK",
        subtitle: isRisky ? "NO 1-TAP" : "WORKSPACE",
        bg: isRisky ? "#3b0d11" : "#0c1f17",
        accent: isRisky ? "#fca5a5" : "#22c55e",
      },
      description: dec.riskReason ?? "Low-risk tool call",
      onPress: { type: "none" },
    };

    keys[4] = {
      keyIndex: 4,
      visual: {
        kind: "action",
        icon: "←",
        title: "HOME",
        subtitle: "DEFER",
        bg: "#1e293b",
        accent: "#cbd5e1",
      },
      description: "Return to Home while keeping decision queued",
      onPress: { type: "go_home" },
    };

    // Row 3: Decision controls (with physical gap on risky overlay to prevent mis-tap)
    keys[10] = {
      keyIndex: 10,
      visual: {
        kind: "action",
        icon: isRisky ? "⚠" : "✓",
        title: isRisky ? "HOLD OK" : "APPROVE",
        subtitle: isRisky ? `HOLD ${holdSec}s` : "ALLOW ONCE",
        bg: isRisky ? "#991b1b" : "#14532d",
        accent: isRisky ? "#fef08a" : "#4ade80",
        pulse: isRisky ? "red" : "amber",
        holdProgress: this.holdProgressByKey.get(10),
      },
      description: isRisky
        ? `Hold ${holdSec}s to confirm risky command`
        : "Approve pending permission request",
      requireHold: isRisky,
      holdDurationMs: isRisky ? this.config.safety.hold_duration_ms : undefined,
      onPress: { type: "resolve_permission", decisionId: dec.id, behavior: "allow" },
    };

    if (!isRisky) {
      keys[11] = {
        keyIndex: 11,
        visual: {
          kind: "action",
          icon: "★",
          title: "ALWAYS",
          subtitle: "SESSION",
          bg: "#713f12",
          accent: "#facc15",
        },
        description: "Approve and allow this tool for the rest of the session",
        onPress: { type: "resolve_permission", decisionId: dec.id, behavior: "always_allow" },
      };
    }

    keys[12] = {
      keyIndex: 12,
      visual: {
        kind: "action",
        icon: "✕",
        title: "DENY",
        subtitle: "1-TAP SAFE",
        bg: "#7f1d1d",
        accent: "#f87171",
      },
      description: "Deny tool call immediately",
      onPress: { type: "resolve_permission", decisionId: dec.id, behavior: "deny" },
    };

    keys[13] = {
      keyIndex: 13,
      visual: {
        kind: "action",
        icon: "⌘",
        title: "FOCUS",
        subtitle: "INSPECT",
        bg: "#1e3a5f",
        accent: "#60a5fa",
      },
      description: "Focus agent window on macOS to inspect full command",
      onPress: { type: "focus_session", sessionId: dec.sessionId },
    };

    keys[14] = {
      keyIndex: 14,
      visual: {
        kind: "action",
        icon: "←",
        title: "BACK",
        subtitle: "HOME",
        bg: "#1e293b",
        accent: "#cbd5e1",
      },
      description: "Back to Home",
      onPress: { type: "go_home" },
    };

    return keys;
  }

  private buildMcpChoiceOverlay(dec: McpChoiceDecision): LogicalKeySlot[] {
    const keys: LogicalKeySlot[] = Array.from({ length: 15 }, (_, i) => ({
      keyIndex: i,
      visual: { kind: "blank", bg: "#0a0b10" },
      description: "Unused key on MCP decision overlay",
      onPress: { type: "none" },
    }));

    keys[0] = {
      keyIndex: 0,
      visual: {
        kind: "status",
        tag: "MCP ASK",
        title: truncate(dec.agentName, 9),
        value: "CHOICE",
        subtitle: truncate(dec.machineName, 10),
        bg: "#1b1029",
        accent: "#c084fc",
        pill: "MCP",
        pulse: "purple",
      },
      description: `Agent question: ${dec.prompt}`,
      onPress: { type: "none" },
    };

    keys[1] = {
      keyIndex: 1,
      visual: {
        kind: "status",
        tag: "PROMPT",
        title: truncate(dec.prompt, 9),
        value: `${dec.options.length} OPTS`,
        subtitle: "PICK ROW 2",
        bg: "#161326",
        accent: "#a855f7",
      },
      description: dec.prompt,
      onPress: { type: "none" },
    };

    keys[4] = {
      keyIndex: 4,
      visual: {
        kind: "action",
        icon: "←",
        title: "HOME",
        subtitle: "DEFER",
        bg: "#1e293b",
        accent: "#cbd5e1",
      },
      description: "Return Home without answering yet",
      onPress: { type: "go_home" },
    };

    const palette = ["#38bdf8", "#f87171", "#4ade80", "#d8b4fe"];
    const bgs = ["#0c2a3e", "#3b1116", "#0d2e1f", "#261a38"];

    dec.options.slice(0, 4).forEach((opt, i) => {
      const keyIndex = 5 + i;
      const requireHold = Boolean(opt.danger && this.config.safety.require_hold_on_risky);
      keys[keyIndex] = {
        keyIndex,
        visual: {
          kind: "action",
          icon: String(i + 1),
          title: truncate(opt.label.toUpperCase(), 8),
          subtitle: truncate(opt.subtitle ?? "SELECT", 9),
          bg: bgs[i]!,
          accent: opt.color ?? palette[i]!,
          pulse: "purple",
          holdProgress: this.holdProgressByKey.get(keyIndex),
        },
        description: `Choose option ${i + 1}: ${opt.label}`,
        requireHold,
        holdDurationMs: requireHold ? this.config.safety.hold_duration_ms : undefined,
        onPress: { type: "resolve_mcp_choice", decisionId: dec.id, optionId: opt.id },
      };
    });

    keys[9] = {
      keyIndex: 9,
      visual: {
        kind: "action",
        icon: "⌘",
        title: "FOCUS",
        subtitle: "WINDOW",
        bg: "#1e3a5f",
        accent: "#60a5fa",
      },
      description: "Focus agent window to read full context",
      onPress: { type: "focus_session" },
    };

    return keys;
  }

  private buildAgentPageKeys(page: AgentPage): LogicalKeySlot[] {
    const keys: LogicalKeySlot[] = Array.from({ length: 15 }, (_, i) => ({
      keyIndex: i,
      visual: { kind: "blank", bg: "#0c0f15" },
      description: "Available slot on agent page",
      onPress: { type: "none" },
    }));

    // Key 0 is always reserved for Home escape hatch
    keys[0] = {
      keyIndex: 0,
      visual: {
        kind: "action",
        icon: "⌂",
        title: "HOME",
        subtitle: truncate(page.title, 9),
        bg: "#1e293b",
        accent: "#f8fafc",
      },
      description: "Return to Home dashboard",
      onPress: { type: "go_home" },
    };

    for (const spec of page.keys) {
      if (spec.index < 1 || spec.index > 14) continue;
      const requireHold = Boolean(spec.danger && this.config.safety.require_hold_on_risky);
      const holdProgress = this.holdProgressByKey.get(spec.index);

      const visual: LogicalKeySlot["visual"] =
        spec.style === "ring" && typeof spec.progress === "number"
          ? {
              kind: "quota_ring",
              title: truncate(spec.title, 7),
              percent: Math.round(spec.progress * 100),
              subtitle: truncate(spec.subtitle ?? "", 8),
              color: spec.color ?? "#38bdf8",
              bg: spec.bg,
            }
          : spec.style === "action" || spec.eventName || spec.openUrl
            ? {
                kind: "action",
                icon: spec.icon ?? (spec.danger ? "⚠" : "▶"),
                title: truncate(spec.title, 8),
                subtitle: truncate(spec.value ?? spec.subtitle ?? "ACTION", 9),
                bg: spec.bg ?? (spec.danger ? "#7f1d1d" : "#0f2942"),
                accent: spec.color ?? (spec.danger ? "#fca5a5" : "#60a5fa"),
                holdProgress,
              }
            : {
                kind: "status",
                tag: truncate(page.title.toUpperCase(), 7),
                title: truncate(spec.title, 9),
                value: truncate(spec.value ?? "", 9),
                subtitle: truncate(spec.subtitle ?? "", 10),
                bg: spec.bg ?? "#0c2419",
                accent: spec.color ?? "#4ade80",
              };

      keys[spec.index] = {
        keyIndex: spec.index,
        visual,
        description: `${page.title} · ${spec.title} ${spec.value ?? ""}`.trim(),
        requireHold,
        holdDurationMs: requireHold ? this.config.safety.hold_duration_ms : undefined,
        onPress:
          spec.eventName || spec.openUrl
            ? {
                type: "agent_page_press",
                pageId: page.pageId,
                keyIndex: spec.index,
                eventName: spec.eventName,
                openUrl: spec.openUrl,
              }
            : { type: "none" },
      };
    }

    // If key 14 wasn't claimed by the agent page, provide a quick Close Page key
    if (!page.keys.some((k) => k.index === 14)) {
      keys[14] = {
        keyIndex: 14,
        visual: {
          kind: "action",
          icon: "✕",
          title: "CLOSE",
          subtitle: "DROP PAGE",
          bg: "#334155",
          accent: "#f8fafc",
        },
        description: `Close temporary agent page "${page.title}"`,
        onPress: { type: "close_agent_page", pageId: page.pageId },
      };
    }

    return keys;
  }
}
