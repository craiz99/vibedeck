#!/usr/bin/env bash
set -euo pipefail

# Builds a self-contained macOS .pkg installer bundling Node.js 22 + compiled VibeDeck.
# Must be run on macOS (or GitHub Actions macos-15 / macos-15-intel runner).
#
# Usage:
#   ./scripts/build-macos-pkg.sh [version] [arch]
# Example:
#   ./scripts/build-macos-pkg.sh 0.1.0 arm64

VERSION="${1:-0.1.0}"
VERSION="${VERSION#v}"
ARCH="${2:-$(uname -m)}"
case "$ARCH" in
  arm64|aarch64) ARCH="arm64"; NODE_ARCH="arm64" ;;
  x86_64|x64)    ARCH="x64";   NODE_ARCH="x64" ;;
  *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
esac

NODE_VERSION="${VIBEDECK_NODE_VERSION:-22.14.0}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/vibedeck-pkg.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

PAYLOAD_ROOT="$WORK_DIR/root"
APP_DIR="$PAYLOAD_ROOT/Library/Application Support/VibeDeck/app"
RUNTIME_DIR="$PAYLOAD_ROOT/Library/Application Support/VibeDeck/runtime"
BIN_DIR="$PAYLOAD_ROOT/usr/local/bin"
SCRIPTS_DIR="$WORK_DIR/scripts"
OUT_DIR="$REPO_ROOT/dist-pkg"

mkdir -p "$APP_DIR" "$RUNTIME_DIR/bin" "$BIN_DIR" "$SCRIPTS_DIR" "$OUT_DIR"

echo "==> Building workspace packages..."
(
  cd "$REPO_ROOT"
  pnpm install --no-frozen-lockfile
  pnpm build
)

echo "==> Downloading standalone Node.js v${NODE_VERSION} (darwin-${NODE_ARCH})..."
NODE_TARBALL="node-v${NODE_VERSION}-darwin-${NODE_ARCH}.tar.gz"
curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TARBALL}" -o "$WORK_DIR/$NODE_TARBALL"
tar -xzf "$WORK_DIR/$NODE_TARBALL" -C "$WORK_DIR"
cp "$WORK_DIR/node-v${NODE_VERSION}-darwin-${NODE_ARCH}/bin/node" "$RUNTIME_DIR/bin/node"
chmod +x "$RUNTIME_DIR/bin/node"

echo "==> Staging production VibeDeck payload..."
cp "$REPO_ROOT/package.json" "$REPO_ROOT/pnpm-workspace.yaml" "$REPO_ROOT/pnpm-lock.yaml" "$APP_DIR/"
cp -R "$REPO_ROOT/skills" "$APP_DIR/skills"

for pkg_path in "$REPO_ROOT"/packages/*; do
  pkg_name="$(basename "$pkg_path")"
  mkdir -p "$APP_DIR/packages/$pkg_name"
  cp "$pkg_path/package.json" "$APP_DIR/packages/$pkg_name/"
  if [[ -d "$pkg_path/dist" ]]; then
    cp -R "$pkg_path/dist" "$APP_DIR/packages/$pkg_name/dist"
  fi
  if [[ -f "$pkg_path/index.html" ]]; then
    cp "$pkg_path/index.html" "$APP_DIR/packages/$pkg_name/index.html"
  fi
  if [[ -d "$pkg_path/com.vibedeck.bridge.sdPlugin" ]]; then
    cp -R "$pkg_path/com.vibedeck.bridge.sdPlugin" "$APP_DIR/packages/$pkg_name/"
  fi
done

echo "==> Installing production node_modules inside staged payload..."
(
  cd "$APP_DIR"
  pnpm install --prod --no-frozen-lockfile
)

echo "==> Writing /usr/local/bin/vibedeck wrapper..."
cat > "$BIN_DIR/vibedeck" <<'EOF'
#!/usr/bin/env bash
export VIBEDECK_NODE_BIN="/Library/Application Support/VibeDeck/runtime/bin/node"
exec "$VIBEDECK_NODE_BIN" "/Library/Application Support/VibeDeck/app/packages/cli/dist/index.js" "$@"
EOF
chmod 755 "$BIN_DIR/vibedeck"

cp "$REPO_ROOT/packaging/macos/postinstall" "$SCRIPTS_DIR/postinstall"
chmod 755 "$SCRIPTS_DIR/postinstall"

COMPONENT_PKG="$WORK_DIR/VibeDeck-component.pkg"
FINAL_PKG="$OUT_DIR/VibeDeck-v${VERSION}-macos-${ARCH}.pkg"

echo "==> Building component package with pkgbuild..."
pkgbuild \
  --root "$PAYLOAD_ROOT" \
  --scripts "$SCRIPTS_DIR" \
  --identifier "com.vibedeck.pkg" \
  --version "$VERSION" \
  --install-location "/" \
  "$COMPONENT_PKG"

echo "==> Wrapping final installer with productbuild..."
productbuild \
  --package "$COMPONENT_PKG" \
  --identifier "com.vibedeck.installer" \
  --version "$VERSION" \
  "$FINAL_PKG"

if [[ -n "${APPLE_INSTALLER_IDENTITY:-}" ]]; then
  echo "==> Signing installer with Developer ID Installer certificate..."
  SIGNED_PKG="$OUT_DIR/VibeDeck-v${VERSION}-macos-${ARCH}-signed.pkg"
  productsign --sign "$APPLE_INSTALLER_IDENTITY" "$FINAL_PKG" "$SIGNED_PKG"
  mv "$SIGNED_PKG" "$FINAL_PKG"
fi

shasum -a 256 "$FINAL_PKG" > "${FINAL_PKG}.sha256"
echo "✓ Built macOS installer: $FINAL_PKG"
