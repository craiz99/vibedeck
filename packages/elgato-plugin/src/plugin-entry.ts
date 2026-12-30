import WebSocket from "ws";

/**
 * Runtime entrypoint executed by the Elgato Stream Deck macOS desktop app
 * (`com.vibedeck.bridge.sdPlugin/bin/plugin.js`).
 * Bridges Stream Deck SDK WebSocket events <-> VibeDeck Daemon `/bridge/elgato`.
 */
function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k?.startsWith("-") && v !== undefined) {
      out[k.replace(/^-+/, "")] = v;
      i++;
    }
  }
  return out;
}

export function startElgatoPluginBridge(argv = process.argv.slice(2)): void {
  const args = parseArgs(argv);
  const port = args.port;
  const pluginUUID = args.pluginUUID;
  const registerEvent = args.registerEvent;
  if (!port || !pluginUUID || !registerEvent) {
    return;
  }

  const contextToSlot = new Map<string, number>();
  const latestImages = new Map<number, string>();
  let daemonUrl = "ws://127.0.0.1:9200/bridge/elgato";
  let daemonWs: WebSocket | null = null;

  const sdWs = new WebSocket(`ws://127.0.0.1:${port}`);

  const sendToSd = (payload: Record<string, unknown>) => {
    if (sdWs.readyState === WebSocket.OPEN) {
      sdWs.send(JSON.stringify(payload));
    }
  };

  const applyImageToSlot = (slotIndex: number, image: string) => {
    latestImages.set(slotIndex, image);
    for (const [ctx, idx] of contextToSlot.entries()) {
      if (idx === slotIndex) {
        sendToSd({ event: "setImage", context: ctx, payload: { image, target: 0 } });
      }
    }
  };

  const connectDaemon = () => {
    if (daemonWs && (daemonWs.readyState === WebSocket.OPEN || daemonWs.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const ws = new WebSocket(daemonUrl);
    daemonWs = ws;
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; keyIndex?: number; image?: string };
        if (msg.type === "setImage" && typeof msg.keyIndex === "number" && typeof msg.image === "string") {
          applyImageToSlot(msg.keyIndex, msg.image);
        }
      } catch {
        // ignore
      }
    });
    ws.on("close", () => {
      setTimeout(connectDaemon, 2000);
    });
    ws.on("error", () => {
      ws.close();
    });
  };

  sdWs.on("open", () => {
    sendToSd({ event: registerEvent, uuid: pluginUUID });
    connectDaemon();
  });

  sdWs.on("message", (raw) => {
    try {
      const msg = JSON.parse(String(raw)) as {
        event: string;
        context?: string;
        payload?: {
          coordinates?: { row: number; column: number };
          settings?: { slotIndex?: number; daemonUrl?: string };
        };
      };
      const ctx = msg.context;
      if (!ctx) return;

      if (msg.event === "willAppear" || msg.event === "didReceiveSettings") {
        const settings = msg.payload?.settings;
        const coords = msg.payload?.coordinates;
        const slotIndex =
          typeof settings?.slotIndex === "number"
            ? settings.slotIndex
            : coords
              ? coords.row * 5 + coords.column
              : 0;
        contextToSlot.set(ctx, slotIndex);
        if (settings?.daemonUrl && settings.daemonUrl !== daemonUrl) {
          daemonUrl = settings.daemonUrl;
          daemonWs?.close();
          connectDaemon();
        }
        const existing = latestImages.get(slotIndex);
        if (existing) {
          sendToSd({ event: "setImage", context: ctx, payload: { image: existing, target: 0 } });
        }
      } else if (msg.event === "willDisappear") {
        contextToSlot.delete(ctx);
      } else if (msg.event === "keyDown" || msg.event === "keyUp") {
        const keyIndex = contextToSlot.get(ctx);
        if (keyIndex !== undefined && daemonWs?.readyState === WebSocket.OPEN) {
          daemonWs.send(JSON.stringify({ type: msg.event, keyIndex }));
        }
      }
    } catch {
      // ignore
    }
  });
}

if (process.argv.includes("-port")) {
  startElgatoPluginBridge(process.argv.slice(2));
}
