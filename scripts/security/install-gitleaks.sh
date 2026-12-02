#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
asset=gitleaks_8.30.1_linux_x64.tar.gz
curl --fail --silent --show-error --location --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/$asset" -o "$asset"
echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  $asset" | sha256sum --check --status
mkdir -p "$RUNNER_TEMP/release-tools"
tar -xzf "$asset" -C "$RUNNER_TEMP/release-tools" gitleaks
echo "$RUNNER_TEMP/release-tools" >> "$GITHUB_PATH"
