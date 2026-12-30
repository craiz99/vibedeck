import { isDeepStrictEqual } from "node:util";
import type { LogicalKeySlot } from "@vibedeck/core";

interface ActiveHold {
  slot: LogicalKeySlot;
  tickTimer: ReturnType<typeof setInterval>;
  completeTimer: ReturnType<typeof setTimeout>;
}

export interface HoldControllerCallbacks {
  getSlot(keyIndex: number): LogicalKeySlot | undefined;
  getHoldTarget?(slot: LogicalKeySlot): unknown;
  onProgress(keyIndex: number, progress: number | null): void;
  onTrigger(slot: LogicalKeySlot): void;
  onShortTapBlocked?(slot: LogicalKeySlot): void;
}

/**
 * Manages short-tap vs sustained hold-to-confirm behavior for physical and virtual keys.
 * Destructive or danger-flagged keys require holding for `holdDurationMs` with live
 * progress feedback; releasing early cancels safely.
 */
export class HoldController {
  private holds = new Map<number, ActiveHold>();
  private readonly cb: HoldControllerCallbacks;

  constructor(cb: HoldControllerCallbacks) {
    this.cb = cb;
  }

  handleKeyDown(keyIndex: number): void {
    this.cancelHold(keyIndex);
    const slot = this.cb.getSlot(keyIndex);
    if (!slot || slot.onPress.type === "none") return;

    if (!slot.requireHold) {
      this.cb.onTrigger(slot);
      return;
    }

    const durationMs = Math.max(200, slot.holdDurationMs ?? 1500);
    const target = this.cb.getHoldTarget?.(slot);
    const startedAt = Date.now();
    this.cb.onProgress(keyIndex, 0.05);

    const tickTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const progress = Math.min(1, elapsed / durationMs);
      this.cb.onProgress(keyIndex, progress);
    }, 75);

    const completeTimer = setTimeout(() => {
      this.cancelHold(keyIndex);
      // Progress redraws rebuild the slot, but must never transfer a hold to a new action.
      const latest = this.cb.getSlot(keyIndex);
      if (
        latest?.requireHold &&
        latest.holdDurationMs === slot.holdDurationMs &&
        isDeepStrictEqual(latest.onPress, slot.onPress) &&
        this.cb.getHoldTarget?.(latest) === target
      ) {
        this.cb.onTrigger(slot);
      }
    }, durationMs);

    this.holds.set(keyIndex, {
      slot,
      tickTimer,
      completeTimer,
    });
  }

  handleKeyUp(keyIndex: number): void {
    const active = this.holds.get(keyIndex);
    if (!active) return;
    this.cancelHold(keyIndex);
    this.cb.onShortTapBlocked?.(active.slot);
  }

  cancelHold(keyIndex: number): void {
    const active = this.holds.get(keyIndex);
    if (!active) return;
    clearInterval(active.tickTimer);
    clearTimeout(active.completeTimer);
    this.holds.delete(keyIndex);
    this.cb.onProgress(keyIndex, null);
  }

  dispose(): void {
    for (const keyIndex of Array.from(this.holds.keys())) {
      this.cancelHold(keyIndex);
    }
  }
}
