# VibeDeck — Installation & Usage Guide (macOS)

This guide walks through installing VibeDeck on one or more MacBooks, connecting **Google Antigravity**, **Claude Code**, and **OpenAI Codex**, choosing between **Direct USB HID** and **Elgato `.sdPlugin`** mode, and letting your agents dynamically control the Stream Deck MK.2.

---

## 1. Prerequisites

- **macOS 13+** (Apple Silicon or Intel)
- **Node.js 22+** (`brew install node@22`) and **pnpm 9+** (`corepack enable && corepack prepare pnpm@latest --activate`)
- **Elgato Stream Deck MK.2** (5×3, 15 LCD keys) — optional while testing thanks to `--driver virtual`
- Any combination of:
  - Google Antigravity (`agy` CLI / Antigravity App / IDE)
  - Claude Code (`claude`)
  - OpenAI Codex (`codex`)

---

## 2. Quick Install (One Command)

Run this on your MacBook to automatically verify Node.js 22+ & pnpm, install VibeDeck to `~/.local/share/vibedeck`, put `vibedeck` on your `PATH`, wire Antigravity/Claude/Codex, and load the macOS LaunchAgent:

```bash
curl -fsSL https://raw.githubusercontent.com/craiz99/vibedeck/main/scripts/install-macos.sh | bash
```

Pass flags if you want custom behavior:
```bash
# Also symlink the Elgato .sdPlugin coexistence bridge:
curl -fsSL https://raw.githubusercontent.com/craiz99/vibedeck/main/scripts/install-macos.sh | bash -s -- --elgato-plugin

# Secondary MacBook (Spoke pointing at your Hub MacBook):
curl -fsSL https://raw.githubusercontent.com/craiz99/vibedeck/main/scripts/install-macos.sh | bash -s -- --no-agent --hub-url "http://work-mbp.tailnet.ts.net:9200"
```

To uninstall later:
```bash
curl -fsSL https://raw.githubusercontent.com/craiz99/vibedeck/main/scripts/uninstall-macos.sh | bash
```

### Manual Clone & Build

```bash
git clone https://github.com/craiz99/vibedeck.git
cd vibedeck
pnpm install
pnpm build
```

Verify your environment:

```bash
pnpm vibedeck doctor
```

---

## 3. Wire Antigravity, Claude Code & Codex (`vibedeck setup`)

Run one command to non-destructively install hooks, the VibeDeck MCP server, and the `vibedeck-agent` Skill across all three tools (existing config files are backed up to `*.vibedeck.bak`):

```bash
pnpm vibedeck setup
```

What `vibedeck setup` configures:

| Agent | Hooks Configured | MCP Configured | Skill Installed |
| :--- | :--- | :--- | :--- |
| **Google Antigravity** | `~/.gemini/config/hooks.json` (`SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`) | `~/.gemini/config/mcp_config.json` (`vibedeck`) | `~/.gemini/config/skills/vibedeck-agent/SKILL.md` |
| **Claude Code** | `~/.claude/settings.json` (HTTP hooks to `:9200/hooks/claude`, including blocking `PermissionRequest`) | `~/.claude.json` (`mcpServers.vibedeck`) | `~/.claude/skills/vibedeck-agent/SKILL.md` |
| **OpenAI Codex** | `~/.codex/hooks.json` (`vibedeck hook codex`, including blocking `PermissionRequest` & `SubagentStart`) | `~/.codex/config.toml` (`[mcp_servers.vibedeck]`) | `~/.codex/skills/vibedeck-agent/SKILL.md` |

The hub can wait up to 300 seconds for permission decisions. New Claude and Codex permission hooks allow 315 seconds for forwarding and response time. Setup preserves existing hook entries. If you increase `hook_permission_timeout_sec`, update the VibeDeck `PermissionRequest` timeout in existing hook files to 315 seconds.

> **Important for OpenAI Codex**: Codex requires you to review and trust new hooks once before they execute. Start `codex`, run `/hooks`, and approve the `vibedeck hook codex` entries.

---

## 4. Choosing Your Hardware Driver Mode

### Mode A: Direct USB HID (Default — Recommended for Dedicated Vibe Coding)

VibeDeck owns the Stream Deck MK.2 directly over USB HID. Zero Elgato desktop app overhead, instant 15-key repaints, and automatic hot-plug reconnection when you move your USB-C cable or dock between MacBooks.

1. Quit the official Elgato Stream Deck app if it is running:
   ```bash
   osascript -e 'quit app "Elgato Stream Deck"'
   ```
2. Start VibeDeck:
   ```bash
   pnpm vibedeck start
   ```
3. Open the live browser mirror & visual config studio at `http://127.0.0.1:4173`.

### Mode B: Elgato `.sdPlugin` Bridge (Coexist with Official Elgato App)

If you want to keep using your existing Elgato profiles (Zoom, OBS, Spotify, Slack) and switch to a VibeDeck profile while coding:

1. Symlink the bundled plugin into Elgato's macOS Plugins folder:
   ```bash
   ln -s "$(pwd)/packages/elgato-plugin/com.vibedeck.bridge.sdPlugin" \
     "$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.vibedeck.bridge.sdPlugin"
   ```
2. Restart the Elgato Stream Deck app.
3. Create a new profile (e.g., **VibeDeck**), drag **VibeDeck → VibeDeck Dynamic Slot** onto keys `0..14` (each key auto-detects its `row * 5 + col` index).
4. Start VibeDeck in bridge mode (or set `hardware.driver: "elgato-plugin"` in `~/.config/vibedeck/config.yaml`):
   ```bash
   pnpm vibedeck start --driver elgato-plugin
   ```

### Mode C: Virtual Web Simulator (No Hardware Required)

```bash
pnpm vibedeck start --driver virtual
```
Open `http://127.0.0.1:4173` and fire synthetic test events from another terminal:

```bash
pnpm vibedeck simulate quotas
pnpm vibedeck simulate perm-safe
pnpm vibedeck simulate perm-risky
pnpm vibedeck simulate mcp-choice
pnpm vibedeck simulate agent-page
```

---

## 5. Auto-Start on macOS Login (LaunchAgent)

```bash
pnpm vibedeck install-agent
```

Logs are written to `~/Library/Logs/vibedeck/vibedeck.{out,err}.log`. To remove:

```bash
pnpm vibedeck uninstall-agent
```

---

## 6. Multi-MacBook Setup (Hub + Spoke over LAN or Tailscale)

### Option 1: Physically Moving the Deck Between MacBooks
Sync `~/.config/vibedeck/config.yaml` via your dotfiles repo. Because `HidDeckDriver` polls for USB hot-plug every 1.5s, plugging the Stream Deck MK.2 (or your Thunderbolt dock) into any configured MacBook immediately lights up all 15 keys.

### Option 2: Streaming Multiple MacBooks to One Stream Deck (Hub / Spoke)

**On your primary MacBook (Hub — has the Stream Deck plugged in):**

1. Choose a shared secret token and export it in your shell/LaunchAgent:
   ```bash
   export VIBEDECK_TOKEN="replace-with-a-long-random-secret"
   ```
2. Edit `~/.config/vibedeck/config.yaml`:
   ```yaml
   machine:
     name: "work-mbp"
     role: "hub"
     listen: "0.0.0.0:9200"
     auth_token_env: "VIBEDECK_TOKEN"
   ```
3. Start VibeDeck (`pnpm vibedeck start`).

**On your secondary MacBook (Spoke — no Stream Deck plugged in):**

1. Export the same `VIBEDECK_TOKEN` and point setup at your Hub's LAN or Tailscale address:
   ```bash
   export VIBEDECK_TOKEN="replace-with-a-long-random-secret"
   pnpm vibedeck setup --hub-url "http://work-mbp.tailnet.ts.net:9200"
   ```
2. Optionally run `vibedeck start --driver virtual` with `machine.role: "spoke"` and `machine.hub_url` set so local hooks forward with your `home-mbp` machine badge.

All remote HTTP & WebSocket calls to a `hub` require `Authorization: Bearer $VIBEDECK_TOKEN`.

---

## 7. Configuration Reference (`~/.config/vibedeck/config.yaml`)

You can edit `~/.config/vibedeck/config.yaml` directly or via the **Config Studio** tab at `http://127.0.0.1:4173` (changes hot-reload immediately):

```yaml
version: 1
machine:
  name: "work-mbp"
  role: "standalone"        # standalone | hub | spoke
  listen: "127.0.0.1:9200"
  auth_token_env: "VIBEDECK_TOKEN"

hardware:
  driver: "hid"             # hid | elgato-plugin | virtual
  model: "stream-deck-mk2"
  brightness: 80
  web_mirror_port: 4173

providers:
  antigravity:
    enabled: true
    quota_cmd: "agy usage --json"
    refresh_sec: 300
  claude:
    enabled: true
    quota_source: "auto"    # auto | keychain | file
    refresh_sec: 300
    hook_permission_timeout_sec: 120
  codex:
    enabled: true
    quota_source: "~/.codex/auth.json"
    refresh_sec: 300
    hook_permission_timeout_sec: 120

safety:
  require_hold_on_risky: true
  hold_duration_ms: 1500
  auto_decision_overlay: true
  risky_patterns:
    - "rm\\s+-[a-zA-Z]*r[a-zA-Z]*f"
    - "git\\s+push\\s+.*(--force|-f\\b)"
    - "git\\s+reset\\s+--hard"
    - "DROP\\s+(TABLE|DATABASE)"
    - "^sudo\\s+"

agent_canvas:
  allow_mcp_pages: true
  default_slot_ttl_sec: 600
  max_agent_pages: 4
```

---

## 8. How Agents Use VibeDeck Dynamically (MCP Tools)

Because `vibedeck setup` registers the `vibedeck` MCP server and `vibedeck-agent` Skill in Antigravity, Claude Code, and Codex, you can simply tell any agent:

- *"Show the E2E test progress on my Stream Deck while this runs."* → Agent calls `deck_claim_slot` with a live progress ring, then `deck_release_slot` when finished.
- *"When you reach the database decision, ask me on the Stream Deck."* → Agent calls `deck_ask_decision` with 2–4 crisp hardware choices and blocks until you press a physical key.
- *"Spin up a temporary Release Checklist page on my Stream Deck with test status, canary trigger, and a guarded rollback key."* → Agent calls `deck_create_page` (key `0` stays pinned to Home; `danger: true` keys enforce Hold-to-Confirm).

---

## 9. Troubleshooting

- **`Stream Deck HID device is busy`**: Quit the official Elgato Stream Deck app (`osascript -e 'quit app "Elgato Stream Deck"'`) or switch to Mode B (`elgato-plugin`).
- **Antigravity quota shows `NO CLI`**: Ensure `agy` is installed and signed in (`agy usage --json`).
- **Claude quota shows `NO AUTH`**: Sign in once with `claude` so credentials exist in `~/.claude/.credentials.json` or macOS Keychain (`Claude Code-credentials`).
- **Codex hooks not firing**: Run `/hooks` inside Codex and trust the newly added `vibedeck hook codex` hooks.
- **Agent doesn't see Stream Deck tools**: Restart Antigravity / Claude Code / Codex after running `pnpm vibedeck setup` so the new MCP server entry loads.
