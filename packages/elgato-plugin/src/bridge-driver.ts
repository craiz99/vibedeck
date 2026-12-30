import type { DeckDriver, KeyEventHandler, RenderedKeyFrame } from "@vibedeck/core";
import type { WebSocket } from "ws";

/**
 * Daemon-side DeckDriver that communicates with the optional Elgato `.sdPlugin`
 * over `/bridge/elgato` WebSocket so users can coexist with the official Elgato app.
 */
export class ElgatoBridgeDriver implements DeckDriver {
  readonly kind = "elgato-plugin" as const;
  isConnected = false;
  serial = "ELGATO-SDPLUGIN-BRIDGE";

  private clients = new Set<WebSocket>();
  private lastFrames = new Map<number, RenderedKeyFrame>();
  private keyDownHandlers: KeyEventHandler[] = [];
  private keyUpHandlers: KeyEventHandler[] = [];

  async start(): Promise<void> {
    // Passive WebSocket bridge; becomes connected once `.sdPlugin` attaches.
  }

  async stop(): Promise<void> {
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.isConnected = false;
  }

  attachClient(ws: WebSocket): void {
    this.clients.add(ws);
    this.isConnected = true;

    // Push current 15-key snapshot immediately
    for (const [keyIndex, frame] of this.lastFrames.entries()) {
      this.sendFrameToSocket(ws, keyIndex, frame);
    }

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; keyIndex?: number };
        if (typeof msg.keyIndex !== "number") return;
        if (msg.type === "keyDown") {
          for (const h of this.keyDownHandlers) h(msg.keyIndex);
        } else if (msg.type === "keyUp") {
          for (const h of this.keyUpHandlers) h(msg.keyIndex);
        }
      } catch {
        // ignore malformed bridge frames
      }
    });

    ws.on("close", () => {
      this.clients.delete(ws);
      this.isConnected = this.clients.size > 0;
    });
  }

  async setKeyImage(keyIndex: number, frame: RenderedKeyFrame): Promise<void> {
    this.lastFrames.set(keyIndex, frame);
    for (const ws of this.clients) {
      this.sendFrameToSocket(ws, keyIndex, frame);
    }
  }

  async setBrightness(_percent: number): Promise<void> {
    // Elgato desktop app manages hardware brightness in plugin mode.
  }

  onKeyDown(handler: KeyEventHandler): void {
    this.keyDownHandlers.push(handler);
  }

  onKeyUp(handler: KeyEventHandler): void {
    this.keyUpHandlers.push(handler);
  }

  private sendFrameToSocket(ws: WebSocket, keyIndex: number, frame: RenderedKeyFrame): void {
    if (ws.readyState !== 1) return;
    const dataUrl = `data:image/svg+xml;charset=utf8,${encodeURIComponent(frame.svg)}`;
    ws.send(JSON.stringify({ type: "setImage", keyIndex, image: dataUrl }));
  }
}
