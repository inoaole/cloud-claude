#!/usr/bin/env bash
# One-line hub deploy, run from the repo root on the Mac:  ./deploy/deploy.sh
#
# Ships the COMMITTED tree (refuses a dirty one), so what runs on the hub is a commit you can name.
#   1. tests + production build here
#   2. on the hub: back up code/.env (tar) and the SQLite db (sqlite3 .backup)
#   3. copy hub/, shared/, deploy/, VERSION; the frontend goes to a NEW release folder
#   4. npm install only when the lockfile changed; refresh the systemd unit only when it changed
#   5. point PWA_DIR at the new release (the hub serves the app from PWA_DIR, not frontend/dist)
#   6. restart, then verify /healthz reports this version AND the served index.html is this build
#   7. any failure after step 3 restores the backup and the previous PWA_DIR, then restarts
#
# Env: DEPLOY_HOST (ssh alias, default "hub"), SKIP_TESTS=1 (CI already ran them),
#      EXPECTED_VERSION (override, only to exercise the rollback path).
set -euo pipefail

HOST=${DEPLOY_HOST:-hub}
APP=/home/ubuntu/cloud-claude
cd "$(git rev-parse --show-toplevel)"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\n!! %s\n' "$*" >&2; exit 1; }

[ -z "$(git status --porcelain --untracked-files=no)" ] || die "uncommitted changes: commit or stash first"
SHA=$(git rev-parse --short HEAD)
VERSION=$(tr -d '[:space:]' < VERSION)
PKG_VERSION=$(node -p "require('./hub/package.json').version")
[ "$VERSION" = "$PKG_VERSION" ] || die "VERSION ($VERSION) and hub/package.json ($PKG_VERSION) disagree"
EXPECTED=${EXPECTED_VERSION:-$VERSION}
STAMP=$(date +%Y%m%d-%H%M%S)
REL=release-$STAMP-$SHA

if [ "${SKIP_TESTS:-}" != 1 ]; then
  say "tests"
  (cd hub && npm test >/dev/null 2>&1) || die "hub tests failed"
  (cd collector && npm test >/dev/null 2>&1) || die "collector tests failed"
  (cd shared && node --test >/dev/null 2>&1) || die "shared tests failed"
  (cd frontend && npm test >/dev/null 2>&1) || die "frontend tests failed"
fi
say "build $SHA ($VERSION)"
(cd frontend && npm run build >/dev/null 2>&1) || die "frontend build failed"
BUNDLE=$(grep -oE 'assets/index-[^"]+\.js' frontend/dist/index.html | head -1)
[ -n "$BUNDLE" ] || die "no index bundle in frontend/dist/index.html"

say "backup on $HOST"
PREV_PWA=$(ssh "$HOST" "grep -E '^PWA_DIR=' $APP/.env | cut -d= -f2-")
LOCK_BEFORE=$(ssh "$HOST" "sha256sum $APP/hub/package-lock.json | cut -d' ' -f1")
ssh "$HOST" "set -e; mkdir -p ~/cc-backups; cd ~
  tar czf cc-backups/code-$STAMP.tgz --exclude=cloud-claude/hub/node_modules --exclude=cloud-claude/data \
    --exclude=cloud-claude/frontend --exclude=cloud-claude/pwa cloud-claude
  sqlite3 $APP/data/timeline.db \".backup cc-backups/timeline-$STAMP.db\"
  ls -1t cc-backups/code-*.tgz | tail -n +6 | xargs -r rm --
  ls -1t cc-backups/timeline-*.db | tail -n +4 | xargs -r rm --"
echo "backup: ~/cc-backups/code-$STAMP.tgz, ~/cc-backups/timeline-$STAMP.db; previous PWA_DIR: $PREV_PWA"

rollback() {
  printf '\n!! deploy failed — rolling back to the backup and %s\n' "$PREV_PWA" >&2
  ssh "$HOST" "set -e; cd ~ && tar xzf cc-backups/code-$STAMP.tgz
    [ \"\$(sha256sum $APP/hub/package-lock.json | cut -d' ' -f1)\" = '$LOCK_BEFORE' ] || (cd $APP/hub && npm install --omit=dev --no-audit --no-fund >/dev/null)
    sudo systemctl restart cloud-claude-hub; sleep 3; curl -s localhost:8787/healthz" >&2 || true
  printf '\n!! rolled back. The new release folder %s is left in place for a look.\n' "$REL" >&2
  exit 1
}

trap rollback ERR  # from the first file copied on: any failure restores the backup
say "copy"
rsync -az --delete --exclude='*.bak*' hub/src/ "$HOST:$APP/hub/src/"
rsync -az hub/package.json hub/package-lock.json "$HOST:$APP/hub/"
rsync -az --delete --exclude=node_modules shared/ "$HOST:$APP/shared/"
rsync -az deploy/ "$HOST:$APP/deploy/"
rsync -az VERSION .env.example "$HOST:$APP/"
rsync -az frontend/dist/ "$HOST:$APP/frontend/releases/$REL/"

say "install, switch, restart"
ssh "$HOST" "set -e; cd $APP
  if [ \"\$(sha256sum hub/package-lock.json | cut -d' ' -f1)\" != '$LOCK_BEFORE' ]; then
    echo 'lockfile changed: npm install'; (cd hub && npm install --omit=dev --no-audit --no-fund >/dev/null)
  fi
  if ! cmp -s deploy/cloud-claude-hub.service /etc/systemd/system/cloud-claude-hub.service; then
    echo 'service unit changed: reloading'; sudo cp deploy/cloud-claude-hub.service /etc/systemd/system/ && sudo systemctl daemon-reload
  fi
  sed -i 's#^PWA_DIR=.*#PWA_DIR=$APP/frontend/releases/$REL#' .env
  grep -q '^PWA_DIR=$APP/frontend/releases/$REL\$' .env
  sudo systemctl restart cloud-claude-hub"

say "verify"
ok=
for _ in $(seq 1 15); do
  HEALTH=$(ssh "$HOST" "curl -s -m 3 localhost:8787/healthz" || true)
  case "$HEALTH" in *"\"version\":\"$EXPECTED\""*) ok=1; break ;; esac
  sleep 2
done
[ -n "$ok" ] || { echo "healthz: ${HEALTH:-no answer}, expected version $EXPECTED" >&2; false; }
SERVED=$(ssh "$HOST" "curl -s -m 3 localhost:8787/ | grep -oE 'assets/index-[^\"]+\.js' | head -1")
[ "$SERVED" = "$BUNDLE" ] || { echo "served $SERVED, built $BUNDLE" >&2; false; }
trap - ERR

ssh "$HOST" "cd $APP/frontend/releases && ls -1dt release-* | tail -n +4 | xargs -r rm -rf --" || true
say "deployed $SHA ($VERSION) — release $REL"
