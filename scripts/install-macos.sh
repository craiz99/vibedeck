#!/usr/bin/env bash
set -euo pipefail

# VibeDeck one-command macOS installer
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/craiz99/vibedeck/main/scripts/install-macos.sh | bash
# Optional flags (pass via `bash -s -- ...`):
#   --no-setup         Skip wiring Antigravity/Claude/Codex hooks & MCP
#   --no-agent         Skip installing & loading the macOS LaunchAgent
#   --elgato-plugin    Symlink the optional Elgato .sdPlugin coexistence bridge
#   --hub-url <url>    Point hooks & MCP to a remote VibeDeck Hub MacBook
#   --dir <path>       Custom install directory (default: ~/.local/share/vibedeck)

REPO_URL="${VIBEDECK_REPO_URL:-https://github.com/craiz99/vibedeck.git}"
INSTALL_DIR="${VIBEDECK_DIR:-$HOME/.local/share/vibedeck}"
BIN_DIR="${VIBEDECK_BIN_DIR:-$HOME/.local/bin}"
RUN_SETUP=1
INSTALL_AGENT=1
LINK_ELGATO_PLUGIN=0
HUB_URL=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-setup) RUN_SETUP=0; shift ;;
    --no-agent) INSTALL_AGENT=0; shift ;;
    --elgato-plugin) LINK_ELGATO_PLUGIN=1; shift ;;
    --hub-url) HUB_URL="$2"; shift 2 ;;
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

log() { printf "\033[1;36m[vibedeck]\033[0m %s\n" "$*"; }
warn() { printf "\033[1;33m[vibedeck]\033[0m %s\n" "$*"; }
err() { printf "\033[1;31m[vibedeck]\033[0m %s\n" "$*" >&2; }

ensure_node_and_pnpm() {
  export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

  local node_major=0
  if command -v node >/dev/null 2>&1; then
    node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
  fi

  if [[ "$node_major" -lt 22 ]]; then
    if command -v brew >/dev/null 2>&1; then
      log "Node.js 22+ not found (detected v${node_major}). Installing node@22 via Homebrew..."
      brew install node@22
      local brew_node_bin
      brew_node_bin="$(brew --prefix node@22)/bin"
      export PATH="$brew_node_bin:$PATH"
    else
      err "Node.js 22+ is required. Install Homebrew (https://brew.sh) or Node.js 22+ and re-run."
      exit 1
    fi
  fi

  if ! command -v pnpm >/dev/null 2>&1; then
    log "Enabling pnpm via Corepack..."
    corepack enable >/dev/null 2>&1 || npm install -g pnpm
    corepack prepare pnpm@latest --activate >/dev/null 2>&1 || true
  fi

  log "Using Node $(node -v) and pnpm $(pnpm -v)"
}

ensure_node_and_pnpm

if [[ -d "$INSTALL_DIR/.git" ]]; then
  log "Updating existing VibeDeck checkout in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  log "Cloning VibeDeck into $INSTALL_DIR..."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

log "Installing dependencies and building VibeDeck..."
(
  cd "$INSTALL_DIR"
  pnpm install --no-frozen-lockfile
  pnpm build
)

# Install global `vibedeck` wrapper on PATH
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/vibedeck" <<EOF
#!/usr/bin/env bash
exec "$(command -v node)" "$INSTALL_DIR/packages/cli/dist/index.js" "\$@"
EOF
chmod +x "$BIN_DIR/vibedeck"
log "Installed CLI command: $BIN_DIR/vibedeck"

if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  warn "Add $BIN_DIR to your shell PATH (e.g. ~/.zshrc): export PATH=\"\$HOME/.local/bin:\$PATH\""
fi

if [[ "$LINK_ELGATO_PLUGIN" -eq 1 ]]; then
  ELGATO_PLUGINS_DIR="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins"
  mkdir -p "$ELGATO_PLUGINS_DIR"
  ln -sfn \
    "$INSTALL_DIR/packages/elgato-plugin/com.vibedeck.bridge.sdPlugin" \
    "$ELGATO_PLUGINS_DIR/com.vibedeck.bridge.sdPlugin"
  log "Linked Elgato .sdPlugin bridge into $ELGATO_PLUGINS_DIR"
fi

if [[ "$RUN_SETUP" -eq 1 ]]; then
  log "Wiring Antigravity, Claude Code, and Codex hooks, MCP, and Agent Skill..."
  if [[ -n "$HUB_URL" ]]; then
    "$BIN_DIR/vibedeck" setup --hub-url "$HUB_URL"
  else
    "$BIN_DIR/vibedeck" setup
  fi
fi

if [[ "$INSTALL_AGENT" -eq 1 && "$(uname -s)" == "Darwin" ]]; then
  log "Installing macOS LaunchAgent (auto-starts VibeDeck on login)..."
  "$BIN_DIR/vibedeck" install-agent
fi

log "Running health check..."
"$BIN_DIR/vibedeck" doctor || true

cat <<EOF

✓ VibeDeck is installed!

Next steps:
  • Open the live Web Mirror & Config Studio:  http://127.0.0.1:4173
  • Restart Antigravity / Claude Code / Codex so the new MCP server loads.
  • In OpenAI Codex, run /hooks once to review and trust the VibeDeck hooks.
  • For Direct USB HID mode, quit the official Elgato Stream Deck app first:
      osascript -e 'quit app "Elgato Stream Deck"'
  • Simulate events anytime to verify your deck:
      $BIN_DIR/vibedeck simulate quotas
      $BIN_DIR/vibedeck simulate perm-risky
EOF
