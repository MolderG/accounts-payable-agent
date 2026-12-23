#!/usr/bin/env bash
# Scans the git history and the working tree for secrets with gitleaks.
# `pnpm secrets` runs this on a laptop and the CI "secrets" job runs it too, so both use the
# same gitleaks version and the same rules (.gitleaks.toml). There are two ways to run it:
# - Docker: the official image, pinned by digest. CI always uses this one.
# - Installed: the `gitleaks` in the PATH, only outside CI and only if it is exactly VERSION.
# With neither of them the script fails: the scan is never skipped.
set -euo pipefail

# The gitleaks version, for both ways. When you change it, change the image digest too.
VERSION="8.30.1"
IMAGE="ghcr.io/gitleaks/gitleaks:v${VERSION}@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f"

cd "$(dirname "$0")/.."

fail() {
  echo "secrets: $*" >&2
  exit 1
}

scan_with_docker() {
  # The repository is mounted at /repo. The allowlist in .gitleaks.toml depends on that
  # path: its rules start with ^/repo/ so they only match the `dir` scan. If you change
  # the mount point here, change the rules there and ANCHOR below too.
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

# Prints .gitleaks.toml with the /repo anchor of each rule changed to the real path of the
# repository ($1), so the rules match the same files as in the container and nothing more.
installed_config() {
  local ANCHOR="'''^/repo/"
  local before escaped others="" rest result=""
  escaped="$(printf '%s' "$1" | sed 's/[][\.*+?(){}|^$]/\\&/g')"
  rest="$(<.gitleaks.toml)"
  [[ "$rest" == *"$ANCHOR"* ]] ||
    fail "no rule in .gitleaks.toml starts with $ANCHOR, so the allowlist cannot be adapted."
  while [[ "$rest" == *"$ANCHOR"* ]]; do
    before="${rest%%"$ANCHOR"*}"
    others+="$before"
    result+="${before}'''^${escaped}/"
    rest="${rest#*"$ANCHOR"}"
  done
  # An anchor written in another way would stay as ^/repo and never match. Comments are fine.
  others="$(printf '%s\n' "$others$rest" | sed '/^[[:space:]]*#/d')"
  [[ "$others" != *"^/repo"* ]] ||
    fail "a rule in .gitleaks.toml has a ^/repo that does not start with $ANCHOR."
  printf '%s\n' "$result$rest"
}

scan_installed() {
  local output status=0
  # `env -i` gives gitleaks a clean environment, like the container: no GITLEAKS_CONFIG, GIT_DIR
  # or personal git settings can change what is scanned. The rules go in a variable, so there is
  # no temporary file to clean up or to scan by accident.
  output="$(env -i PATH="$PATH" \
    GITLEAKS_CONFIG_TOML="$config" \
    GIT_CONFIG_NOSYSTEM=1 \
    gitleaks "$@" --redact --no-banner --no-color "$root" 2>&1)" || status=$?
  printf '%s\n' "$output"
  [[ "$status" -eq 0 ]] || exit "$status"
  # gitleaks exits with 0 even when git fails and no commit was read, or when it has no
  # permission to read a file or a folder. It only logs an error or a warning.
  case "$output" in
    *" ERR "* | *"skipping file: permission denied"* | *"skipping directory"*)
      fail "gitleaks could not read everything (see above), so the scan is not complete." \
        "If it has no permission, fix the permission or delete the generated folder."
      ;;
  esac
}

found=""
if [[ -z "${CI+defined}" ]] && command -v gitleaks >/dev/null; then
  found="$(gitleaks version 2>/dev/null || true)"
  [[ "$found" == "$VERSION" ]] ||
    echo "secrets: ignoring the installed gitleaks '$found': this project needs $VERSION." >&2
fi

if [[ "$found" == "$VERSION" ]]; then
  echo "secrets: using the installed gitleaks $VERSION"
  root="$(pwd -P)"
  config="$(installed_config "$root")"
  scan=scan_installed
elif command -v docker >/dev/null; then
  echo "secrets: using the Docker image of gitleaks $VERSION"
  scan=scan_with_docker
elif [[ -n "${CI+defined}" ]]; then
  fail "Docker not found. In CI the scan always uses the pinned Docker image."
else
  fail "nothing to scan with. Install gitleaks $VERSION or Docker."
fi

echo "==> gitleaks: git history"
"$scan" git

echo "==> gitleaks: working tree (includes files not committed yet)"
"$scan" dir
