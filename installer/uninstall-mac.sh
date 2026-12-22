#!/bin/bash
# Removes ~/Applications/Meadow.app. Documents, preferences and recovery copies are kept.
set -eu
dest="$HOME/Applications/Meadow.app"
id=io.github.heyitsmiike101.meadow
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

[ -e "$dest" ] || { echo "Meadow is not installed."; exit 0; }
found="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$dest/Contents/Info.plist" 2>/dev/null || true)"
[ "$found" = "$id" ] || { echo "$dest is a different app; not removing it." >&2; exit 1; }
if pgrep -f "$dest/Contents/MacOS/Meadow" >/dev/null; then echo "Quit Meadow first." >&2; exit 1; fi
"$lsregister" -u "$dest"
rm -rf "$dest"
echo "Meadow removed. Kept: ~/Library/Application Support/Meadow (delete it if you like)."
