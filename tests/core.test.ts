import { describe, expect, it } from "vitest";
import {
  DeckStateStore,
  classifyCommandRisk,
  createDefaultConfig,
  parseConfigYaml,
  serializeConfigYaml,
} from "../packages/core/src/index.js";

describe("@vibedeck/core", () => {
  it("round-trips default config through YAML cleanly", () => {
    const cfg = createDefaultConfig();
    const yaml = serializeConfigYaml(cfg);
    const parsed = parseConfigYaml(yaml);
    expect(parsed.home_layout).toHaveLength(15);
    expect(parsed.hardware.driver).toBe("hid");
    expect(parsed.safety.hold_duration_ms).toBe(1500);
  });

  it("classifies safe vs destructive commands via safety rail", () => {
    const cfg = createDefaultConfig();
    expect(classifyCommandRisk("Bash", "npm test -- --watch=0", cfg.safety).risk).toBe("safe");
    expect(classifyCommandRisk("Bash", "rm -rf ./dist", cfg.safety).risk).toBe("risky");
    expect(classifyCommandRisk("Bash", "git push --force origin main", cfg.safety).risk).toBe("risky");
    expect(classifyCommandRisk("Bash", "sudo reboot", cfg.safety).risk).toBe("risky");
  });

  it("manages agent slot claims, TTL expiration, and agent pages with key 0 reserved for Home", () => {
    const cfg = createDefaultConfig();
    const store = new DeckStateStore(cfg, "virtual");

    const slot = store.claimAgentSlot({
      ownerAgent: "Antigravity",
      provider: "antigravity",
      title: "TESTS",
      value: "42/42",
      ttlSec: 60,
    });
    expect(slot.keyIndex).toBe(10); // First agent_slot on Row 3

    const page = store.upsertAgentPage({
      pageId: "rel-v2",
      title: "Rel v2",
      ownerAgent: "Claude",
      switchImmediately: true,
      keys: [
        { index: 0 as any, title: "HIJACK" }, // Must be ignored; key 0 is always Home
        { index: 1, title: "UNIT", value: "PASS" },
        { index: 5, title: "ROLLBACK", danger: true, eventName: "rollback" },
      ],
    });
    expect(page.keys.some((k) => k.index === 0)).toBe(false);

    const logical = store.buildLogicalKeys();
    expect(logical[0]!.onPress.type).toBe("go_home");
    expect(logical[5]!.requireHold).toBe(true);

    // Expiring TTL cleans up both slot and page and returns Home
    const farFuture = Date.now() + 2 * 60 * 60 * 1000;
    store.pruneExpired(farFuture);
    expect(store.getSnapshot().activeView.kind).toBe("home");
    expect(store.getSnapshot().agentSlots).toHaveLength(0);
    expect(store.getSnapshot().agentPages).toHaveLength(0);
  });
});
