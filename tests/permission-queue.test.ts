import { describe, expect, it } from "vitest";
import { DeckStateStore, createDefaultConfig } from "../packages/core/src/index.js";

describe("permission queue", () => {
  const request = {
    provider: "claude",
    sessionId: "session",
    machineName: "mac",
    repo: "app",
    toolName: "Bash",
    commandPreview: "npm test",
  } as const;

  it("keeps the session waiting until its last permission is resolved", () => {
    const store = new DeckStateStore(createDefaultConfig());
    const first = store.addPermissionDecision(request);
    const second = store.addPermissionDecision(request);
    store.removeDecision(first.id);
    expect(store.getSession(request.sessionId)?.status).toBe("awaiting_permission");
    store.removeDecision(second.id);
    expect(store.getSession(request.sessionId)?.status).toBe("working");
  });

  it("clears expired session status and shows the next pending decision", () => {
    const store = new DeckStateStore(createDefaultConfig());
    const next = store.addPermissionDecision({ ...request, sessionId: "other" });
    const expiring = store.addPermissionDecision({ ...request, timeoutSec: 10 });
    store.pruneExpired(Date.parse(expiring.expiresAt));
    expect(store.getSession(request.sessionId)?.status).toBe("working");
    expect(store.getSnapshot().activeView).toEqual({ kind: "decision", decisionId: next.id });
  });
});
