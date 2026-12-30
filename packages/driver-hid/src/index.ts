import type { DeckDriver, KeyEventHandler, RenderedKeyFrame } from "@vibedeck/core";

interface StreamDeckHandle {
  MODEL: string;
  KEY_COLUMNS: number;
  KEY_ROWS: number;
  ICON_SIZE: number;
  getSerialNumber(): Promise<string>;
  setBrightness(percent: number): Promise<void>;
  fillKeyBuffer(keyIndex: number, buffer: Buffer, options?: { format: "rgb" | "rgba" | "bgr" | "bgra" }): Promise<void>;
  clearPanel(): Promise<void>;
  close(): Promise<void>;
  on(event: "down", listener: (control: { type: string; index: number } | number) => void): void;
  on(event: "up", listener: (control: { type: string; index: number } | number) => void): void;
  on(event: "error", listener: (err: unknown) => void): void;
}

interface StreamDeckModule {
  listStreamDecks(): Promise<Array<{ path: string; serialNumber?: string; model: string }>>;
  openStreamDeck(path: string): Promise<StreamDeckHandle>;
}

export interface HidDriverOptions {
  serial?: string;
  brightness?: number;
  pollIntervalMs?: number;
  onStatusChange?: (status: { connected: boolean; serial?: string; message?: string }) => void;
}

export class HidDeckDriver implements DeckDriver {
  readonly kind = "hid" as const;
  isConnected = false;
  serial?: string;

  private device: StreamDeckHandle | null = null;
  private mod: StreamDeckModule | null = null;
  private running = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private brightness: number;
  private lastFrames = new Map<number, RenderedKeyFrame>();
  private lastWrittenHash = new Map<number, string>();
  private keyDownHandlers: KeyEventHandler[] = [];
  private keyUpHandlers: KeyEventHandler[] = [];
  private readonly opts: HidDriverOptions;

  constructor(opts: HidDriverOptions = {}) {
    this.opts = opts;
    this.brightness = opts.brightness ?? 80;
  }

  onKeyDown(handler: KeyEventHandler): void {
    this.keyDownHandlers.push(handler);
  }

  onKeyUp(handler: KeyEventHandler): void {
    this.keyUpHandlers.push(handler);
  }

  async start(): Promise<void> {
    this.running = true;
    try {
      const moduleName = "@elgato-stream-deck/node";
      this.mod = (await import(moduleName)) as unknown as StreamDeckModule;
    } catch (err) {
      const msg =
        "Native HID module @elgato-stream-deck/node is unavailable on this machine. Run on macOS or use --driver virtual / --driver elgato-plugin.";
      this.opts.onStatusChange?.({ connected: false, message: msg });
      return;
    }

    await this.tryConnect();
    this.pollTimer = setInterval(() => {
      if (this.running && !this.isConnected) {
        void this.tryConnect();
      }
    }, this.opts.pollIntervalMs ?? 1500);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.device) {
      try {
        await this.device.clearPanel();
        await this.device.close();
      } catch {
        // Ignore USB close errors on unplugged device
      }
      this.device = null;
    }
    this.isConnected = false;
    this.lastWrittenHash.clear();
  }

  async setBrightness(percent: number): Promise<void> {
    this.brightness = Math.max(5, Math.min(100, Math.round(percent)));
    if (this.device && this.isConnected) {
      try {
        await this.device.setBrightness(this.brightness);
      } catch {
        this.handleDisconnect("Lost USB connection during setBrightness");
      }
    }
  }

  async setKeyImage(keyIndex: number, frame: RenderedKeyFrame): Promise<void> {
    this.lastFrames.set(keyIndex, frame);
    if (!this.device || !this.isConnected || !frame.rgb) return;
    if (this.lastWrittenHash.get(keyIndex) === frame.hash) return;

    try {
      await this.device.fillKeyBuffer(keyIndex, frame.rgb, { format: "rgb" });
      this.lastWrittenHash.set(keyIndex, frame.hash);
    } catch {
      this.handleDisconnect("Lost USB connection during fillKeyBuffer");
    }
  }

  private async tryConnect(): Promise<void> {
    if (!this.mod || this.isConnected) return;
    try {
      const devices = await this.mod.listStreamDecks();
      if (devices.length === 0) return;

      const target = this.opts.serial
        ? devices.find((d) => d.serialNumber === this.opts.serial)
        : devices[0];
      if (!target) return;

      const handle = await this.mod.openStreamDeck(target.path);
      this.device = handle;
      this.isConnected = true;
      this.serial = target.serialNumber ?? (await handle.getSerialNumber().catch(() => "UNKNOWN"));
      this.lastWrittenHash.clear();

      handle.on("down", (ctrl) => {
        const idx = typeof ctrl === "number" ? ctrl : ctrl.type === "button" ? ctrl.index : -1;
        if (idx >= 0) {
          for (const h of this.keyDownHandlers) h(idx);
        }
      });

      handle.on("up", (ctrl) => {
        const idx = typeof ctrl === "number" ? ctrl : ctrl.type === "button" ? ctrl.index : -1;
        if (idx >= 0) {
          for (const h of this.keyUpHandlers) h(idx);
        }
      });

      handle.on("error", () => {
        this.handleDisconnect("Stream Deck MK.2 unplugged");
      });

      await handle.setBrightness(this.brightness);
      this.opts.onStatusChange?.({
        connected: true,
        serial: this.serial,
        message: `Connected Stream Deck MK.2 (${this.serial}) over USB HID`,
      });

      // Repaint all cached frames immediately upon connect/re-plug
      for (const [idx, frame] of this.lastFrames.entries()) {
        await this.setKeyImage(idx, frame);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const conflict =
        raw.toLowerCase().includes("cannot open") ||
        raw.toLowerCase().includes("exclusive") ||
        raw.toLowerCase().includes("busy");
      const message = conflict
        ? "Stream Deck HID device is busy — quit the Elgato Stream Deck app or switch hardware.driver to 'elgato-plugin'."
        : `Waiting for Stream Deck MK.2 (${raw.slice(0, 80)})`;
      this.opts.onStatusChange?.({ connected: false, message });
    }
  }

  private handleDisconnect(reason: string): void {
    this.isConnected = false;
    this.device = null;
    this.lastWrittenHash.clear();
    this.opts.onStatusChange?.({ connected: false, message: reason });
  }
}

export async function probeConnectedHidDecks(): Promise<
  Array<{ path: string; serialNumber?: string; model: string }>
> {
  try {
    const moduleName = "@elgato-stream-deck/node";
    const mod = (await import(moduleName)) as unknown as StreamDeckModule;
    return await mod.listStreamDecks();
  } catch {
    return [];
  }
}
