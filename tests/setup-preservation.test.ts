import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { runProviderSetup } from "../packages/cli/src/setup.js";

it.each(['{"partial":', "[]", '{"hooks":[]}', '{"hooks":{"Stop":"custom"}}'])(
  "leaves incompatible settings unchanged (%s)",
  (contents) => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibedeck-settings-"));
    try {
      const file = path.join(homeDir, ".claude", "settings.json");
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, contents);
      expect(() =>
        runProviderSetup({ homeDir, repoRoot: process.cwd(), providers: ["claude"] })
      ).toThrow(/settings\.json/);
      expect(fs.readFileSync(file, "utf8")).toBe(contents);
    } finally {
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  }
);
