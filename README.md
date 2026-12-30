# VibeDeck

**Drive an Elgato Stream Deck MK.2 (5×3, 15 LCD keys) from macOS across Google Antigravity, OpenAI Codex, and Claude Code.**

VibeDeck turns your physical Stream Deck MK.2 into a real-time, two-way vibe-coding command surface:

- **Live Quotas at a Glance**: Antigravity (`agy usage --json`), Claude Code (macOS Keychain / `~/.claude/.credentials.json` 5h + 7d bars), and Codex (`~/.codex/auth.json`).
- **Two-Way Approvals with Safety Rails**: Holds Claude Code & Codex `PermissionRequest` hooks open so you can **Approve**, **Always Allow**, or **Deny** directly from hardware keys — while enforcing **Hold-to-Confirm (1.5s)** on destructive commands (`rm -rf`, `git push --force`, `sudo`, `DROP TABLE`).
- **Flexible Agent Control (MCP + Agent Skill)**: Any agent can dynamically claim open Home slots (`deck_claim_slot`), spin up temporary custom 15-key dashboards (`deck_create_page`), or ask blocking multi-choice questions answered by pressing a physical key (`deck_ask_decision`).
- **Hybrid Hardware Backend**: Direct USB HID daemon by default (no Elgato desktop app needed, auto-reconnects when moving USB-C cables/docks between MacBooks) **plus** an optional Elgato `.sdPlugin` WebSocket bridge (`com.vibedeck.bridge.sdPlugin`) for coexisting with your existing Elgato profiles **plus** a live browser Virtual Deck Mirror (`http://127.0.0.1:4173`).
- **Multi-MacBook Ready**: Syncable `~/.config/vibedeck/config.yaml` + optional LAN/Tailscale **Hub/Spoke** mode (Bearer-token authenticated) so secondary MacBooks stream agent sessions and approvals to whichever Mac hosts the Stream Deck.

## Default 5×3 Home Layout

| Row | Key 1 | Key 2 | Key 3 | Key 4 | Key 5 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Row 1 (Pinned Telemetry)** | Antigravity Quota | Claude 5h/7d Quota | Codex Quota | Running Jobs & Waiting Count | Page Switcher |
| **Row 2 (Live Sessions)** | Session 1 / Approval | Session 2 / Subagents | Session 3 / MCP Ask | Session 4 / Risky Alert | Focus Active Window |
| **Row 3 (Agent MCP Canvas)** | Flexible Slot 1 | Flexible Slot 2 | Flexible Slot 3 | Flexible Slot 4 | Stop Active (Hold 1.5s) |

## Quick Start (macOS)

### Option 1: Single-File macOS `.pkg` Installer (Zero Dependencies)

Download the latest `VibeDeck-v*-macos-arm64.pkg` (Apple Silicon) or `VibeDeck-v*-macos-x64.pkg` (Intel) from **[GitHub Releases](https://github.com/craiz99/vibedeck/releases)**. It bundles Node.js 22 + VibeDeck, installs `/usr/local/bin/vibedeck`, wires Antigravity/Claude/Codex, and starts the LaunchAgent automatically:

```bash
# Install from terminal (bypasses unsigned Gatekeeper prompt), or Right-click -> Open in Finder:
sudo installer -pkg ~/Downloads/VibeDeck-v0.1.0-macos-arm64.pkg -target /
```

### Option 2: One-Command Install Script

```bash
curl -fsSL https://raw.githubusercontent.com/craiz99/vibedeck/main/scripts/install-macos.sh | bash
```

Optional flags (pass via `bash -s --`): `--elgato-plugin` (link the Elgato coexistence `.sdPlugin`), `--hub-url http://<hub>:9200` (secondary Spoke MacBook), `--no-agent`, `--no-setup`.

### Manual Install from Source

```bash
git clone https://github.com/craiz99/vibedeck.git
cd vibedeck
pnpm install
pnpm build

# 1. Check your environment & hardware
pnpm vibedeck doctor

# 2. Wire Antigravity, Claude Code, and Codex hooks + MCP + Agent Skill
pnpm vibedeck setup

# 3. Preview immediately in your browser (works even without hardware plugged in)
pnpm vibedeck start --driver virtual
# Open http://127.0.0.1:4173

# 4. Drive your physical Stream Deck MK.2 directly over USB HID
# (Quit the official Elgato Stream Deck app first, or see docs for .sdPlugin coexistence)
pnpm vibedeck start
```

See the full **[Installation, Multi-MacBook & Usage Guide](docs/INSTALL_AND_USE.md)** for LaunchAgent auto-start, Elgato `.sdPlugin` coexistence, Tailscale Hub/Spoke setup, and writing custom agent workflows.

## Architecture

```text
packages/
├── core/           # Zod YAML config, DeckStateStore, SafetyRail classifier, DeckDriver interface
├── renderer/       # Crisp 72x72 SVG templates + @resvg/resvg-js cached PNG/RGB rasterizer
├── adapters/       # Antigravity, Claude Code, Codex quota pollers + hook normalizers + macOS focus
├── driver-hid/     # Direct USB HID driver (@elgato-stream-deck/node) with hot-plug reconnect
├── elgato-plugin/  # Optional Elgato .sdPlugin bridge (com.vibedeck.bridge.sdPlugin)
├── daemon/         # HTTP/WS hub (:9200), PermissionRequest hold queue, HoldController, Web UI server
├── mcp-server/     # Official @modelcontextprotocol/sdk stdio MCP server (6 agent tools)
├── web-ui/         # Live 5x3 Virtual Stream Deck mirror & visual config.yaml studio (:4173)
└── cli/            # `vibedeck` CLI (start, setup, doctor, hook, simulate, install-agent)
skills/
└── vibedeck-agent/ # Portable Agent Skill installed into Antigravity, Claude Code, and Codex
```

## Development & Tests

```bash
pnpm typecheck
pnpm build
pnpm test
```

## License

MIT
