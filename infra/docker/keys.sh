#!/usr/bin/env bash
# First run only: new testnet keys, and 10,000 testnet CKB from the faucet for each. Prints addresses, never keys.
set -euo pipefail
cd /clink
[ -f .local/docker-funded ] && { echo "keys: already set up"; exit 0; }
mkdir -p .local
[ -f .local/fnn-password ] || (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=' >.local/fnn-password)
[ -f .local/addresses ] || npx tsx scripts/keygen.ts hub treasury sponsor >.local/addresses
cat .local/addresses

funded() { # address: true once the claim is on-chain
  npx tsx scripts/balance.ts "$1" | grep -vqE ' 0(\.0+)? CKB in 0 cells'
}
while read -r name addr; do
  funded "$addr" || {
    echo "faucet: 10,000 CKB for ${name%:}"
    curl -fsS -X POST https://faucet-api.nervos.org/claim_events -H 'Content-Type: application/json' \
      -d "{\"claim_event\":{\"address_hash\":\"$addr\",\"amount\":\"10000\"}}" >/dev/null
  }
done <.local/addresses
while read -r name addr; do
  for i in $(seq 1 60); do
    funded "$addr" && { echo "${name%:} funded"; continue 2; }
    sleep 10
  done
  echo "No testnet CKB for ${name%:} after 10 minutes. Run up again, or fund $addr at https://faucet.nervos.org" >&2
  exit 1
done <.local/addresses
touch .local/docker-funded
