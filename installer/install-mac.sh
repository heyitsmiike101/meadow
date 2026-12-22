#!/bin/bash
# Installs Meadow for the current user into ~/Applications (no sudo). Safe to run again.
# Usage: install-mac.sh [path/to/Meadow.app]   default: build/bin/Meadow.app
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
src="${1:-$here/../build/bin/Meadow.app}"
dest="$HOME/Applications/Meadow.app"
id=io.github.heyitsmiike101.meadow
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

[ -x "$src/Contents/MacOS/Meadow" ] || { echo "Not found: $src (run scripts/build-mac.sh)" >&2; exit 1; }
if [ -e "$dest" ]; then
  found="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$dest/Contents/Info.plist" 2>/dev/null || true)"
  [ "$found" = "$id" ] || { echo "$dest is a different app; not replacing it." >&2; exit 1; }
  if pgrep -f "$dest/Contents/MacOS/Meadow" >/dev/null; then echo "Quit Meadow first." >&2; exit 1; fi
  rm -rf "$dest"
fi
mkdir -p "$HOME/Applications"
ditto "$src" "$dest"
codesign --force --deep --sign - "$dest"
"$lsregister" -f "$dest"

cat <<END
Meadow installed to $dest

To open .md files with it by default (only you can choose this):
  1. In Finder, select a .md file and choose File > Get Info (Cmd+I).
  2. Under "Open with", pick Meadow.
  3. Click "Change All..." and confirm.
END
