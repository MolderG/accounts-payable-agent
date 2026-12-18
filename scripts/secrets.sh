#!/usr/bin/env bash
# Scans the git history and the working tree for secrets with gitleaks.
# `pnpm secrets` runs this on a laptop and the CI "secrets" job runs it too,
# so both use the same pinned image and the same rules (.gitleaks.toml).
set -euo pipefail

# gitleaks v8.30.1, official image, pinned by tag and by digest.
IMAGE="ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f"

cd "$(dirname "$0")/.."

gitleaks() {
  # The repository is mounted at /repo. The allowlist in .gitleaks.toml depends on that
  # path: its rules start with ^/repo/ so they only match the `dir` scan. If you change
  # the mount point here, change the rules there too.
  # GIT_CONFIG_* marks /repo as a safe directory for git inside the container
  # (the mounted folder belongs to a different user than root).
  docker run --rm \
    --volume "$PWD:/repo" \
    --workdir /repo \
    --env GIT_CONFIG_COUNT=1 \
    --env GIT_CONFIG_KEY_0=safe.directory \
    --env GIT_CONFIG_VALUE_0=/repo \
    "$IMAGE" "$@" --config /repo/.gitleaks.toml --redact --no-banner /repo
}

echo "==> gitleaks: git history"
gitleaks git

echo "==> gitleaks: working tree (includes files not committed yet)"
gitleaks dir
