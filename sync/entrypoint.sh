#!/bin/sh
# Keeps /vault in step with Obsidian Sync.
#   serve    keep syncing, and let the web app connect Obsidian (server.mjs; used in the cluster)
#   install  only install Obsidian Headless
#   setup    log in and connect the vault (asks for passwords; needs a terminal)
#   once     sync one time and stop
#   run      keep syncing (default)
#   check    does the vault match what was synced? changes nothing
#   status   show the configuration
#   logout   end the login and forget it
set -eu

export VAULT_DIR="${VAULT_DIR:-/vault}" STATE_DIR="${STATE_DIR:-/state}"
MODE=${SYNC_MODE:-pull-only}
HERE=$(cd "$(dirname "$0")" && pwd)

# gate.mjs sees everything that would leave for Obsidian Sync. It lets nothing out until `sync_vault`
# says otherwise.
export NODE_OPTIONS="--import=$HERE/gate.mjs"
unset SYNC_GATE

case "$MODE" in
pull-only | mirror-remote | bidirectional) ;;
*)
	echo "SYNC_MODE must be pull-only, mirror-remote or bidirectional." >&2
	exit 1
	;;
esac

# Obsidian Headless defaults to two-way sync, so the mode is set and read back before every sync.
# If that fails, nothing runs. On a conflict both versions are kept: merging can drop one of them.
apply_mode() {
	# lost+found belongs to the disk that holds the vault
	ob sync-config --path "$VAULT_DIR" --mode "$1" --conflict-strategy conflict \
		--excluded-folders lost+found >/dev/null
	settings=$(ob sync-config --path "$VAULT_DIR")
	echo "$settings" | grep -qE "Sync mode: +$1\$" &&
		echo "$settings" | grep -qE "Conflict strategy: +conflict\$" || {
		echo "Could not confirm sync mode $1. Not syncing." >&2
		exit 1
	}
	echo "Sync mode confirmed: $1"
}

# Two-way sync starts with a download only: it brings the vault up to date and repairs files that
# were cut off by a crash, which a two-way sync would send to the other devices.
sync_vault() {
	node "$HERE/guard.mjs" wait
	if [ "$MODE" = bidirectional ]; then
		apply_mode pull-only
		node "$HERE/guard.mjs" check --before-download
		node "$HERE/guard.mjs" backup
		node "$HERE/guard.mjs" keep
		ob sync --path "$VAULT_DIR" &
		download=$!
		trap 'kill "$download"; wait "$download"; exit 143' TERM INT
		wait "$download"
		trap - TERM INT
		node "$HERE/guard.mjs" restore
		node "$HERE/guard.mjs" check
		export SYNC_GATE=inbox
	fi
	apply_mode "$MODE"
	exec ob sync --path "$VAULT_DIR" "$@"
}

# server.mjs runs this script again for each step.
if [ "${1:-run}" = serve ]; then
	unset NODE_OPTIONS
	exec node "$HERE/server.mjs"
fi

# Install the locked version once; again only when the lockfile changes.
PROGRAM=$STATE_DIR/program
if ! cmp -s "$HERE/pnpm-lock.yaml" "$PROGRAM/installed.yaml"; then
	echo "Installing Obsidian Headless..."
	mkdir -p "$PROGRAM"
	cp "$HERE/package.json" "$HERE/pnpm-lock.yaml" "$HERE/pnpm-workspace.yaml" "$PROGRAM/"
	(cd "$PROGRAM" && CI=true pnpm install --prod --frozen-lockfile --store-dir /tmp/pnpm-store --reporter=silent) || {
		echo "Could not install Obsidian Headless. Is the network available?" >&2
		exit 1
	}
	cp "$HERE/pnpm-lock.yaml" "$PROGRAM/installed.yaml"
fi

case "${1:-run}" in
install) ;;
setup)
	: "${SYNC_VAULT:?Set SYNC_VAULT to the name of the remote vault}"
	[ -t 0 ] || {
		echo "Setup asks for passwords, so it needs a terminal." >&2
		exit 1
	}
	ob login
	ob sync-setup --vault "$SYNC_VAULT" --path "$VAULT_DIR" --device-name "${SYNC_DEVICE:-secondBrain}"
	apply_mode "$MODE"
	echo "Ready. Nothing has been synced yet."
	;;
once)
	sync_vault
	;;
run)
	sync_vault --continuous
	;;
check)
	node "$HERE/guard.mjs" check
	;;
status)
	ob sync-config --path "$VAULT_DIR"
	;;
logout)
	ob logout
	;;
*)
	echo "Unknown command: $1 (use serve, install, setup, once, run, check, status or logout)" >&2
	exit 1
	;;
esac
