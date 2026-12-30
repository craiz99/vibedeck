import { afterEach, describe, expect, it } from "vitest";
import {
  VirtualDeckDriver,
  createDefaultConfig,
} from "../packages/core/src/index.js";
import { VibeDeckDaemon } from "../packages/daemon/src/index.js";
import {
  parseAntigravityUsageJson,
  parseClaudeUsageJson,
  parseCodexUsageJson,
} from "../packages/adapters/src/index.js";

describe("@vibedeck/daemon integration", () => {
  const activeDaemons: VibeDeckDaemon[] = [];

  afterEach(async () => {
    while (activeDaemons.length > 0) {
      await activeDaemons.pop()!.stop();
    }
    delete process.env.VIBEDECK_TEST_TOKEN;
  });

  it("holds Claude Code PermissionRequest open and resolves allow on 1-tap key press", async () => {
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
    activeDaemons.push(daemon);
    await daemon.start();

    const baseUrl = `http://127.0.0.1:${daemon.port}`;

    // Send blocking PermissionRequest hook from Claude Code
    const hookPromise = fetch(`${baseUrl}/hooks/claude`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hook_event_name: "PermissionRequest",
        session_id: "claude-sess-1",
        cwd: "/Users/dev/api-server",
        tool_name: "Bash",
        tool_input: { command: "npm test" },
      }),
    }).then((r) => r.json());

    // Wait briefly for overlay to activate
    await new Promise((r) => setTimeout(r, 40));
    expect(daemon.store.getSnapshot().activeView.kind).toBe("decision");

    // Key 10 is APPROVE on the safe permission overlay
    driver.tap(10);

    const hookResult = (await hookPromise) as any;
    expect(hookResult.hookSpecificOutput.hookEventName).toBe("PermissionRequest");
    expect(hookResult.hookSpecificOutput.decision.behavior).toBe("allow");
    expect(daemon.store.getSnapshot().activeView.kind).toBe("home");
  });

  it("enforces Hold-to-Confirm on risky Codex commands (1-tap blocked, hold succeeds)", async () => {
    const cfg = createDefaultConfig();
    cfg.machine.listen = "127.0.0.1:0";
    cfg.hardware.driver = "virtual";
    cfg.safety.hold_duration_ms = 250; // Fast hold for test determinism
    const driver = new VirtualDeckDriver("virtual");
    const daemon = new VibeDeckDaemon({
      config: cfg,
      driver,
      disableQuotaPolling: true,
      disableWebMirrorServer: true,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    const baseUrl = `http://127.0.0.1:${daemon.port}`;
    const hookPromise = fetch(`${baseUrl}/hooks/codex`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hook_event_name: "PermissionRequest",
        session_id: "codex-sess-1",
        cwd: "/Users/dev/infra",
        tool_name: "Bash",
        tool_input: { command: "git push --force origin main" },
      }),
    }).then((r) => r.json());

    await new Promise((r) => setTimeout(r, 40));
    expect(daemon.store.buildLogicalKeys()[10]!.requireHold).toBe(true);

    // 1. Short tap must NOT approve!
    driver.emitKeyDown(10);
    await new Promise((r) => setTimeout(r, 60));
    driver.emitKeyUp(10);
    await new Promise((r) => setTimeout(r, 40));
    expect(daemon.store.getSnapshot().pendingDecisions).toHaveLength(1);

    // 2. Sustained hold (>= 250ms) approves cleanly
    driver.emitKeyDown(10);
    await new Promise((r) => setTimeout(r, 320));
    driver.emitKeyUp(10);

    const hookResult = (await hookPromise) as any;
    expect(hookResult.hookSpecificOutput.decision.behavior).toBe("allow");
  });

  it("ingests Antigravity camelCase hooks and enforces Bearer auth in Hub mode", async () => {
    process.env.VIBEDECK_TEST_TOKEN = "super-secret-token";
    const cfg = createDefaultConfig();
    cfg.machine.listen = "127.0.0.1:0";
    cfg.machine.role = "hub";
    cfg.machine.auth_token_env = "VIBEDECK_TEST_TOKEN";
    cfg.hardware.driver = "virtual";
    const daemon = new VibeDeckDaemon({
      config: cfg,
      driver: new VirtualDeckDriver("virtual"),
      disableQuotaPolling: true,
      disableWebMirrorServer: true,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    const baseUrl = `http://127.0.0.1:${daemon.port}`;

    // Unauthenticated request rejected with 401
    const unauth = await fetch(`${baseUrl}/api/state`);
    expect(unauth.status).toBe(401);

    // Authenticated Antigravity hook updates session state
    const okHook = await fetch(`${baseUrl}/hooks/antigravity`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer super-secret-token",
      },
      body: JSON.stringify({
        hookEventName: "PreToolUse",
        rootConversationId: "agy-conv-99",
        cwd: "/Users/dev/web-ui",
        toolName: "run_command",
        machineName: "home-mbp",
      }),
    });
    expect(okHook.status).toBe(200);

    const stateRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Authorization: "Bearer super-secret-token" },
    });
    const state = (await stateRes.json()) as any;
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0].provider).toBe("antigravity");
    expect(state.sessions[0].machineName).toBe("home-mbp");
  });

  it("parses quota payloads for Antigravity, Claude, and Codex", () => {
    const agy = parseAntigravityUsageJson({
      plan: "Pro",
      pools: [
        { name: "Gemini", remainingPercent: 72 },
        { name: "Claude/GPT", remainingPercent: 88 },
      ],
    });
    expect(agy.status).toBe("ok");
    expect(agy.primary.remainingPercent).toBe(72);

    const claude = parseClaudeUsageJson({
      five_hour: { utilization: 44 },
      seven_day: { utilization: 28 },
    });
    expect(claude.primary.usedPercent).toBe(44);
    expect(claude.secondary?.usedPercent).toBe(28);

    const codex = parseCodexUsageJson({
      plan_type: "plus",
      rate_limit: { primary_window: { used_percent: 19, reset_after_seconds: 3600 } },
    });
    expect(codex.primary.remainingPercent).toBe(81);
  });
});
