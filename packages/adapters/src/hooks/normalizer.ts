import path from "node:path";
import type { DecisionResolution, Provider } from "@vibedeck/core";

export interface NormalizedHookEvent {
  provider: Provider;
  eventName:
    | "SessionStart"
    | "SessionEnd"
    | "UserPromptSubmit"
    | "PreToolUse"
    | "PostToolUse"
    | "PermissionRequest"
    | "SubagentStart"
    | "SubagentStop"
    | "Notification"
    | "Stop"
    | "Unknown";
  sessionId: string;
  machineName: string;
  cwd: string;
  repo: string;
  toolName?: string;
  commandPreview?: string;
  description?: string;
  model?: string;
  windowHint?: string;
}

function defaultWindowHint(provider: Provider): string {
  switch (provider) {
    case "antigravity":
      return "Antigravity";
    case "claude":
      return "Ghostty";
    case "codex":
      return "Terminal";
    default:
      return "Terminal";
  }
}

function extractCommandPreview(toolInput: unknown): string {
  if (!toolInput) return "";
  if (typeof toolInput === "string") return toolInput;
  if (typeof toolInput === "object") {
    const obj = toolInput as Record<string, unknown>;
    if (typeof obj.command === "string") return obj.command;
    if (typeof obj.CommandLine === "string") return obj.CommandLine;
    if (typeof obj.file_path === "string") return obj.file_path;
    if (typeof obj.path === "string") return obj.path;
    if (typeof obj.TargetFile === "string") return obj.TargetFile;
    try {
      return JSON.stringify(obj).slice(0, 120);
    } catch {
      return "";
    }
  }
  return String(toolInput);
}

export function normalizeHookPayload(
  provider: Provider,
  raw: Record<string, unknown>,
  defaultMachineName: string
): NormalizedHookEvent {
  // Support both snake_case (Claude Code / Codex) and camelCase (Antigravity)
  const rawEvent = String(
    raw.hook_event_name ?? raw.hookEventName ?? raw.event ?? "Unknown"
  );

  let eventName: NormalizedHookEvent["eventName"] = "Unknown";
  switch (rawEvent) {
    case "SessionStart":
      eventName = "SessionStart";
      break;
    case "SessionEnd":
      eventName = "SessionEnd";
      break;
    case "UserPromptSubmit":
    case "PreInvocation":
      eventName = "UserPromptSubmit";
      break;
    case "PreToolUse":
      eventName = "PreToolUse";
      break;
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PostInvocation":
      eventName = "PostToolUse";
      break;
    case "PermissionRequest":
      eventName = "PermissionRequest";
      break;
    case "SubagentStart":
      eventName = "SubagentStart";
      break;
    case "SubagentStop":
      eventName = "SubagentStop";
      break;
    case "Notification":
      eventName = "Notification";
      break;
    case "Stop":
    case "Interrupt":
      eventName = "Stop";
      break;
  }

  const sessionId = String(
    raw.session_id ??
      raw.rootConversationId ??
      raw.conversationId ??
      `${provider}-default`
  );

  const cwd = String(raw.cwd ?? process.cwd());
  const repo = path.basename(cwd) || cwd || "workspace";
  const machineName = String(raw.machine_name ?? raw.machineName ?? defaultMachineName);
  const toolName =
    typeof raw.tool_name === "string"
      ? raw.tool_name
      : typeof raw.toolName === "string"
        ? raw.toolName
        : undefined;

  const toolInput = raw.tool_input ?? raw.toolInput;
  const commandPreview = extractCommandPreview(toolInput);
  const description =
    toolInput && typeof toolInput === "object" && typeof (toolInput as Record<string, unknown>).description === "string"
      ? String((toolInput as Record<string, unknown>).description)
      : typeof raw.message === "string"
        ? raw.message
        : undefined;

  const model = typeof raw.model === "string" ? raw.model : undefined;
  const windowHint =
    typeof raw.window_hint === "string" ? raw.window_hint : defaultWindowHint(provider);

  return {
    provider,
    eventName,
    sessionId,
    machineName,
    cwd,
    repo,
    toolName,
    commandPreview,
    description,
    model,
    windowHint,
  };
}

/**
 * Formats the JSON response expected by Claude Code and Codex PermissionRequest hooks.
 */
export function formatPermissionHookResponse(
  provider: Provider,
  resolution: Extract<DecisionResolution, { kind: "permission" }>
): Record<string, unknown> {
  if (resolution.behavior === "deny") {
    return {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: {
          behavior: "deny",
          message: resolution.message ?? "Denied from VibeDeck hardware controller.",
        },
      },
    };
  }

  // Claude Code supports updatedPermissions for "always_allow", Codex uses plain allow
  if (provider === "claude" && resolution.behavior === "always_allow") {
    return {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: {
          behavior: "allow",
          updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
        },
      },
    };
  }

  return {
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: {
        behavior: "allow",
      },
    },
  };
}
