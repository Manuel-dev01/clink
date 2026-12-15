#!/usr/bin/env bash
# First run only: separate cells for the hub (one per channel it opens at the same time), then the
# sponsor's 3,000 CKB channel to the hub, which holds the prize pools.
set -euo pipefail
cd /clink
rpc() { npx tsx scripts/rpc.ts "$@"; }
for port in 8227 8237; do
  for i in $(seq 1 60); do rpc --port $port node_info >/dev/null 2>&1 && break; sleep 2; done
done
HUB=$(rpc node_info | sed -n 's/.*"pubkey": "\(.*\)".*/\1/p' | head -1)
channels() { rpc --port 8237 list_channels '{}'; }
ready() { channels | grep '"ChannelReady"' >/dev/null; }

if [ ! -f .local/docker-cells ]; then
  npx tsx scripts/split-cells.ts "$(sed -n 's/^hub: //p' .local/addresses)" 8 450
  touch .local/docker-cells
fi
rpc --port 8237 connect_peer "{\"address\":\"/ip4/127.0.0.1/tcp/8228/p2p/$(npx tsx scripts/peer-id.ts "$HUB")\"}" >/dev/null || true
sleep 3
if ! channels | grep '"channel_id"' >/dev/null; then
  rpc --port 8237 open_channel "{\"pubkey\":\"$HUB\",\"funding_amount\":\"0x45d964b800\",\"public\":false}"
fi
for i in $(seq 1 60); do
  ready && { echo "sponsor channel ready"; exit 0; }
  sleep 5
done
echo "The sponsor's channel isn't ready after 5 minutes. Run up again, and check the hub and sponsor logs." >&2
exit 1
