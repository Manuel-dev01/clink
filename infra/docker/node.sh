#!/usr/bin/env bash
# Run fnn: node.sh hub|sponsor. Same config as scripts/run-node.sh, except that the hub's browser port
# listens on all of the container's interfaces so Docker can publish it. The RPC stays on 127.0.0.1.
set -euo pipefail
cd /clink
NAME="${1:?hub|sponsor}"
CFG="/tmp/$NAME.yml"
sed 's#/ip4/127.0.0.1/tcp/8229/ws#/ip4/0.0.0.0/tcp/8229/ws#' "infra/fnn/$NAME.local.yml" >"$CFG"
export FIBER_SECRET_KEY_PASSWORD RUST_LOG="${RUST_LOG:-info,fnn::watchtower=warn}"
export CKB_NODE_RPC_URL="http://127.0.0.1:8115" # the ckb-proxy service
until (exec 3<>/dev/tcp/127.0.0.1/8115) 2>/dev/null; do sleep 1; done
FIBER_SECRET_KEY_PASSWORD="$(cat .local/fnn-password)"
exec fnn -c "$CFG" -d ".local/nodes/$NAME"
