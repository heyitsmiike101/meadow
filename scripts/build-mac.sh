#!/bin/bash
# Builds build/bin/Meadow.app (Apple silicon; --universal adds Intel).
# Needs go, node and npm on PATH, and the Xcode command line tools.
set -eu
cd "$(dirname "$0")/.."
platform=darwin/arm64
case "${1:-}" in
  "") ;;
  --universal) platform=darwin/universal ;;
  *) echo "usage: build-mac.sh [--universal]" >&2; exit 2 ;;
esac
for tool in go node npm codesign; do
  command -v "$tool" >/dev/null || { echo "$tool not found on PATH" >&2; exit 1; }
done

(cd frontend && { [ -d node_modules ] || npm ci; } && node build.mjs)

# No inlining: a smaller binary, and the Go side only moves files about.
export GOFLAGS="-gcflags=all=-l"
# Go 1.27 needs macOS 13; say so to the C compiler too.
export CGO_CFLAGS="-O2 -mmacosx-version-min=13.0"
export CGO_LDFLAGS="-mmacosx-version-min=13.0"
go run github.com/wailsapp/wails/v2/cmd/wails@v2.17.4 build -s -skipbindings -m -trimpath -platform "$platform"

# Ad-hoc signature: enough to run on the machine that built it.
codesign --force --deep --sign - build/bin/Meadow.app
du -sh build/bin/Meadow.app
ls -l build/bin/Meadow.app/Contents/MacOS/Meadow
