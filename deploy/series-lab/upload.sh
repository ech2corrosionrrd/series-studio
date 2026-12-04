#!/usr/bin/env bash
# From the PC (repo root): upload the current commit + scripts to the server and run the
# standalone staging deploy (phase3.sh).
#
#   [OPEN_ACCESS=1] [ENABLE_PAYMENTS=1] [ENABLE_TELEGRAM=1] [SERIES_ALLOWED_WALLETS=0x..,..] [SERIES_SPEND_CAP_USD=off|<usd>] [LAB_ENV_FILE=./.env] [SKIP_CADDY=1] \
#     bash deploy/series-lab/upload.sh [user@host]
#
# LAB_ENV_FILE (optional) is sent over ssh once and installed as /opt/series-lab/lab.env (chmod 600).
# Without it, put your secrets into /opt/series-lab/lab.env on the server yourself.
set -euo pipefail
umask 077
HOST="${1:-${SERIES_DEPLOY_HOST:?Pass user@host as arg 1 or set SERIES_DEPLOY_HOST}}"
REV=$(git rev-parse --short HEAD)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git archive --format=tar HEAD > "$TMP/src.tar"
mkdir -p "$TMP/rev" && echo "$REV" > "$TMP/rev/REVISION"
tar -rf "$TMP/src.tar" -C "$TMP/rev" REVISION
scp -q "$TMP/src.tar" "$HOST:/tmp/series-lab-src.tar"
scp -q deploy/series-lab/phase3.sh "$HOST:/tmp/series-lab-phase3.sh"
scp -q deploy/series-lab/phase3-rollback.sh "$HOST:/tmp/series-lab-phase3-rollback.sh"
scp -q deploy/series-lab/reset-staging.sh "$HOST:/tmp/series-lab-reset-staging.sh"
if [ -n "${LAB_ENV_FILE:-}" ]; then
  # Stream secrets directly to root-owned 0600 file without writing to /tmp.
  ssh "$HOST" 'umask 077; install -d -o root -g root -m 755 /opt/series-lab && install -o root -g root -m 600 /dev/stdin /opt/series-lab/lab.env' < "$LAB_ENV_FILE"
fi
# Forward the staging knobs safely quoted (ssh does not pass local environment variables).
printf -v REMOTE_CMD \
  'SERIES_ALLOWED_WALLETS=%q SERIES_SPEND_CAP_USD=%q OPEN_ACCESS=%q ENABLE_PAYMENTS=%q ENABLE_TELEGRAM=%q SKIP_CADDY=%q bash /tmp/series-lab-phase3.sh /tmp/series-lab-src.tar' \
  "${SERIES_ALLOWED_WALLETS:-}" \
  "${SERIES_SPEND_CAP_USD:-}" \
  "${OPEN_ACCESS:-0}" \
  "${ENABLE_PAYMENTS:-0}" \
  "${ENABLE_TELEGRAM:-0}" \
  "${SKIP_CADDY:-0}"
ssh "$HOST" "$REMOTE_CMD"
