#!/usr/bin/env bash
# Deploy main to the VPS. Usage: infra/deploy.sh [ssh host, default root@45.32.179.191]   (SSH_KEY=path)
# Refuses while a show is open. Nodes restart only when their own files changed.
set -euo pipefail
HOST="${1:-root@45.32.179.191}"
ssh -i "${SSH_KEY:-$HOME/.ssh/gbam_do}" "$HOST" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/gbam
OPEN=$(node -e 'const {DatabaseSync}=require("node:sqlite");console.log(new DatabaseSync("/opt/gbam/data/gbam.sqlite",{readOnly:true}).prepare("SELECT COUNT(*) n FROM shows WHERE status IN (\x27lobby\x27,\x27running\x27)").get().n)' 2>/dev/null)
[ "$OPEN" = 0 ] || { echo "$OPEN show(s) open: not deploying"; exit 1; }
bash infra/backup.sh </dev/null 2>/dev/null || echo "no backup script yet"
OLD=$(git rev-parse HEAD)
git fetch -q && git merge -q --ff-only origin/main && chown -R gbam:gbam /opt/gbam # never overwrites edits made on the server: it stops instead
changed() { ! git diff --quiet "$OLD" HEAD -- "$@"; }
sudo -u gbam npm ci --no-audit --no-fund </dev/null >/dev/null 2>&1
sudo -u gbam npm -w app run build </dev/null | tail -1
cp infra/systemd/gbam-* /etc/systemd/system/ && systemctl daemon-reload
systemctl enable -q --now gbam-ckb-proxy gbam-backup.timer
if changed server/src/ckbProxy.ts infra/systemd/gbam-ckb-proxy.service; then systemctl restart gbam-ckb-proxy; sleep 5; fi
if changed infra/fnn/hub.prod.yml infra/systemd/gbam-hub.service; then systemctl restart gbam-hub; sleep 5; fi
if changed infra/fnn/sponsor.prod.yml infra/systemd/gbam-sponsor.service; then systemctl restart gbam-sponsor; sleep 5; fi
systemctl restart gbam-server
for i in $(seq 1 30); do curl -fsS 127.0.0.1:8787/api/health 2>/dev/null | grep -q '"hubOk":true' && break; sleep 2; done
echo "$OLD -> $(git rev-parse HEAD)"
systemctl is-active gbam-ckb-proxy gbam-hub gbam-sponsor gbam-server
curl -fsS 127.0.0.1:8787/api/health; echo
REMOTE
