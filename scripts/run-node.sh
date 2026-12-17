#!/usr/bin/env bash
# Run a local fnn v0.10.1 node (testnet). Usage: scripts/run-node.sh hub|sponsor
# Data lives in .local/nodes/<name> (gitignored). Logs go to .local/nodes/<name>/fnn.log.
set -euo pipefail
NAME="${1:?hub|sponsor}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export FIBER_SECRET_KEY_PASSWORD="$(cat "$ROOT/.local/fnn-password")"
export RUST_LOG="${RUST_LOG:-info}"
FNN="$ROOT/.local/bin/fnn"; [ -x "$FNN.exe" ] && FNN="$FNN.exe" # Windows build name
exec "$FNN" -c "$ROOT/infra/fnn/$NAME.local.yml" -d "$ROOT/.local/nodes/$NAME" >>"$ROOT/.local/nodes/$NAME/fnn.log" 2>&1
