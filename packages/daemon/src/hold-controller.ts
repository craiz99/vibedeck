import type { LogicalKeySlot } from "@vibedeck/core";

interface ActiveHold {
  startedAt: number;
  durationMs: number;
  completed: boolean;
  tickTimer: ReturnType<typeof setInterval>;
  completeTimer: ReturnType<typeof setTimeout>;
}

export interface HoldControllerCallbacks {
  getSlot(keyIndex: number): LogicalKeySlot | undefined;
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
    const slot = this.cb.getSlot(keyIndex);
    if (!slot || slot.onPress.type === "none") return;

    this.cancelHold(keyIndex);

    if (!slot.requireHold) {
      this.cb.onTrigger(slot);
      return;
    }

    const durationMs = Math.max(200, slot.holdDurationMs ?? 1500);
    const startedAt = Date.now();
    this.cb.onProgress(keyIndex, 0.05);

    const tickTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const progress = Math.min(1, elapsed / durationMs);
      this.cb.onProgress(keyIndex, progress);
    }, 75);

    const completeTimer = setTimeout(() => {
      const current = this.holds.get(keyIndex);
      if (!current) return;
      current.completed = true;
      clearInterval(current.tickTimer);
      this.holds.delete(keyIndex);
      this.cb.onProgress(keyIndex, null);
      const latestSlot = this.cb.getSlot(keyIndex) ?? slot;
      this.cb.onTrigger(latestSlot);
    }, durationMs);

    this.holds.set(keyIndex, {
      startedAt,
      durationMs,
      completed: false,
      tickTimer,
      completeTimer,
    });
  }

  handleKeyUp(keyIndex: number): void {
    const active = this.holds.get(keyIndex);
    if (!active) return;
    if (!active.completed) {
      const slot = this.cb.getSlot(keyIndex);
      this.cancelHold(keyIndex);
      if (slot) this.cb.onShortTapBlocked?.(slot);
    }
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
