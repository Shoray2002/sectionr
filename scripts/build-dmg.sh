#!/usr/bin/env bash
# Build the macOS app with its compiled Deno sidecar, bundle a DMG, verify the
# bundle and smoke-test the sidecar it contains. Usage: scripts/build-dmg.sh [--no-test]
#
# Signing: ad-hoc by default (APPLE_SIGNING_IDENTITY=-). Export a Developer ID
# identity to sign for distribution; without notarization, macOS quarantines a
# downloaded copy and the receiver must run `xattr -cr /Applications/sectionr.app`.
set -euo pipefail
cd "$(dirname "$0")/.."

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing $1 — $2" >&2; exit 1; }; }
need node "install Node 22 (https://nodejs.org)"
need npm "comes with Node"
need deno "brew install deno (the sidecar compiles with Deno)"
need cargo "install Rust via https://rustup.rs"
need codesign "install the Xcode Command Line Tools: xcode-select --install"
need hdiutil "macOS only"

[ -d node_modules ] || npm ci

if [ "${1:-}" != "--no-test" ]; then
  node --test ./*.test.js scripts/clean-svg.test.js
  deno run -A server/parallel-edges.test.js
  deno run -A server/mcp.test.js
fi

# tauri build runs beforeBuildCommand first: vite build + `deno compile` of the sidecar
mkdir -p src-tauri/binaries
export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
npm run tauri -- build --bundles app,dmg --ci

APP="$PWD/src-tauri/target/release/bundle/macos/sectionr.app"
SIDECAR="$APP/Contents/MacOS/sectionr-sidecar"
codesign --verify --deep --strict "$APP"
test -x "$SIDECAR"
test "$(lipo -archs "$SIDECAR")" = "$(uname -m)"

# The bundled sidecar must come up on its own, with WebGPU, outside the repo.
PORT=8799
( cd / && exec "$SIDECAR" $PORT >/tmp/sectionr-sidecar-smoke.log 2>&1 ) &
SIDECAR_PID=$!
trap 'kill $SIDECAR_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  curl -sf -m 1 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -sf -m 2 "http://127.0.0.1:$PORT/health" >/dev/null; then
  echo "bundled sidecar did not answer /health:" >&2; cat /tmp/sectionr-sidecar-smoke.log >&2; exit 1
fi
curl -sf -m 60 -X POST "http://127.0.0.1:$PORT/load" -H 'Content-Type: application/json' -d '{"path":"sphere:64"}' -o /dev/null
# the MCP endpoint ships inside the same binary; make sure it answers too
curl -sf -m 10 -X POST "http://127.0.0.1:$PORT/mcp" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | grep -q '"render"'
kill $SIDECAR_PID; wait $SIDECAR_PID 2>/dev/null || true

VERSION=$(node -p "require('./src-tauri/tauri.conf.json').version")
mkdir -p output
OUT="output/sectionr-$VERSION-$(uname -m).dmg"
cp src-tauri/target/release/bundle/dmg/*.dmg "$OUT"
echo
echo "built $OUT ($(du -h "$OUT" | cut -f1)), app at $APP"
[ "$APPLE_SIGNING_IDENTITY" = "-" ] && echo "ad-hoc signed: a downloaded copy needs  xattr -cr /Applications/sectionr.app  before first launch"
exit 0
