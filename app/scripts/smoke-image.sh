#!/usr/bin/env bash
# Smoke-test a built image against MySQL 8.4 and the fake provider:
#   scripts/smoke-image.sh localhost/secondbrain-app
# Uses host networking so the app reaches the provider on 127.0.0.1. Removes what it starts.
# The transcriber runs from the same image, against a fake Whisper, on a shared volume.
# The database starts as a previous install left it (migration 0000 and one admin), and the app
# gets a user with the production privileges and no others.
set -euo pipefail

IMAGE=${1:?usage: scripts/smoke-image.sh <image>}
ENGINE=${ENGINE:-podman}
APP_PORT=${SMOKE_APP_PORT:-3400}
DB_PORT=${SMOKE_DB_PORT:-3410}
NAME="${SMOKE_PREFIX:-secondbrain-smoke}-app-$$"
DB_NAME="${SMOKE_PREFIX:-secondbrain-smoke}-db-$$"
BASE="http://localhost:$APP_PORT"
HEALTH_PORT=${SMOKE_HEALTH_PORT:-3402}
METRICS_PORT=${SMOKE_METRICS_PORT:-3403}
VOLUME="${SMOKE_PREFIX:-secondbrain-smoke}-audio-$$"
WORKER="${SMOKE_PREFIX:-secondbrain-smoke}-worker-$$"
WHISPER_PID=
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
FAKE_PID=

cleanup() {
	status=$?
	if [ "$status" -ne 0 ]; then
		echo "--- smoke test failed (exit $status); app logs:"
		"$ENGINE" logs "$NAME" 2>&1 || true
	fi
	"$ENGINE" unpause "$DB_NAME" >/dev/null 2>&1 || true
	"$ENGINE" rm -f -v "$NAME" "$NAME-https" "$NAME-ask" "$WORKER" "$DB_NAME" >/dev/null 2>&1 || true
	"$ENGINE" volume rm "$VOLUME" >/dev/null 2>&1 || true
	[ -n "$WHISPER_PID" ] && kill "$WHISPER_PID" 2>/dev/null || true
	[ -n "$FAKE_PID" ] && kill "$FAKE_PID" 2>/dev/null || true
	rm -rf "$WORK"
	exit "$status"
}
trap cleanup EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}
ok() { echo "ok: $*"; }

node "$ROOT/scripts/fake-oidc-server.ts" >"$WORK/fake" &
FAKE_PID=$!
for _ in $(seq 50); do [ -s "$WORK/fake" ] && break; sleep 0.1; done
ISSUER=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).issuer)' "$WORK/fake")
CONTROL=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).control)' "$WORK/fake")

"$ENGINE" run -d --name "$DB_NAME" --tmpfs /var/lib/mysql -p "127.0.0.1:$DB_PORT:3306" \
	-e MYSQL_ROOT_PASSWORD=smoke-only -e MYSQL_DATABASE=secondbrain \
	docker.io/library/mysql:8.4 >/dev/null

mysql_as() { # user password, SQL on stdin
	"$ENGINE" exec -i -e MYSQL_PWD="$2" "$DB_NAME" mysql -h127.0.0.1 -u"$1" -N secondbrain
}
for _ in $(seq 90); do
	echo 'SELECT 1' | mysql_as root smoke-only >/dev/null 2>&1 && break
	sleep 1
done
mysql_as root smoke-only <<'SQL'
CREATE USER 'app'@'%' IDENTIFIED BY 'smoke-app';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES
	ON secondbrain.* TO 'app'@'%';
SQL

# a database that has only migration 0000, and its admin
{
	sed 's/--> statement-breakpoint//' "$ROOT"/drizzle/0000_*.sql
	cat <<SQL
;
CREATE TABLE __drizzle_migrations (id serial primary key, hash text not null, created_at bigint);
INSERT INTO __drizzle_migrations (hash, created_at)
	VALUES ('$(sha256sum "$ROOT"/drizzle/0000_*.sql | cut -d' ' -f1)', 1798222204816);
INSERT INTO users (email, google_sub, name, status, role, created_at, approved_at)
	VALUES ('boss@example.com', 'boss@example.com', 'boss', 'approved', 'admin',
	'2026-12-01 10:00:00', '2026-12-01 10:00:00');
SQL
} | mysql_as app smoke-app
admin_row() {
	echo 'SELECT id, email, google_sub, name, picture_url, status, role, created_at, approved_at,
		approved_by, blocked_at, last_login_at FROM users WHERE id = 1' | mysql_as app smoke-app
}
BEFORE=$(admin_row)

DB_URL="mysql://app:smoke-app@127.0.0.1:$DB_PORT/secondbrain?allowPublicKeyRetrieval=true"
start_app() { # name port public-origin [more run options]
	"$ENGINE" run -d --name "$1" --network host \
		-e HOST=127.0.0.1 -e PORT="$2" -e PUBLIC_ORIGIN="$3" \
		-e SESSION_SECRET=smoke-only-secret-0123456789abcdefgh \
		-e DATABASE_URL="$DB_URL" \
		-e GOOGLE_CLIENT_ID=local-test -e GOOGLE_CLIENT_SECRET=local-test-secret \
		-e GOOGLE_ISSUER="$ISSUER" -e ADMIN_EMAILS=boss@example.com \
		-v "$VOLUME:/data/recordings" "${@:4}" "$IMAGE" >/dev/null
}
start_app "$NAME" "$APP_PORT" "$BASE" -e METRICS_PORT="$METRICS_PORT"

# status and redirect target of a request: "303 http://localhost:3400/login"
hit() { curl -s -o "$WORK/body" -D "$WORK/headers" -w '%{http_code} %{redirect_url}' "$@"; }
expect() {
	local want=$1 label=$2
	shift 2
	local got
	got=$(hit "$@")
	[ "${got% }" = "$want" ] || fail "$label: wanted '$want', got '${got% }'"
	ok "$label -> $want"
}
header() { grep -qi "^$1: .*$2" "$WORK/headers" || fail "header $1 ($2) missing"; }
secure_headers() {
	header content-security-policy "frame-ancestors 'none'"
	header x-content-type-options nosniff
	header x-frame-options DENY
	header referrer-policy same-origin
	header cross-origin-resource-policy same-origin
}

for _ in $(seq 60); do curl -sf "$BASE/healthz" >/dev/null && break; sleep 1; done
expect 200 'GET /healthz' "$BASE/healthz"
for _ in $(seq 60); do
	[ "$(hit "$BASE/readyz")" = '200 ' ] && break
	sleep 1
done
expect 200 'GET /readyz' "$BASE/readyz"
[ "$(admin_row)" = "$BEFORE" ] || fail "the admin row changed in the upgrade: $(admin_row)"
ok 'upgraded from 0000 with the restricted user; the admin row is unchanged'
MIGRATIONS=$(find drizzle -maxdepth 1 -name '*.sql' | wc -l)
[ "$(echo 'SELECT COUNT(*) FROM __drizzle_migrations' | mysql_as app smoke-app)" = "$MIGRATIONS" ] ||
	fail 'not every migration is recorded'
ok "all $MIGRATIONS migrations recorded"
expect 200 'GET /login' "$BASE/login"
csp=$(grep -i '^content-security-policy:' "$WORK/headers" | cut -d: -f2- | tr -d '\r')
script=$(echo "$csp" | tr ';' '\n' | sed 's/^ *//' | grep '^script-src')
echo "$script" | grep -Eqx "script-src 'self'( 'nonce-[^']+')?" || fail "script-src is: $script"
ok "script-src is exactly 'self' and a nonce"
secure_headers
header cache-control no-store
grep -qi '^strict-transport-security' "$WORK/headers" && fail 'HSTS on an http origin'
grep -q 'Sign in with Google' "$WORK/body" || fail 'no Google button'

expect "303 $BASE/login" 'signed out GET /' "$BASE/"
secure_headers
expect 401 'signed out POST /' -X POST -H "Origin: $BASE" "$BASE/"
secure_headers
expect 403 'cross-site form post (refused by SvelteKit)' -X POST -H 'Origin: https://evil.example' \
	--data a=1 "$BASE/logout"
secure_headers
expect 403 'JSON post without Origin' -X POST -H 'Content-Type: application/json' \
	--data '{}' "$BASE/logout"
secure_headers
expect 200 'static font' "$BASE/fonts/familjen-grotesk-700.woff2"
secure_headers
expect 200 'manifest' "$BASE/manifest.webmanifest"
expect "303 $BASE/login?next=%2Fnope" 'unknown path' "$BASE/nope"

sign_in() { # email jar
	curl -sf "$CONTROL?email=$1" >/dev/null
	curl -s -o /dev/null -L -c "$2" -b "$2" "$BASE/auth/google"
	grep -q sb_session "$2" || fail "no session cookie for $1"
	ok "signed in $1"
}
BOSS="$WORK/boss"
READER="$WORK/reader"
sign_in boss@example.com "$BOSS"
# columns: domain, subdomains, path, Secure, expiry, name, value
grep __Host-sb_session "$BOSS" | awk '{exit !($3 == "/" && $4 == "TRUE")}' ||
	fail 'session cookie is not __Host-, path / and Secure'
grep -q '^#HttpOnly_localhost.*__Host-sb_session' "$BOSS" || fail 'session cookie is not HttpOnly'
ok 'session cookie is __Host-, Secure, HttpOnly'

sign_in reader@example.com "$READER"
expect "303 $BASE/pending" 'reader waits' -b "$READER" "$BASE/"
expect 200 'waiting notice' -b "$READER" "$BASE/pending"
grep -q 'Waiting for approval' "$WORK/body" || fail 'no waiting notice'

expect 200 'admin opens People' -b "$BOSS" "$BASE/admin/people"
grep -q 'reader@example.com' "$WORK/body" || fail 'reader is not listed'
ID=$(grep -o 'confirm=allow&amp;id=[0-9]*' "$WORK/body" | head -1 | grep -o '[0-9]*$')
expect 200 'confirmation without JavaScript' -b "$BOSS" "$BASE/admin/people?confirm=allow&id=$ID"
grep -q 'Allow reader?' "$WORK/body" || fail 'no naming confirmation'

decide() { # decision
	expect "303 $BASE/admin/people?done=$2&person=$ID" "admin: $1" -b "$BOSS" -X POST \
		-H "Origin: $BASE" -H 'Accept: text/html' --data "decision=$1&id=$ID" "$BASE/admin/people"
}
decide allow allowed
expect 200 'reader is in' -b "$READER" "$BASE/"
expect 403 'reader cannot open People' -b "$READER" "$BASE/admin/people"
expect 403 'reader cannot post to People' -b "$READER" -X POST -H "Origin: $BASE" \
	--data "decision=block&id=1" "$BASE/admin/people"

# ---------- recordings: upload, transcribe, review, save ----------
node "$ROOT/scripts/fake-whisper-server.ts" >"$WORK/whisper" &
WHISPER_PID=$!
for _ in $(seq 50); do [ -s "$WORK/whisper" ] && break; sleep 0.1; done
"$ENGINE" run -d --name "$WORKER" --network host -e PORT="$HEALTH_PORT" -e DATABASE_URL="$DB_URL" \
	-e WHISPER_URL="$(cat "$WORK/whisper")" -v "$VOLUME:/data/recordings" "$IMAGE" \
	node server/transcriber.js >/dev/null
for _ in $(seq 30); do curl -sf "http://127.0.0.1:$HEALTH_PORT/healthz" >/dev/null && break; sleep 1; done
expect 200 'transcriber is alive' "http://127.0.0.1:$HEALTH_PORT/healthz"
expect 200 'transcriber is ready' "http://127.0.0.1:$HEALTH_PORT/readyz"

{ printf '\x1a\x45\xdf\xa3'; head -c 3000000 /dev/zero; } >"$WORK/note.webm"
{ printf '\x1a\x45\xdf\xa3'; head -c 26300000 /dev/zero; } >"$WORK/long.webm"
printf 'not audio at all' >"$WORK/bad.webm"
BOSS_ID=1
send() { # jar file client-id [more curl options]
	hit -b "$1" -X POST -H "Origin: $BASE" -H 'Content-Type: audio/webm' \
		-H "x-owner: $BOSS_ID" -H "x-client-id: $3" -H 'x-seconds: 12' -H 'x-levels: 0123456789' \
		-H "x-recorded-at: $(date -u +%FT%TZ)" --data-binary "@$2" "${@:4}" "$BASE/api/recordings"
}
CLIENT=0a1b2c3d-0000-4000-8000-000000000001
[ "$(send "$BOSS" "$WORK/note.webm" $CLIENT)" = '200 ' ] || fail "upload of 3 MB: $(cat "$WORK/body")"
ok 'a 3 MB upload passes the server body limit'
REC=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).id)' "$WORK/body")
[ "$(send "$BOSS" "$WORK/note.webm" $CLIENT)" = '200 ' ] && grep -q "$REC" "$WORK/body" ||
	fail 'the repeated upload is another recording'
ok 'the same upload again is the same recording'
[[ $(send "$BOSS" "$WORK/long.webm" 0a1b2c3d-0000-4000-8000-000000000002 -m 60) == 413* ]] ||
	fail 'over 25 MB was not refused with 413'
ok 'over 25 MB -> 413'
[[ $(send "$BOSS" "$WORK/bad.webm" 0a1b2c3d-0000-4000-8000-000000000003) == 415* ]] ||
	fail 'a file that is not audio was not refused'
ok 'not audio -> 415'
[[ $(send "$READER" "$WORK/note.webm" 0a1b2c3d-0000-4000-8000-000000000004) == 409* ]] ||
	fail 'another person could upload as the owner'
ok "another person's session cannot upload as the owner -> 409"

for _ in $(seq 30); do
	[ "$(echo "SELECT state FROM recordings" | mysql_as app smoke-app)" = review ] && break
	sleep 1
done
expect 200 'review page' -b "$BOSS" "$BASE/r/$REC"
grep -q 'smoke test words' "$WORK/body" || fail 'no transcript on the review page'
ok 'transcribed by the transcriber container'
expect 206 'part of the audio' -b "$BOSS" -r 0-3 "$BASE/api/recordings/$REC/audio"
secure_headers
expect 404 'someone else: page' -b "$READER" "$BASE/r/$REC"
expect 404 'someone else: audio' -b "$READER" "$BASE/api/recordings/$REC/audio"
files() { "$ENGINE" exec "$NAME" find /data/recordings -type f | wc -l; }
[ "$(files)" = 1 ] || fail "expected one audio file, found $(files)"
expect "303 $BASE/?done=saved" 'save the text' -b "$BOSS" -X POST -H "Origin: $BASE" \
	-H 'Accept: text/html' --data 'transcript=kept words' "$BASE/r/$REC?/save"
[ "$(files)" = 0 ] || fail 'the audio is still there after saving'
[ "$(echo 'SELECT state, transcript FROM recordings' | mysql_as app smoke-app)" = $'approved\tkept words' ] ||
	fail 'the text was not kept'
ok 'saved: text kept, audio gone'

# ---------- ask: typed and spoken, up to where the worker takes over ----------
[[ $(send "$BOSS" "$WORK/note.webm" 0a1b2c3d-0000-4000-8000-000000000005 -H 'x-purpose: question') == 403* ]] ||
	fail 'a question was taken although nobody has a vault'
ok 'without a vault a question is refused -> 403'
MAIN_BASE=$BASE
BASE="http://localhost:$((APP_PORT + 5))"
start_app "$NAME-ask" "$((APP_PORT + 5))" "$BASE" -e VAULT_OWNER_EMAIL=boss@example.com
for _ in $(seq 30); do [ "$(hit "$BASE/readyz")" = '200 ' ] && break; sleep 1; done
expect 200 'the question form' -b "$BOSS" "$BASE/ask"
expect 403 'someone without the vault cannot ask' -b "$READER" -X POST -H "Origin: $BASE" \
	-H 'Accept: text/html' --data 'question=not mine' "$BASE/ask"
state_of() { hit -b "$BOSS" "$BASE/api/questions/$1" >/dev/null; node -e \
	'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).state)' "$WORK/body"; }
got=$(hit -b "$BOSS" -X POST -H "Origin: $BASE" -H 'Accept: text/html' \
	--data 'question=typed+smoke+question&timezone=Europe/Madrid' "$BASE/ask")
[[ $got == "303 $BASE/ask/"* ]] || fail "typed question: $got"
TYPED=${got##*/}
expect 200 'the page of a typed question' -b "$BOSS" "$BASE/ask/$TYPED"
grep -q 'typed smoke question' "$WORK/body" || fail 'the question is not on its page'
[ "$(state_of "$TYPED")" = queued ] || fail 'the typed question does not wait for the worker'
ok 'a typed question waits for the worker'
[ "$(send "$BOSS" "$WORK/note.webm" 0a1b2c3d-0000-4000-8000-000000000006 \
	-H 'x-purpose: question' -H 'x-timezone: Europe/Madrid')" = '200 ' ] || fail 'spoken question'
SPOKEN=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).id)' "$WORK/body")
expect 200 'the page of a spoken question' -b "$BOSS" "$BASE/ask/$SPOKEN"
for _ in $(seq 30); do [ "$(state_of "$SPOKEN")" = queued ] && break; sleep 1; done
[ "$(state_of "$SPOKEN")" = queued ] || fail 'the spoken question did not become text'
grep -q 'smoke test words' "$WORK/body" || fail 'the spoken question has no words'
ok 'a spoken question becomes text and waits for the worker'
expect 404 "someone else's question" -b "$READER" "$BASE/ask/$SPOKEN"
expect 404 "someone else's question, as data" -b "$READER" "$BASE/api/questions/$SPOKEN"
[ "$(echo "SELECT COUNT(*) FROM note_jobs" | mysql_as app smoke-app)" = 0 ] || fail 'a question became a note'
# ---------- history: what is finished, searched, deleted and kept for a while ----------
echo "UPDATE questions SET state='done', found=0, answer='smoke answer', answered_at=UTC_TIMESTAMP()
	WHERE id='$TYPED'" | mysql_as app smoke-app
expect 200 'the history' -b "$BOSS" "$BASE/history"
grep -q 'typed smoke question' "$WORK/body" && grep -q 'kept words' "$WORK/body" ||
	fail 'the history lacks a finished question or recording'
grep -q "$SPOKEN" "$WORK/body" && fail 'the history has a question that still waits'
expect 200 'search without JavaScript' -b "$BOSS" "$BASE/history?find=KEPT"
grep -q "/history/$REC" "$WORK/body" || fail 'the search finds nothing'
grep -q 'typed smoke question' "$WORK/body" && fail 'the search finds what does not match'
expect 200 'one entry' -b "$BOSS" "$BASE/history/$TYPED"
grep -q 'smoke answer' "$WORK/body" || fail 'the entry has no answer'
expect 404 "someone else's entry" -b "$READER" "$BASE/history/$TYPED"
expect 200 'deleting asks first, without JavaScript' -b "$BOSS" "$BASE/history/$TYPED?delete"
grep -q 'Delete this question?' "$WORK/body" || fail 'no confirmation'
expect "303 $BASE/history?done=deleted" 'delete one entry' -b "$BOSS" -X POST -H "Origin: $BASE" \
	-H 'Accept: text/html' --data '' "$BASE/history/$TYPED?/delete"
expect 404 'it is gone' -b "$BOSS" "$BASE/history/$TYPED"
expect "303 $BASE/settings?clear#keep" 'deleting all without a confirmation only asks' -b "$BOSS" \
	-X POST -H "Origin: $BASE" -H 'Accept: text/html' --data '' "$BASE/settings?/clear"
expect "303 $BASE/settings?done=kept&n=0#keep" 'keep history for 3 months' -b "$READER" \
	-X POST -H "Origin: $BASE" -H 'Accept: text/html' --data 'months=3' "$BASE/settings?/keep"
[ "$(echo "SELECT history_months FROM users WHERE id=$ID" | mysql_as app smoke-app)" = 3 ] ||
	fail 'the period was not stored'
"$ENGINE" logs "$NAME-ask" 2>&1 | grep -iE 'smoke (test|question|answer)|find=|kept|@example' && fail 'a question was logged'
"$ENGINE" rm -f "$NAME-ask" >/dev/null
BASE=$MAIN_BASE
# from inside: on GitHub's runners `podman stop` cannot signal the container
"$ENGINE" exec "$WORKER" sh -c 'kill -TERM 1'
running() { "$ENGINE" inspect -f '{{.State.Running}}' "$WORKER"; }
for _ in $(seq 20); do [ "$(running)" = false ] && break; sleep 0.5; done
[ "$(running)" = false ] || fail 'the transcriber is still running after SIGTERM'
[ "$("$ENGINE" inspect -f '{{.State.ExitCode}}' "$WORKER")" = 0 ] ||
	fail 'the transcriber did not stop cleanly on SIGTERM'
ok 'transcriber stops cleanly on SIGTERM'
[ "$("$ENGINE" exec "$NAME" sh -c 'stat -c %U /data/recordings')" = node ] || fail 'volume owner'
"$ENGINE" logs "$WORKER" 2>&1 | grep -E 'words|@example' && fail 'a transcript in the worker log'
"$ENGINE" logs "$NAME" 2>&1 | grep -E 'kept words|smoke test words' && fail 'a transcript was logged'
ok 'no transcripts in either log'

expect "303 $BASE/login?next=%2Fmetrics" 'the public port has no metrics' "$BASE/metrics"
expect 200 'metrics on their own port' "http://127.0.0.1:$METRICS_PORT/metrics"
grep -q '^secondbrain_database_up 1$' "$WORK/body" || fail 'metrics: the database is not up'
grep -q '^secondbrain_transcriptions_24h [1-9]' "$WORK/body" || fail 'metrics: no transcription counted'
grep -q '^secondbrain_last_transcription_seconds ' "$WORK/body" || fail 'metrics: no transcription time'
grep -q '@\|spoken' "$WORK/body" && fail 'metrics: an email or a text'
ok 'metrics count the transcription, without texts or emails'

decide block blocked
expect "303 $BASE/login" 'the blocked session is cut off' -b "$READER" "$BASE/"
sign_in reader@example.com "$READER"
expect "303 $BASE/blocked" 'signing in again shows the block' -b "$READER" "$BASE/"

LAPTOP="$WORK/laptop"
sign_in boss@example.com "$LAPTOP"
cp "$BOSS" "$WORK/copy"
expect "303 $BASE/login" 'sign out' -b "$BOSS" -c "$BOSS" -X POST \
	-H "Origin: $BASE" --data '' "$BASE/logout"
grep -q sb_session "$BOSS" && fail 'the cookie was not cleared'
expect "303 $BASE/login" 'a copy of the signed-out cookie is dead' -b "$WORK/copy" "$BASE/"
expect 200 'the other device stays signed in' -b "$LAPTOP" "$BASE/"

sign_in boss@example.com "$BOSS"
cp "$BOSS" "$WORK/copy"
expect "303 $BASE/login" 'sign out everywhere' -b "$BOSS" -c "$BOSS" -X POST \
	-H "Origin: $BASE" --data '' "$BASE/logout/all"
expect "303 $BASE/login" 'the copied cookie is dead' -b "$WORK/copy" "$BASE/"
expect "303 $BASE/login" 'the other device is signed out too' -b "$LAPTOP" "$BASE/"

sign_in boss@example.com "$BOSS"
"$ENGINE" pause "$DB_NAME" >/dev/null
sleep 6 # past the 5 s cache
expect 503 'database stalled: signed in' -m 20 -b "$BOSS" "$BASE/"
grep -q 'reach its database' "$WORK/body" || fail 'no clear error page'
expect 503 'database stalled: readyz' -m 5 "$BASE/readyz"
[ "$(cat "$WORK/body")" = unavailable ] || fail 'readyz says more than it should'
expect 200 'database stalled: health check' -m 5 "$BASE/healthz"
"$ENGINE" unpause "$DB_NAME" >/dev/null
for _ in $(seq 30); do
	[ "$(hit -m 20 -b "$BOSS" "$BASE/")" = '200 ' ] && break
	sleep 1
done
expect 200 'database back: recovered without a restart' -b "$BOSS" "$BASE/"
expect 200 'database back: readyz' "$BASE/readyz"

# from inside: on GitHub's runners `podman stop` cannot signal the container
echo SHUTDOWN | mysql_as root smoke-only
for _ in $(seq 30); do
	echo 'SELECT 1' | mysql_as root smoke-only >/dev/null 2>&1 || break
	sleep 1
done
echo 'SELECT 1' | mysql_as root smoke-only >/dev/null 2>&1 && fail 'the database did not stop'
sleep 6
expect 503 'database down: signed in' -m 20 -b "$BOSS" "$BASE/"
secure_headers
expect 503 'database down: readyz' -m 5 "$BASE/readyz"
expect 200 'database down: health check' "$BASE/healthz"

# HSTS however the origin is written
start_app "$NAME-https" "$((APP_PORT + 1))" 'HTTPS://Brain.Example.com/' -e GOOGLE_ISSUER=
for _ in $(seq 30); do curl -sf "http://127.0.0.1:$((APP_PORT + 1))/healthz" >/dev/null && break; sleep 1; done
hit "http://127.0.0.1:$((APP_PORT + 1))/fonts/familjen-grotesk-700.woff2" >/dev/null
header strict-transport-security max-age
ok 'HSTS for an https origin written in capitals'

expect 200 'database down: metrics' "http://127.0.0.1:$METRICS_PORT/metrics"
grep -q '^secondbrain_database_up 0$' "$WORK/body" || fail 'metrics: the outage does not show'
ok 'metrics show that the database is down'

[ "$("$ENGINE" exec "$NAME" id -u)" != 0 ] || fail 'the app runs as root'
ok 'runs as a non-root user'
found=$("$ENGINE" exec "$NAME" sh -c \
	'find /app -path /app/node_modules -prune -o -type f -print | grep -Ei "fake|spec|test-db|tcp-proxy" || true
	 grep -rlE "startFakeOidc|fake-access-token" /app/build /app/server /app/src || true')
[ -z "$found" ] || fail "test code in the image: $found"
ok 'no test code in the image'
"$ENGINE" logs "$NAME" 2>&1 | grep -E '@example\.com|sb_session|local-test-secret' &&
	fail 'an email, cookie or secret was logged'
ok 'no emails, cookies or secrets in the log'
echo 'smoke test passed'
