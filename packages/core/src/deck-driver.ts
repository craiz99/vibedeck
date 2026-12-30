import type { DriverKind, RenderedKeyFrame } from "./types.js";

export type KeyEventHandler = (keyIndex: number) => void;

export interface DeckDriver {
  readonly kind: DriverKind;
  readonly isConnected: boolean;
  readonly serial?: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  setKeyImage(keyIndex: number, frame: RenderedKeyFrame): Promise<void>;
  setBrightness(percent: number): Promise<void>;
  onKeyDown(handler: KeyEventHandler): void;
  onKeyUp(handler: KeyEventHandler): void;
}

/**
 * In-memory / virtual Stream Deck MK.2 driver used for:
 * - Browser Web Mirror mode (no physical hardware needed)
 * - Unit & E2E integration tests
 */
export class VirtualDeckDriver implements DeckDriver {
  readonly kind: DriverKind;
  isConnected = false;
  serial = "VIRTUAL-MK2-001";
  brightness = 80;

  readonly frames = new Map<number, RenderedKeyFrame>();
  private keyDownHandlers: KeyEventHandler[] = [];
  private keyUpHandlers: KeyEventHandler[] = [];

  constructor(kind: DriverKind = "virtual") {
    this.kind = kind;
  }

  async start(): Promise<void> {
    this.isConnected = true;
  }

  async stop(): Promise<void> {
    this.isConnected = false;
  }

  async setKeyImage(keyIndex: number, frame: RenderedKeyFrame): Promise<void> {
    this.frames.set(keyIndex, frame);
  }

  async setBrightness(percent: number): Promise<void> {
    this.brightness = Math.max(5, Math.min(100, Math.round(percent)));
  }

  onKeyDown(handler: KeyEventHandler): void {
    this.keyDownHandlers.push(handler);
  }

  onKeyUp(handler: KeyEventHandler): void {
    this.keyUpHandlers.push(handler);
  }

  emitKeyDown(keyIndex: number): void {
    for (const h of this.keyDownHandlers) h(keyIndex);
  }

  emitKeyUp(keyIndex: number): void {
    for (const h of this.keyUpHandlers) h(keyIndex);
  }

  tap(keyIndex: number): void {
    this.emitKeyDown(keyIndex);
    this.emitKeyUp(keyIndex);
  }
}
