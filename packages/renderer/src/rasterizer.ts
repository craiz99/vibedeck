import crypto from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import type { LogicalKeySlot, RenderedKeyFrame } from "@vibedeck/core";
import { renderVisualToSvg } from "./templates.js";

export interface RasterizedBuffers {
  png: Buffer;
  rgb: Buffer;
}

export class KeyRenderer {
  private cache = new Map<string, RasterizedBuffers>();
  private readonly maxCacheEntries: number;

  constructor(maxCacheEntries = 256) {
    this.maxCacheEntries = maxCacheEntries;
  }

  hashSvg(svg: string): string {
    return crypto.createHash("sha256").update(svg).digest("hex").slice(0, 16);
  }

  rasterize(svg: string): RasterizedBuffers {
    const hash = this.hashSvg(svg);
    const cached = this.cache.get(hash);
    if (cached) return cached;

    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: 72 },
      font: { loadSystemFonts: true },
    });
    const rendered = resvg.render();
    const png = Buffer.from(rendered.asPng());
    const rgba = rendered.pixels;

    // Convert 72x72 RGBA (4 bytes/pixel) -> RGB (3 bytes/pixel) for USB HID fillKeyBuffer
    const pixelCount = rendered.width * rendered.height;
    const rgb = Buffer.allocUnsafe(pixelCount * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i]!;
      rgb[j + 1] = rgba[i + 1]!;
      rgb[j + 2] = rgba[i + 2]!;
    }

    const result: RasterizedBuffers = { png, rgb };
    if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(hash, result);
    return result;
  }

  renderSlot(slot: LogicalKeySlot, options?: { rasterize?: boolean }): RenderedKeyFrame {
    const svg = renderVisualToSvg(slot.visual);
    const hash = this.hashSvg(svg);
    const pulse =
      slot.visual.kind === "status" || slot.visual.kind === "action"
        ? slot.visual.pulse
        : undefined;

    const frame: RenderedKeyFrame = {
      keyIndex: slot.keyIndex,
      hash,
      svg,
      description: slot.description,
      requireHold: slot.requireHold,
      holdDurationMs: slot.holdDurationMs,
      pulse,
    };

    if (options?.rasterize) {
      const bufs = this.rasterize(svg);
      frame.png = bufs.png;
      frame.rgb = bufs.rgb;
    }

    return frame;
  }

  renderAll(slots: LogicalKeySlot[], options?: { rasterize?: boolean }): RenderedKeyFrame[] {
    return slots.map((s) => this.renderSlot(s, options));
  }
}
