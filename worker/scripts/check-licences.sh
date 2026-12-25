#!/usr/bin/env bash
# The image is public, so it may not contain Claude Code or the Agent SDK, which have no
# open-source licence. Looks through every layer, also at files a later layer deletes:
#   worker/scripts/check-licences.sh localhost/secondbrain-worker
set -euo pipefail

IMAGE=${1:?usage: worker/scripts/check-licences.sh <image>}
ENGINE=${ENGINE:-podman}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

"$ENGINE" save -q "$IMAGE" -o "$WORK/image.tar"
mkdir "$WORK/image"
tar -xf "$WORK/image.tar" -C "$WORK/image"
layers=0 files=0
while IFS= read -r -d '' file; do
	tar -tf "$file" >"$WORK/names" 2>/dev/null || continue
	layers=$((layers + 1)) files=$((files + $(wc -l <"$WORK/names")))
	# no `grep -q` or `head` behind a pipe: with pipefail, stopping early looks like "not found"
	if grep -E '@anthropic-ai|claude-agent-sdk|(^|/)claude(\.exe)?$' "$WORK/names" >"$WORK/found"; then
		sed -n 1,5p "$WORK/found"
		echo 'FAIL: the image contains Claude Code or the Agent SDK' >&2
		exit 1
	fi
	# whatever it is called: a name that every build of Claude Code carries inside
	hits=$(tar -xOf "$file" | grep -ac 'CLAUDE_CODE_ENTRYPOINT' || true)
	if [ "$hits" != 0 ]; then
		echo 'FAIL: a layer contains text from Claude Code' >&2
		exit 1
	fi
done < <(find "$WORK/image" -type f -print0)
[ "$layers" -ge 3 ] && [ "$files" -ge 1000 ] || {
	echo "FAIL: looked at only $layers layers and $files files" >&2
	exit 1
}
echo "ok: no Claude Code or Agent SDK in $layers layers ($files files)"
