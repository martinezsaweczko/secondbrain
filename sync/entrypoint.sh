#!/bin/sh
# Keeps /vault in step with Obsidian Sync.
#   setup    log in and connect the vault (asks for passwords; needs a terminal)
#   once     sync one time and stop
#   run      keep syncing (default)
#   status   show the configuration
#   logout   end the login and forget it
set -eu

VAULT_DIR=/vault
MODE=${SYNC_MODE:-pull-only}

case "$MODE" in
pull-only | mirror-remote | bidirectional) ;;
*)
	echo "SYNC_MODE must be pull-only, mirror-remote or bidirectional." >&2
	exit 1
	;;
esac

# Obsidian Headless defaults to two-way sync, so the mode is set and read back before every sync.
# If that fails, nothing runs.
apply_mode() {
	ob sync-config --path "$VAULT_DIR" --mode "$MODE" >/dev/null
	ob sync-config --path "$VAULT_DIR" | grep -qE "Sync mode: +$MODE\$" || {
		echo "Could not confirm sync mode $MODE. Not syncing." >&2
		exit 1
	}
	echo "Sync mode confirmed: $MODE"
}

# Install the locked version once; again only when the lockfile changes.
PROGRAM=/state/program
if ! cmp -s /app/pnpm-lock.yaml "$PROGRAM/installed.yaml"; then
	echo "Installing Obsidian Headless..."
	mkdir -p "$PROGRAM"
	cp /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml "$PROGRAM/"
	(cd "$PROGRAM" && CI=true pnpm install --prod --frozen-lockfile --store-dir /tmp/pnpm-store --reporter=silent) || {
		echo "Could not install Obsidian Headless. Is the network available?" >&2
		exit 1
	}
	cp /app/pnpm-lock.yaml "$PROGRAM/installed.yaml"
fi

case "${1:-run}" in
setup)
	: "${SYNC_VAULT:?Set SYNC_VAULT to the name of the remote vault}"
	[ -t 0 ] || {
		echo "Setup asks for passwords, so it needs a terminal." >&2
		exit 1
	}
	ob login
	ob sync-setup --vault "$SYNC_VAULT" --path "$VAULT_DIR" --device-name "${SYNC_DEVICE:-secondBrain}"
	apply_mode
	echo "Ready. Nothing has been synced yet."
	;;
once)
	apply_mode
	exec ob sync --path "$VAULT_DIR"
	;;
run)
	apply_mode
	exec ob sync --path "$VAULT_DIR" --continuous
	;;
status)
	ob sync-config --path "$VAULT_DIR"
	;;
logout)
	ob logout
	;;
*)
	echo "Unknown command: $1 (use setup, once, run, status or logout)" >&2
	exit 1
	;;
esac
