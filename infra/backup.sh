#!/usr/bin/env bash
# Daily backup on the VPS: the show database and the keys, 14 copies kept. Run by gbam-backup.timer.
# The fnn channel stores are left out on purpose: restarting a node from an OLD channel state can lose
# the channel's funds. To recover without a store, the keys give back what is on-chain.
set -euo pipefail
umask 077
OUT=/root/backups
mkdir -p "$OUT"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
node -e 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync("/opt/gbam/data/gbam.sqlite").exec(`VACUUM INTO \x27${process.argv[1]}/gbam.sqlite\x27`)' "$T" 2>/dev/null
node -e 'const {DatabaseSync}=require("node:sqlite");const r=new DatabaseSync(process.argv[1]+"/gbam.sqlite",{readOnly:true}).prepare("PRAGMA integrity_check").get();if(r.integrity_check!=="ok")throw new Error("bad copy")' "$T" 2>/dev/null
mkdir -p "$T/keys"
cp /opt/gbam/server/.env "$T/keys/server.env"
cp /opt/gbam/.secrets/* "$T/keys/"
for n in hub sponsor; do if [ -f /opt/gbam/data/$n/ckb/key ]; then cp /opt/gbam/data/$n/ckb/key "$T/keys/$n.key"; fi; done
tar -czf "$OUT/clink-$(date -u +%Y%m%d-%H%M).tgz" -C "$T" .
ls -1t "$OUT"/clink-*.tgz | tail -n +15 | xargs -r rm --
echo "backup ok: $(ls -1t "$OUT"/clink-*.tgz | head -1)"
