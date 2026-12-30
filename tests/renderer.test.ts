import { describe, expect, it } from "vitest";
import { DeckStateStore, createDefaultConfig } from "../packages/core/src/index.js";
import { KeyRenderer } from "../packages/renderer/src/index.js";

describe("@vibedeck/renderer", () => {
  it("renders all 15 Home keys to crisp 72x72 SVG, PNG, and RGB buffers with caching", () => {
    const store = new DeckStateStore(createDefaultConfig(), "hid");
    store.updateQuota({
      provider: "antigravity",
      status: "ok",
      plan: "PRO",
      primary: { label: "GEMINI", usedPercent: 28, remainingPercent: 72, resetsIn: "2h 14m" },
      updatedAt: new Date().toISOString(),
    });
    store.updateQuota({
      provider: "claude",
      status: "ok",
      primary: { label: "5H", usedPercent: 44, remainingPercent: 56, resetsIn: "1h 20m" },
      secondary: { label: "7D", usedPercent: 28, remainingPercent: 72, resetsIn: "4d 2h" },
      updatedAt: new Date().toISOString(),
    });

    const renderer = new KeyRenderer();
    const frames = renderer.renderAll(store.buildLogicalKeys(), { rasterize: true });
    expect(frames).toHaveLength(15);

    for (const f of frames) {
      expect(f.svg).toContain('width="72" height="72"');
      expect(f.png).toBeInstanceOf(Buffer);
      // PNG magic bytes: 89 50 4E 47
      expect(f.png!.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
      // Raw 72x72 RGB = 72 * 72 * 3 = 15,552 bytes
      expect(f.rgb).toBeInstanceOf(Buffer);
      expect(f.rgb!.length).toBe(72 * 72 * 3);
    }

    // Cache hit returns identical Buffer instance
    const second = renderer.rasterize(frames[0]!.svg);
    expect(second.png).toBe(frames[0]!.png);
  });
});
