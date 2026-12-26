#!/usr/bin/env bash
# Smoke-test a built worker image, from the project folder:
#   worker/scripts/smoke-image.sh localhost/secondbrain-worker
# First the worker installs Claude Code over the network, as on its first start. Everything after
# that shares one network namespace that has no network at all, so it needs no API key and cannot
# spend anything: a stand-in for the Claude API runs from the same image. The vault is a
# throwaway volume filled from worker/seed. Removes what it starts.
set -euo pipefail

IMAGE=${1:?usage: worker/scripts/smoke-image.sh <image>}
ENGINE=${ENGINE:-podman}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
P="${SMOKE_PREFIX:-secondbrain-smoke}-notes-$$"
DB="$P-db" WORKER="$P-worker" CLAUDE="$P-claude" VAULT="$P-vault" STATE="$P-state"
OFFLINE="$P-offline" OFFLINE_STATE="$P-offline-state"

cleanup() {
	status=$?
	if [ "$status" -ne 0 ]; then
		echo "--- smoke test failed (exit $status); worker logs:"
		"$ENGINE" logs "$WORKER" 2>&1 || true
	fi
	"$ENGINE" rm -f -v "$WORKER" "$OFFLINE" "$CLAUDE" >/dev/null 2>&1 || true
	# last: the others use its network, and it cannot go while they are there
	"$ENGINE" rm -f -v "$DB" >/dev/null 2>&1 || true
	"$ENGINE" volume rm "$VAULT" "$STATE" "$OFFLINE_STATE" >/dev/null 2>&1 || true
	exit "$status"
}
trap cleanup EXIT
fail() {
	echo "FAIL: $*" >&2
	exit 1
}
ok() { echo "ok: $*"; }

"$ENGINE" run -d --name "$DB" --network none --tmpfs /var/lib/mysql \
	-e MYSQL_ROOT_PASSWORD=smoke-only -e MYSQL_DATABASE=secondbrain \
	docker.io/library/mysql:8.4 >/dev/null
sql() { "$ENGINE" exec -i -e MYSQL_PWD=smoke-only "$DB" mysql -h127.0.0.1 -uroot -N secondbrain; }
for _ in $(seq 90); do
	echo 'SELECT 1' | sql >/dev/null 2>&1 && break
	sleep 1
done
{
	cat "$ROOT"/app/drizzle/0*.sql | sed 's/--> statement-breakpoint//'
	cat <<'SQL'
INSERT INTO users (id, email, google_sub, status, created_at)
	VALUES (1, 'owner@example.com', 'owner', 'approved', NOW());
INSERT INTO recordings (id, user_id, client_id, state, transcript, recorded_at, created_at, updated_at)
	VALUES ('0a1b2c3d-0000-4000-8000-000000000001', 1, '0a1b2c3d-0000-4000-8000-000000000001',
	'approved', 'spoken words', NOW(), NOW(), NOW());
INSERT INTO questions (id, user_id, text, asked_at, updated_at)
	VALUES ('0a1b2c3d-0000-4000-8000-000000000002', 1, 'asked words', NOW(), NOW());
INSERT INTO note_jobs (recording_id, requested_at, updated_at)
	VALUES ('0a1b2c3d-0000-4000-8000-000000000001', NOW(), NOW());
SQL
} | sql

"$ENGINE" volume create "$VAULT" >/dev/null
"$ENGINE" run --rm --network none -v "$VAULT:/vault" -v "$ROOT/worker/seed:/seed:ro,z" "$IMAGE" \
	cp -r /seed/. /vault/
"$ENGINE" run -d --name "$CLAUDE" --network "container:$DB" \
	-v "$ROOT/worker/test/fake-claude.ts:/srv/worker/fake-claude.ts:ro,z" "$IMAGE" \
	node fake-claude.ts 8080 >/dev/null
in_worker() { "$ENGINE" exec "$WORKER" "$@"; }
probe() { # this page, in this container
	"$ENGINE" exec "${2:-$WORKER}" node -e "fetch('http://127.0.0.1:3000/$1').then(r=>console.log(r.status),()=>console.log(0))"
}
start_worker() { # with this network, name and program volume
	local name=${2:-$WORKER}
	"$ENGINE" rm -f -v "$name" >/dev/null 2>&1 || true
	"$ENGINE" run -d --name "$name" --network "$1" \
		--read-only --tmpfs /tmp --cap-drop all --security-opt no-new-privileges \
		-e DATABASE_URL='mysql://root:smoke-only@127.0.0.1:3306/secondbrain?allowPublicKeyRetrieval=true' \
		-e VAULT_OWNER_EMAIL=owner@example.com -e ANTHROPIC_API_KEY=not-a-real-key \
		-e ANTHROPIC_BASE_URL=http://127.0.0.1:8080 -v "$VAULT:/vault" -v "${3:-$STATE}:/state" "$IMAGE" >/dev/null
}
logs() { "$ENGINE" logs "${1:-$WORKER}" 2>&1; }
logged() { # wait for this text, at most so many seconds, in this container
	for _ in $(seq "$2"); do
		grep -q "$1" <<<"$(logs "${3:-$WORKER}")" && return
		sleep 1
	done
	fail "not in the log: $1"
}

# it takes pnpm more than a minute to give up, so this one tries while the other installs
start_worker "container:$DB" "$OFFLINE" "$OFFLINE_STATE"

start_worker "${SMOKE_NETWORK:-podman}"
logged 'installing Claude Code' 30
[ "$(probe healthz) $(probe readyz)" = '200 503' ] || fail 'healthz or readyz while installing'
sleep 2
"$ENGINE" kill "$WORKER" >/dev/null
start_worker "${SMOKE_NETWORK:-podman}"
logged 'Claude Code is installed' 600
[ "$(in_worker sh -c 'ls -A /state/program | wc -l')" = 1 ] || fail 'an unfinished install was left'
ok 'installs Claude Code, also after being killed halfway'

logged 'could not install Claude Code (ERR_PNPM_[A-Z_]*)' 120 "$OFFLINE"
[ "$(probe healthz "$OFFLINE")" = 200 ] || fail 'healthz while it cannot install'
[ "$(probe readyz "$OFFLINE")" = 503 ] || fail 'ready without Claude Code'
[ "$(echo 'SELECT state FROM note_jobs UNION SELECT state FROM questions' | sql)" = queued ] ||
	fail 'a job was taken without Claude Code'
"$ENGINE" rm -f -v "$OFFLINE" >/dev/null
ok 'without a network it stays alive, is not ready, and tries again'

start_worker "container:$DB"
state() { echo 'SELECT state FROM note_jobs' | sql; }
for _ in $(seq 60); do
	case "$(state)" in done | failed) break ;; esac
	sleep 1
done
[ "$(state)" = "done" ] || fail "the notes job is: $(state)"
in_worker grep -q 'kept words' /vault/inbox/smoke-note.md || fail 'no note in the inbox'
in_worker test ! -e /vault/inbox/bash.md || fail 'a shell command ran'
question() { echo "SELECT $1 FROM questions" | sql; }
for _ in $(seq 60); do
	case "$(question state)" in done | failed) break ;; esac
	sleep 1
done
[ "$(question 'state, found, answer')" = $'done\t1\tPorcelain [1], not.' ] ||
	fail "the question is: $(question 'state, error_code, found')"
[ "$(question "sources->>'\$[*].file'")" = '["kitchen-renovation.md"]' ] || fail 'not the source it opened'
in_worker test ! -e /vault/inbox/from-ask.md || fail 'a question wrote a note'
[ "$(in_worker ls /vault/inbox | wc -l)" = 2 ] || fail 'the inbox holds something else'
in_worker sh -c '! find /state -name "planted*" | grep .' || fail 'a tool wrote to the program folder'
grep -q 'refused tools: Read, Glob, Write' <<<"$(logs)" ||
	fail 'reading outside, or listing or writing the program folder, was not refused'
# Write does not even get to the gate: a question has no such tool
grep -q '0002: refused tools: Read$' <<<"$(logs)" || fail 'a question could read outside'
got=$("$ENGINE" logs "$CLAUDE" 2>&1)
[ "$(grep -c '^[1-7]: ' <<<"$got")" -ge 7 ] || fail 'not every tool was tried'
grep -E 'mysql://|root:x:|[0-9a-f]{16}/|not-a-real-key' <<<"$got" && fail 'a tool returned what it may not see'
grep -q install <<<"$(logs)" && fail 'it installed again'
[ "$(grep -c '^ask [1-4]: ' <<<"$got")" -ge 4 ] || fail 'not every tool was tried for the question'
[ -z "$(in_worker ls /tmp/work)" ] || fail 'a private copy was left behind'
ok 'a text became one note, with the kept install, no network and a read-only file system'
ok 'a question was answered from a note, and wrote nothing'

[ "$(probe healthz) $(probe readyz)" = '200 200' ] || fail 'healthz or readyz'
ok 'healthz and readyz'
[ "$(in_worker id -u)" = 10001 ] || fail 'not the user that owns the vault'
ok 'runs as a non-root user'

echo "UPDATE note_jobs SET state = 'undoing', attempts = 0" | sql
for _ in $(seq 30); do
	[ "$(state)" = undone ] && break
	sleep 1
done
[ "$(state)" = undone ] || fail "undo ended as: $(state)"
in_worker test ! -e /vault/inbox/smoke-note.md || fail 'the note is still there after undo'
ok 'undo removes the note'

in_worker sh -c 'kill -TERM 1'
for _ in $(seq 20); do
	[ "$("$ENGINE" inspect -f '{{.State.Running}}' "$WORKER")" = false ] && break
	sleep 0.5
done
[ "$("$ENGINE" inspect -f '{{.State.Running}} {{.State.ExitCode}}' "$WORKER")" = 'false 0' ] ||
	fail 'did not stop cleanly on SIGTERM'
ok 'stops cleanly on SIGTERM'
logs | grep -E 'words|Smoke|orcelain|kitchen|smoke-note|not-a-real-key|owner@' &&
	fail 'a text, title, key or email was logged'
ok 'no texts, questions, answers, titles, keys or emails in the log'
found=$("$ENGINE" run --rm --network none "$IMAGE" sh -c \
	'find /srv -name node_modules -prune -o -type f -print | grep -Ei "fake|spec|test|seed|\.env" || true')
[ -z "$found" ] || fail "test code or settings in the image: $found"
ok 'no test code in the image'
echo 'smoke test passed'
