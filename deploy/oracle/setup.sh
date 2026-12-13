#!/usr/bin/env bash
# Papertrail on an Ubuntu VM (Oracle Cloud Always Free, AWS EC2, ...), in one command.
#
#   bash setup.sh
#
# Run it as the default `ubuntu` user (it uses sudo). Safe to re-run: re-running
# pulls the latest code, rebuilds and restarts, and keeps your data and .env.
#
# What it does:
#   1. installs Node.js 22, git, build tools and Caddy (HTTPS reverse proxy)
#   2. adds swap on small VMs so the Next.js build doesn't run out of memory
#   3. opens ports 80/443 in the VM's own firewall (Oracle images block them;
#      harmless elsewhere)
#   4. clones/updates the repo, asks once for your Groq and Gemini keys, writes .env
#   5. builds the web app and runs it as a systemd service (restarts on reboot)
#   6. serves it over HTTPS at https://<your-ip-with-dashes>.sslip.io, or at
#      DOMAIN=your.domain if you set one (its DNS must point at this VM)
#
# Why this shape: Papertrail keeps accounts, files and the search index in
# SQLite on local disk and processes uploads in the background, so it needs one
# long-running server with a persistent disk, not serverless functions.
set -euo pipefail

# Everything runs inside main(), so bash parses the whole file before the
# script updates the repo it lives in (re-runs replace this very file).
main() {

REPO_URL="${REPO_URL:-https://github.com/priyanshsen19/Papertrail.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-$HOME/papertrail}"
DATA_DIR="${DATA_DIR:-/var/lib/papertrail}"
APP_USER="$(id -un)"

say() { printf '\n\033[1;36m› %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
apt_install() { sudo DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"; }

[ "$(id -u)" -ne 0 ] || die "Run this as your normal user (ubuntu), not root. It uses sudo where needed."
command -v apt-get >/dev/null || die "This script expects an Ubuntu VM (apt-get not found)."

# --- 1. Packages --------------------------------------------------------------
say "Installing system packages"
sudo apt-get update -y
apt_install ca-certificates curl gnupg git build-essential python3 \
  debian-keyring debian-archive-keyring apt-transport-https iptables-persistent

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  say "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  apt_install nodejs
fi
echo "Node $(node -v), npm $(npm -v)"

if ! command -v caddy >/dev/null; then
  say "Installing Caddy"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  apt_install caddy
fi

# --- 2. Swap (the 1 GB micro VM can't build Next.js without it) ----------------
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 3000 ] && ! swapon --show | grep -q /swapfile; then
  say "Adding 2 GB swap (this VM has ${mem_mb} MB of memory)"
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# --- 3. VM firewall ------------------------------------------------------------
# Oracle's Ubuntu images ship iptables rules that reject everything but SSH.
# (You must ALSO allow 80/443 in the subnet's security list in the console.)
say "Opening ports 80 and 443 in the VM firewall"
for port in 443 80; do
  if ! sudo iptables -C INPUT -p tcp --dport "$port" -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null; then
    sudo iptables -I INPUT 1 -p tcp --dport "$port" -m conntrack --ctstate NEW -j ACCEPT
  fi
done
sudo netfilter-persistent save >/dev/null

# --- 4. Code and configuration ----------------------------------------------
if [ -d "$APP_DIR/.git" ]; then
  say "Updating the code in $APP_DIR"
  git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
  git -C "$APP_DIR" checkout -q -B "$BRANCH" FETCH_HEAD
else
  say "Cloning $REPO_URL into $APP_DIR"
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

sudo mkdir -p "$DATA_DIR"
sudo chown "$APP_USER:$APP_USER" "$DATA_DIR"
sudo chmod 700 "$DATA_DIR"

[ -f .env ] || cp .env.example .env
chmod 600 .env
set_env() { # set_env KEY VALUE: replace the KEY= line, or append it
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" 'BEGIN{done=0} $0 ~ "^"k"=" {print k"="v; done=1; next} {print} END{if(!done) print k"="v}' .env >"$tmp"
  cat "$tmp" >.env && rm -f "$tmp"
}

# Ask once for each provider key that isn't set yet (hidden input; Enter skips).
# With both, Groq answers first and Gemini takes over when Groq is unavailable.
ask_key() { # ask_key NAME "where to get it"
  local name="$1" hint="$2" value
  if grep -qE "^$name=.+" .env; then return; fi
  value="${!name:-}"
  if [ -z "$value" ]; then
    say "Paste your $name ($hint). Input is hidden; press Enter to skip"
    read -r -s -p "$name: " value; echo
  fi
  [ -z "$value" ] || set_env "$name" "$value"
}
if ! grep -qE '^ANTHROPIC_API_KEY=.+' .env; then
  ask_key GROQ_API_KEY "console.groq.com/keys"
  ask_key GEMINI_API_KEY "aistudio.google.com/apikey"
fi

if [ -z "${DOMAIN:-}" ]; then
  public_ip="$(curl -fsS4 https://api.ipify.org || true)"
  [ -n "$public_ip" ] || die "Couldn't find this VM's public IP. Re-run with DOMAIN=your.domain bash setup.sh"
  DOMAIN="${public_ip//./-}.sslip.io"
fi
set_env DATA_DIR "$DATA_DIR"
set_env COOKIE_SECURE true
set_env WEB_PORT 3000
set_env WEB_HOST 127.0.0.1
# Reset links and the Google sign-in return address are built from this.
set_env PUBLIC_URL "https://$DOMAIN"

# --- 5. Build and run as a service -----------------------------------------------
say "Installing dependencies"
npm ci --no-audit --no-fund
say "Building the web app (a few minutes on a small VM)"
NEXT_TELEMETRY_DISABLED=1 npm run build --workspace @papertrail/web

say "Installing the papertrail service"
sudo tee /etc/systemd/system/papertrail.service >/dev/null <<EOF
[Unit]
Description=Papertrail (Next.js web + Express API)
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
ExecStart=$(command -v node) scripts/start.mjs --no-build
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable papertrail >/dev/null
sudo systemctl restart papertrail

# --- 6. HTTPS ------------------------------------------------------------------
say "Configuring Caddy for https://$DOMAIN"
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl reload caddy 2>/dev/null || sudo systemctl restart caddy

say "Waiting for the app to start"
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then break; fi
  sleep 2
done
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  echo "App is running locally: $(curl -fsS http://127.0.0.1:3000/api/health)"
else
  echo "The app didn't answer yet. Check the logs:  journalctl -u papertrail -n 100 --no-pager"
fi

cat <<EOF

────────────────────────────────────────────────────────────
  Papertrail should now be live at:  https://$DOMAIN

  The HTTPS certificate is issued on the first visit and can take a
  minute. If the page doesn't load, check that ports 80 and 443 are
  open to the internet: the subnet's security list on Oracle, the
  instance's security group on AWS.

  Logs:      journalctl -u papertrail -f
  Restart:   sudo systemctl restart papertrail
  Update:    bash $APP_DIR/deploy/oracle/setup.sh
  Data:      $DATA_DIR   (keys in $APP_DIR/.env)
────────────────────────────────────────────────────────────
EOF
}

main "$@"
