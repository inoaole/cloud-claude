#!/usr/bin/env bash
# One-time setup of the hub workspace (0.15.0): coding tasks run on the hub as a user without the
# GitHub token. Run on the hub as the service user (ubuntu). Safe to run again.
set -euo pipefail
cd /   # the worker cannot enter ~ubuntu (750); git as the worker fails in a folder it cannot stat
W=ccworker
MIRRORS=${CC_MIRROR_ROOT:-/srv/cc-mirrors}
WORK=${CC_WORK_ROOT:-/home/$W/work}

id "$W" >/dev/null 2>&1 || sudo adduser --disabled-password --gecos "" "$W"
sudo install -d -o "$(id -un)" -g "$(id -gn)" -m 755 "$MIRRORS"           # the hub's mirrors: the worker may read
sudo install -d -o "$W" -g "$W" -m 700 "$WORK"                              # the worker's task clones
sudo install -d -o "$W" -g "$W" -m 755 "/home/$W/.local" "/home/$W/.local/bin"
sudo install -o "$W" -g "$W" -m 755 "$HOME/.local/bin/agy" "/home/$W/.local/bin/agy"
# git refuses repos owned by another user unless the user's own global config allows it (-c is ignored).
sudo -n -u "$W" -H git config --global safe.directory '*'
sudo -n -u "$W" -H git config --global user.name "${CC_GIT_NAME:-cloud-claude}"
sudo -n -u "$W" -H git config --global user.email "${CC_GIT_EMAIL:-cloud-claude@users.noreply.github.com}"
# This headless host keeps agy's login in a file (no keyring). The hub's own agy gets this from .env;
# sudo resets the environment, so the worker gets it from its login profile (turns run `bash -lc`).
sudo -n -u "$W" -H bash -c 'grep -qx "export AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true" ~/.profile 2>/dev/null || echo "export AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true" >> ~/.profile'

# The worker must not reach the hub's secrets: not its files, not its environment.
chmod 750 "$HOME"
[ -f "$HOME/cloud-claude/.env" ] && chmod 600 "$HOME/cloud-claude/.env"
if sudo -n -u "$W" -H test -r "$HOME/cloud-claude/.env"; then echo "FAIL: the worker can read .env" >&2; exit 1; fi
if [ "$(HUB_GH_TOKEN=probe GITHUB_TOKEN=probe sudo -n -u "$W" -H env | grep -cE '^(HUB_GH_TOKEN|GITHUB_TOKEN)=' || true)" != 0 ]; then
  echo "FAIL: sudo passes the hub's environment to the worker (env_reset off?)" >&2; exit 1
fi

if [ "$(sudo -n -u "$W" -H bash -lc 'echo $AGY_CLI_FORCE_FILE_TOKEN_STORAGE')" != true ]; then
  echo "FAIL: the worker's login shell does not set AGY_CLI_FORCE_FILE_TOKEN_STORAGE" >&2; exit 1
fi

echo "workspace ready: user $W, mirrors $MIRRORS, work $WORK"
echo "next: log agy in once as the worker:  sudo -u $W -H bash -lc agy"
