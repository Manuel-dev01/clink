#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 VPS for Clink! (testnet). Run as root:
#   APP_DOMAIN=clink.example.com HUB_DOMAIN=hub.example.com [EMAIL=you@example.com] bash infra/setup-vps.sh
# EMAIL is optional; without it certbot registers with no contact address.
# Prerequisites: DNS A records for both domains point at this VPS; the repo is at /opt/gbam.
# Keys: put the hub key at /opt/gbam/data/hub/ckb/key and the treasury key at
# /opt/gbam/.secrets/treasury.key yourself (scp, mode 600). This script never prints keys.
set -euo pipefail
: "${APP_DOMAIN:?}" "${HUB_DOMAIN:?}"
EMAIL="${EMAIL:-}"
FNN_VERSION=v0.10.1

# 2 GB swap: the app build bundles fiber-js (16 MB) and can exceed RAM on a 1–2 GB box.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update
apt-get install -y nginx certbot python3-certbot-nginx curl ca-certificates ufw
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

id gbam >/dev/null 2>&1 || useradd --system --home /opt/gbam --shell /usr/sbin/nologin gbam
mkdir -p /opt/gbam/bin /opt/gbam/data/hub/ckb /opt/gbam/.secrets /var/www/certbot

# fnn binary, pinned
if [ ! -x /opt/gbam/bin/fnn ]; then
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/fnn.tgz" "https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}/fnn_${FNN_VERSION}-x86_64-linux-portable.tar.gz"
  tar -xzf "$tmp/fnn.tgz" -C "$tmp"
  install -m 755 "$(find "$tmp" -name fnn -type f | head -1)" /opt/gbam/bin/fnn
  install -m 755 "$(find "$tmp" -name fnn-cli -type f | head -1)" /opt/gbam/bin/fnn-cli
  rm -rf "$tmp"
fi
/opt/gbam/bin/fnn --version

# fnn key password (fnn encrypts the key file with it on first start)
if [ ! -f /opt/gbam/.secrets/fnn.env ]; then
  echo "FIBER_SECRET_KEY_PASSWORD=$(head -c 24 /dev/urandom | base64 | tr -d '/+=')" > /opt/gbam/.secrets/fnn.env
fi
chmod 600 /opt/gbam/.secrets/*
chown -R gbam:gbam /opt/gbam

# Firewall: SSH, HTTP(S), and fnn P2P for native peers. RPC 8227 stays closed (bound to localhost anyway).
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 8228/tcp
ufw --force enable

# App build + server deps
cd /opt/gbam
sudo -u gbam npm ci --no-audit --no-fund
sudo -u gbam npm -w app run build

# nginx + TLS
sed -e "s/APP_DOMAIN/${APP_DOMAIN}/g" -e "s/HUB_DOMAIN/${HUB_DOMAIN}/g" infra/nginx/gbam.conf > /etc/nginx/sites-available/gbam.conf
ln -sf /etc/nginx/sites-available/gbam.conf /etc/nginx/sites-enabled/gbam.conf
rm -f /etc/nginx/sites-enabled/default
# First certificate: nginx must start without the 443 blocks, so get the cert in standalone mode.
systemctl stop nginx || true
if [ -n "$EMAIL" ]; then contact=(-m "$EMAIL"); else contact=(--register-unsafely-without-email); fi
if [ ! -d "/etc/letsencrypt/live/${APP_DOMAIN}" ]; then
  certbot certonly --standalone --non-interactive --agree-tos "${contact[@]}" -d "$APP_DOMAIN" -d "$HUB_DOMAIN"
fi
nginx -t
systemctl enable --now nginx

# services
cp infra/systemd/gbam-ckb-proxy.service infra/systemd/gbam-hub.service infra/systemd/gbam-server.service infra/systemd/gbam-backup.* /etc/systemd/system/
systemctl daemon-reload
systemctl enable gbam-ckb-proxy gbam-hub gbam-server gbam-backup.timer
echo
echo "Next:"
echo " 1. Copy the hub key to /opt/gbam/data/hub/ckb/key and the treasury key to /opt/gbam/.secrets/treasury.key (chmod 600, chown gbam)."
echo " 2. Create /opt/gbam/server/.env from server/.env.example with:"
echo "    HUB_PUBLIC_ADDR=/dns4/${HUB_DOMAIN}/tcp/443/wss/p2p/<hub peer id>   (npx tsx scripts/peer-id.ts once the hub runs)"
echo "    TREASURY_KEY_PATH=/opt/gbam/.secrets/treasury.key  DB_PATH=/opt/gbam/data/gbam.sqlite  HOST_TOKEN=<random>"
echo " 3. systemctl start gbam-hub gbam-server"
