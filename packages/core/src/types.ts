export type Provider = "antigravity" | "claude" | "codex" | "custom";

export type DriverKind = "hid" | "elgato-plugin" | "virtual" | "mock";

export type MachineRole = "standalone" | "hub" | "spoke";

export type SessionStatus =
  | "idle"
  | "working"
  | "awaiting_permission"
  | "awaiting_choice"
  | "error";

export type RiskLevel = "safe" | "risky";

export interface QuotaWindow {
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetsIn?: string;
  resetsAt?: string;
}

export interface QuotaSnapshot {
  provider: Exclude<Provider, "custom">;
  status: "ok" | "unconfigured" | "error";
  plan?: string;
  primary: QuotaWindow;
  secondary?: QuotaWindow;
  updatedAt: string;
  errorMessage?: string;
}

export interface AgentSession {
  sessionId: string;
  provider: Provider;
  machineName: string;
  repo: string;
  cwd: string;
  status: SessionStatus;
  activeTool?: string;
  activeSubagents: number;
  model?: string;
  windowHint?: string;
  startedAt: string;
  lastActivityAt: string;
}

export interface PermissionDecision {
  id: string;
  kind: "permission";
  provider: Provider;
  sessionId: string;
  machineName: string;
  repo: string;
  toolName: string;
  commandPreview: string;
  description?: string;
  risk: RiskLevel;
  riskReason?: string;
  createdAt: string;
  expiresAt: string;
}

export interface McpChoiceOption {
  id: string;
  label: string;
  subtitle?: string;
  color?: string;
  danger?: boolean;
}

export interface McpChoiceDecision {
  id: string;
  kind: "mcp_choice";
  provider: Provider;
  agentName: string;
  machineName: string;
  prompt: string;
  options: McpChoiceOption[];
  createdAt: string;
  expiresAt: string;
}

export type PendingDecision = PermissionDecision | McpChoiceDecision;

export type DecisionResolution =
  | { kind: "permission"; behavior: "allow" | "always_allow" | "deny"; message?: string }
  | { kind: "mcp_choice"; selectedId: string; pressedBy: string; elapsedMs: number };

export interface AgentSlotSpec {
  slotId: string;
  keyIndex: number;
  ownerAgent: string;
  provider: Provider;
  machineName: string;
  title: string;
  value?: string;
  subtitle?: string;
  progress?: number; // 0..1
  style?: "status" | "ring" | "bar" | "action";
  color?: string;
  bg?: string;
  icon?: string;
  danger?: boolean;
  onPress?:
    | { action: "emit_event"; eventName: string; payload?: Record<string, unknown> }
    | { action: "focus_window"; appName?: string }
    | { action: "open_url"; url: string };
  createdAt: string;
  expiresAt: string;
}

export interface AgentPageKeySpec {
  index: number; // 1..14 (0 is reserved for Home)
  title: string;
  value?: string;
  subtitle?: string;
  progress?: number;
  style?: "status" | "ring" | "bar" | "action";
  color?: string;
  bg?: string;
  icon?: string;
  danger?: boolean;
  eventName?: string;
  openUrl?: string;
}

export interface AgentPage {
  pageId: string;
  title: string;
  ownerAgent: string;
  provider: Provider;
  machineName: string;
  keys: AgentPageKeySpec[];
  createdAt: string;
  expiresAt: string;
}

export interface DeckEventLogEntry {
  id: string;
  timestamp: string;
  source: "daemon" | "quota" | "hook" | "mcp" | "hardware" | "safety" | "spoke";
  message: string;
}

export type LogicalKeyVisual =
  | {
      kind: "quota_ring";
      title: string;
      percent: number;
      subtitle: string;
      color: string;
      badge?: string;
      bg?: string;
    }
  | {
      kind: "quota_dual_bars";
      title: string;
      labelA: string;
      percentA: number;
      colorA: string;
      labelB: string;
      percentB: number;
      colorB: string;
    }
  | {
      kind: "status";
      tag: string;
      title: string;
      value: string;
      subtitle: string;
      bg: string;
      accent: string;
      pill?: string;
      pulse?: "amber" | "red" | "purple";
    }
  | {
      kind: "action";
      icon: string;
      title: string;
      subtitle: string;
      bg: string;
      accent: string;
      pulse?: "amber" | "red" | "purple";
      holdProgress?: number; // 0..1
    }
  | {
      kind: "blank";
      bg?: string;
    };

export type KeyPressBehavior =
  | { type: "none" }
  | { type: "refresh_quota"; provider: Exclude<Provider, "custom"> }
  | { type: "cycle_page" }
  | { type: "go_home" }
  | { type: "open_decision"; decisionId: string }
  | { type: "resolve_permission"; decisionId: string; behavior: "allow" | "always_allow" | "deny" }
  | { type: "resolve_mcp_choice"; decisionId: string; optionId: string }
  | { type: "focus_session"; sessionId?: string; appName?: string }
  | { type: "interrupt_active" }
  | { type: "agent_slot_press"; slotId: string }
  | { type: "agent_page_press"; pageId: string; keyIndex: number; eventName?: string; openUrl?: string }
  | { type: "close_agent_page"; pageId: string };

export interface LogicalKeySlot {
  keyIndex: number;
  visual: LogicalKeyVisual;
  description: string;
  requireHold?: boolean;
  holdDurationMs?: number;
  onPress: KeyPressBehavior;
}

export interface RenderedKeyFrame {
  keyIndex: number;
  hash: string;
  svg: string;
  png?: Buffer;
  rgb?: Buffer;
  description: string;
  requireHold?: boolean;
  holdDurationMs?: number;
  pulse?: "amber" | "red" | "purple";
}

export interface DeckSnapshot {
  activeView:
    | { kind: "home" }
    | { kind: "decision"; decisionId: string }
    | { kind: "agent_page"; pageId: string; title: string };
  machineName: string;
  role: MachineRole;
  driver: DriverKind;
  connectedHardware: boolean;
  hardwareSerial?: string;
  quotas: Record<Exclude<Provider, "custom">, QuotaSnapshot>;
  sessions: AgentSession[];
  pendingDecisions: PendingDecision[];
  agentSlots: AgentSlotSpec[];
  agentPages: AgentPage[];
  keys: LogicalKeySlot[];
  logs: DeckEventLogEntry[];
}
