#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="${VIBEDECK_DIR:-$HOME/.local/share/vibedeck}"
BIN_PATH="${VIBEDECK_BIN_DIR:-$HOME/.local/bin}/vibedeck"
ELGATO_LINK="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.vibedeck.bridge.sdPlugin"

if [[ -x "$BIN_PATH" ]]; then
  "$BIN_PATH" uninstall-agent || true
  rm -f "$BIN_PATH"
fi

if [[ -L "$ELGATO_LINK" ]]; then
  rm -f "$ELGATO_LINK"
fi

if [[ -d "$INSTALL_DIR" ]]; then
  rm -rf "$INSTALL_DIR"
fi

echo "✓ Removed VibeDeck binary, LaunchAgent, and $INSTALL_DIR."
echo "Note: ~/.config/vibedeck/config.yaml and *.vibedeck.bak backups were preserved."
