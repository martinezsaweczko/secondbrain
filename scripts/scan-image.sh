#!/usr/bin/env bash
# Scan a local container image for known vulnerabilities with Trivy. Fails on high and critical
# ones that already have a fix; those without one are only counted in the full report.
#
#   scripts/scan-image.sh localhost/secondbrain:ci
set -euo pipefail
IMAGE=${1:?usage: scripts/scan-image.sh <image>}
ENGINE=${ENGINE:-podman}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
TRIVY=$(sed -n 's/^FROM //p' "$ROOT/.github/trivy/Dockerfile")
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

"$ENGINE" image inspect "$IMAGE" >/dev/null
"$ENGINE" save -o "$WORK/image.tar" "$IMAGE" >/dev/null 2>&1
chmod a+rx "$WORK" && chmod a+r "$WORK/image.tar"
# the scanner gets the image as a file: no engine socket, no registry credentials
"$ENGINE" run --rm -v "$WORK:/scan:ro,Z" "$TRIVY" image --input /scan/image.tar \
	--scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --no-progress
echo "no fixable high or critical vulnerabilities in $IMAGE"
