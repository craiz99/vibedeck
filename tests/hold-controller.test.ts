import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogicalKeySlot } from "../packages/core/src/index.js";
import { HoldController } from "../packages/daemon/src/hold-controller.js";

function approval(decisionId: string): LogicalKeySlot {
  return {
    keyIndex: 10,
    visual: { kind: "blank", bg: "#000" },
    description: "Approve",
    requireHold: true,
    holdDurationMs: 400,
    onPress: { type: "resolve_permission", decisionId, behavior: "allow" },
  };
}

describe("HoldController", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([approval("next"), undefined])("cancels when the original approval disappears (%j)", (replacement) => {
    vi.useFakeTimers();
    let slot: LogicalKeySlot | undefined = approval("first");
    const onTrigger = vi.fn();
    const onProgress = vi.fn();
    const controller = new HoldController({ getSlot: () => slot, onTrigger, onProgress });

    controller.handleKeyDown(10);
    vi.advanceTimersByTime(390);
    slot = replacement;
    vi.advanceTimersByTime(10);

    expect(onTrigger).not.toHaveBeenCalled();
    expect(onProgress).toHaveBeenLastCalledWith(10, null);
    expect(vi.getTimerCount()).toBe(0);
  });
});
