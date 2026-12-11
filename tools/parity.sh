#!/bin/sh
# Run the same synthetic ride through engine/engine.js and the Monkey C port; the alerts must match.
# Needs the Connect IQ SDK and the simulator (it opens it if needed).
set -e
cd "$(dirname "$0")/.."
SDK="$(cat "$HOME/Library/Application Support/Garmin/ConnectIQ/current-sdk.cfg")"
KEY="${CIQ_KEY:-$HOME/.config/connectiq/developer_key.der}"
OUT="$(mktemp -d)"
node tools/parity.mjs | sed 's/–/-/g' > "$OUT/js.txt"
"$SDK/bin/monkeyc" -d edge1040 -f ciq/monkey.jungle -o "$OUT/test.prg" -y "$KEY" -l 0 --unit-test > /dev/null
pgrep -f ConnectIQ.app > /dev/null || { open "$SDK/bin/ConnectIQ.app"; sleep 6; }
"$SDK/bin/monkeydo" "$OUT/test.prg" edge1040 -t > "$OUT/raw.txt" 2>&1 || true
grep '^PARITY' "$OUT/raw.txt" | sed 's/^PARITY //; s/–/-/g' > "$OUT/mc.txt"
if diff "$OUT/js.txt" "$OUT/mc.txt"; then echo "parity: identical ($(wc -l < "$OUT/js.txt" | tr -d ' ') lines)"; else echo "parity: DIFFERENT"; exit 1; fi
