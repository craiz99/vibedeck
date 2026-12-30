import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function generateLaunchAgentPlist(opts: {
  nodeBin: string;
  cliEntry: string;
  logDir: string;
  homeDir: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.vibedeck.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${opts.nodeBin}</string>
    <string>${opts.cliEntry}</string>
    <string>start</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(opts.logDir, "vibedeck.out.log")}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(opts.logDir, "vibedeck.err.log")}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${path.join(opts.homeDir, ".local/bin")}</string>
    <key>VIBEDECK_NODE_BIN</key>
    <string>${opts.nodeBin}</string>
  </dict>
</dict>
</plist>
`;
}

export function writeLaunchAgentFile(repoRoot: string, homeDir = os.homedir()): string {
  const plistDir = path.join(homeDir, "Library", "LaunchAgents");
  const logDir = path.join(homeDir, "Library", "Logs", "vibedeck");
  fs.mkdirSync(plistDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });

  const plistPath = path.join(plistDir, "com.vibedeck.daemon.plist");
  const cliEntry = path.resolve(repoRoot, "packages/cli/dist/index.js");
  const xml = generateLaunchAgentPlist({
    nodeBin: process.env.VIBEDECK_NODE_BIN || process.execPath,
    cliEntry,
    logDir,
    homeDir,
  });
  fs.writeFileSync(plistPath, xml, "utf8");
  return plistPath;
}
