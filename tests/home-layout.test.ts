import { describe, expect, it } from "vitest";
import {
  DeckStateStore,
  createDefaultConfig,
  parseConfigYaml,
  serializeConfigYaml,
} from "../packages/core/src/index.js";

describe("home layout", () => {
  it("routes presses by physical key number regardless of YAML order", () => {
    const config = createDefaultConfig();
    config.home_layout.reverse();
    const store = new DeckStateStore(parseConfigYaml(serializeConfigYaml(config)));
    const keys = store.buildLogicalKeys();

    expect(keys.map((slot) => slot.keyIndex)).toEqual(Array.from({ length: 15 }, (_, i) => i));
    expect(keys[14]?.onPress.type).toBe("interrupt_active");
    expect(keys[14]?.requireHold).toBe(true);
  });

  it("rejects duplicate keys even if the layout has 15 entries", () => {
    const config = createDefaultConfig();
    config.home_layout[14]!.key = 0;
    expect(() => parseConfigYaml(serializeConfigYaml(config))).toThrow(/unique/i);
  });
});
