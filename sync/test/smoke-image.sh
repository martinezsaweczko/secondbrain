#!/usr/bin/env bash
# The built image, as the cluster runs it: installs Obsidian Headless, then waits to be connected.
#   sync/test/smoke-image.sh localhost/secondbrain-sync
set -euo pipefail
IMAGE=${1:?usage: smoke-image.sh <image>}
ENGINE=${ENGINE:-podman}
NAME="secondbrain-smoke-sync-$$"
trap '"$ENGINE" rm -f -v "$NAME" >/dev/null 2>&1 || true' EXIT

"$ENGINE" run -d --name "$NAME" --cap-drop ALL --security-opt no-new-privileges \
	-e SYNC_VAULT=Invented -e SYNC_KEY=an-invented-key-that-is-long-enough-1234 -e PORT=3001 \
	"$IMAGE" serve >/dev/null
for _ in $(seq 90); do
	"$ENGINE" logs "$NAME" 2>&1 | grep -q 'Not connected' && break
	sleep 1
done
"$ENGINE" exec -i "$NAME" node --input-type=module <<'JS' || { "$ENGINE" logs "$NAME"; exit 1; }
import assert from 'node:assert/strict';
import { sealer } from '/app/seal.mjs';
const url = 'http://127.0.0.1:3001/';
const { seal } = sealer(process.env.SYNC_KEY);
assert.equal((await fetch(`${url}healthz`)).status, 200);
assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 403);
const answer = await fetch(url, { method: 'POST', body: seal({ action: 'status' }) });
assert.deepEqual(await answer.json(), { state: 'off', problem: null, syncedAt: null, installed: true });
JS
start=$(date +%s)
"$ENGINE" stop -t 30 "$NAME" >/dev/null
[ $(($(date +%s) - start)) -lt 10 ] || { echo "did not stop on SIGTERM" >&2; exit 1; }
echo "ok: installed, answers only to the key, stops when asked"
