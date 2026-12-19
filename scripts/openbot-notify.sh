#!/usr/bin/env bash
# Tells OpenBot about a GitHub pull request event, so the team wakes up on its own (MOL-40).
# The workflow .github/workflows/openbot-notify.yml runs it in two cases only: the repository
# owner requests changes or comments on a pull request, and a pull request is merged into main.
#
# Everything comes in through environment variables. The workflow fills them from `env:`, so no
# text from GitHub (title, body, comment, branch name) is ever pasted into a command line:
#
#   OPENBOT_WEBHOOK_URL, OPENBOT_WEBHOOK_SECRET   repository secrets, kept by the owner
#   EVENT_NAME     pull_request_review | pull_request (merged)
#   EVENT_ACTION   submitted | closed
#   REVIEW_STATE   changes_requested | commented (empty for a merged pull request)
#   PR_NUMBER      the pull request number
#   DELIVERY_ID    one per event, for example gh-<run id>-<run attempt>
#   GITHUB_REPOSITORY   owner/name (optional)
#
# Every value is checked against a closed list or a strict pattern before it is used. A bad
# value stops the script with a message that names the variable and never repeats the value.
#
# This script never prints the secret or the URL, never uses `set -x` and never passes the
# secret on a command line (where `ps` could show it). See "The signature" and "The request".
set -euo pipefail
export LC_ALL=C
# Files this script creates (the body) can be read by its user only.
umask 077

DEFAULT_REPOSITORY="MolderG/accounts-payable-agent"
MAX_ATTEMPTS=3

# Failures are written as GitHub workflow commands, so they show up as annotations on the run.
fail() {
  printf '::error::%s\n' "$1"
  exit 1
}

# 1. Without the secrets there is nothing to do. This is not an error: the repository secrets
#    are set by the owner, and pull requests from forks never receive them.
if [[ -z "${OPENBOT_WEBHOOK_URL:-}" || -z "${OPENBOT_WEBHOOK_SECRET:-}" ]]; then
  echo "::warning::The OpenBot webhook secrets (OPENBOT_WEBHOOK_URL and OPENBOT_WEBHOOK_SECRET) are not configured, so no notification was sent."
  exit 0
fi

# 2. Check every input before it is used.
pr_number="${PR_NUMBER:-}"
event_name="${EVENT_NAME:-}"
event_action="${EVENT_ACTION:-}"
# GitHub sends the state in lower case. Lower-casing here only makes the check forgiving.
review_state="$(printf '%s' "${REVIEW_STATE:-}" | tr '[:upper:]' '[:lower:]')"
delivery_id="${DELIVERY_ID:-}"
repository="${GITHUB_REPOSITORY:-$DEFAULT_REPOSITORY}"
retry_delay="${OPENBOT_NOTIFY_RETRY_DELAY:-2}"

# A value with a line break could slip a second line past a pattern check, so it is refused first.
require_one_line() {
  case "$2" in
    *$'\n'* | *$'\r'*) fail "$1 is not valid." ;;
  esac
}

require_match() {
  require_one_line "$1" "$2"
  if [[ ! "$2" =~ $3 ]]; then
    fail "$1 is missing or not valid."
  fi
}

# No leading zero: the number goes into the JSON body as a number, and 007 is not valid JSON.
require_match PR_NUMBER "$pr_number" '^[1-9][0-9]{0,8}$'
require_match DELIVERY_ID "$delivery_id" '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'
require_match GITHUB_REPOSITORY "$repository" '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'
require_match OPENBOT_NOTIFY_RETRY_DELAY "$retry_delay" '^[0-9]{1,2}$'

# The URL goes into a curl configuration, between double quotes, so it must not hold a quote,
# a backslash, a space, a control character or a line break. Only https is accepted, plus plain
# http to this very computer with a port (the tests use it). The port and the slash after it
# are required, so a user name cannot turn the address into another host:
# http://127.0.0.1:80@a.invalid/x is refused. The URL is never printed, not even in this error.
require_one_line OPENBOT_WEBHOOK_URL "$OPENBOT_WEBHOOK_URL"
if [[ ! "$OPENBOT_WEBHOOK_URL" =~ ^(https://|http://(127\.0\.0\.1|localhost):[0-9]+/)[^[:space:]\"\\[:cntrl:]]+$ ]]; then
  fail "OPENBOT_WEBHOOK_URL is not a valid https URL."
fi

case "$event_name" in
  pull_request_review)
    notify_type="github.pull_request_review"
    [[ "$event_action" == "submitted" ]] || fail "EVENT_ACTION is not valid for this event."
    case "$review_state" in
      changes_requested | commented) ;;
      *) fail "REVIEW_STATE is missing or not valid." ;;
    esac
    ;;
  pull_request)
    # The workflow only calls this script for a pull request that was merged.
    notify_type="github.pull_request_merged"
    [[ "$event_action" == "closed" ]] || fail "EVENT_ACTION is not valid for this event."
    [[ -z "$review_state" ]] || fail "REVIEW_STATE is not valid for this event."
    ;;
  *)
    fail "EVENT_NAME is missing or not valid."
    ;;
esac

# 3. The body. It is written to a file from the checked values only, and that exact file is both
#    signed and sent, so the signature always matches the bytes OpenBot receives.
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
body_file="$work_dir/body.json"

# The contract says "review state, if there is one". A merged pull request has none, so the key
# is left out (never sent as null).
if [[ -n "$review_state" ]]; then
  review_state_json=",\"review_state\":\"$review_state\""
else
  review_state_json=""
fi
occurred_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
printf '{"type":"%s","occurredAt":"%s","data":{"pull_request":%s,"repository":"%s","action":"%s"%s}}' \
  "$notify_type" "$occurred_at" "$pr_number" "$repository" "$event_action" "$review_state_json" >"$body_file"

# 4. The signature: sha256=<hex> of HMAC-SHA256 over "<timestamp>.<delivery id>.<body bytes>".
#    The secret reaches python3 through its environment (OPENBOT_WEBHOOK_SECRET, set by the
#    workflow's `env:`), never through an argument, so `ps` cannot show it. Only the timestamp,
#    the delivery id and the path of the body file are arguments.
#    `-I` is Python's isolated mode: the working directory is not on its module path, so a
#    hmac.py or hashlib.py that sits there can never run in place of the real module (the
#    secret is in this process's environment).
timestamp="$(date +%s)"
signature="$(
  python3 -I - "$timestamp" "$delivery_id" "$body_file" <<'PY'
import hashlib
import hmac
import os
import sys

timestamp, delivery_id, body_path = sys.argv[1:4]
secret = os.environ["OPENBOT_WEBHOOK_SECRET"].encode("utf-8")
with open(body_path, "rb") as body:
    message = timestamp.encode() + b"." + delivery_id.encode() + b"." + body.read()
print("sha256=" + hmac.new(secret, message, hashlib.sha256).hexdigest())
PY
)"

# 5. The request. The URL and the headers go to curl on its standard input (`--config -`), so
#    the URL, which holds the address of the trigger, is not an argument either. Every value in
#    the configuration was checked above: none can hold a quote or a line break.
#    Redirects are not followed, and the answer's body is thrown away: it is never printed.
#    --globoff makes curl read {a,b} and [1-2] in the URL as plain text, not as several requests.
curl_config="$(
  printf 'url = "%s"\n' "$OPENBOT_WEBHOOK_URL"
  printf 'header = "Content-Type: application/json"\n'
  printf 'header = "x-openbot-timestamp: %s"\n' "$timestamp"
  printf 'header = "x-openbot-delivery-id: %s"\n' "$delivery_id"
  printf 'header = "x-openbot-signature: %s"\n' "$signature"
)"

attempt=1
while :; do
  curl_exit=0
  # curl's own error text can name the host, so it goes to a file that is never shown.
  http_code="$(
    printf '%s\n' "$curl_config" | curl --config - \
      --globoff --silent --show-error \
      --connect-timeout 10 --max-time 20 \
      --request POST --data-binary "@$body_file" \
      --output /dev/null --write-out '%{http_code}' \
      2>"$work_dir/curl.err"
  )" || curl_exit=$?

  retry_reason=""
  if [[ "$curl_exit" -ne 0 ]]; then
    retry_reason="a network error (curl exit code $curl_exit)"
  else
    [[ "$http_code" =~ ^[0-9]{3}$ ]] || fail "OpenBot answered in a way this script cannot read."
    case "$http_code" in
      202)
        echo "OpenBot accepted the notification (HTTP 202)."
        exit 0
        ;;
      200)
        echo "OpenBot already had this notification (duplicate, HTTP 200)."
        exit 0
        ;;
      503 | 504)
        retry_reason="HTTP $http_code"
        ;;
      400)
        fail "OpenBot rejected the body (HTTP 400, invalid body). This is a bug in scripts/openbot-notify.sh."
        ;;
      401)
        fail "OpenBot rejected the signature, timestamp or delivery ID (HTTP 401). Most likely OPENBOT_WEBHOOK_SECRET does not match the OpenBot trigger, or the clock of the runner is wrong."
        ;;
      404)
        fail "OpenBot has no trigger at this address (HTTP 404). The routine was probably deleted: recreate it and update OPENBOT_WEBHOOK_URL and OPENBOT_WEBHOOK_SECRET."
        ;;
      413)
        fail "OpenBot says the body is too large (HTTP 413). This is a bug in scripts/openbot-notify.sh."
        ;;
      *)
        fail "OpenBot answered with an unexpected HTTP status ($http_code)."
        ;;
    esac
  fi

  # Only 503, 504 and network failures are tried again, with the same delivery id: OpenBot
  # treats a repeated id as a duplicate, so a second try can never notify twice.
  if [[ "$attempt" -ge "$MAX_ATTEMPTS" ]]; then
    fail "OpenBot is not reachable: $retry_reason, after $MAX_ATTEMPTS attempts. Nothing was delivered."
  fi
  echo "::notice::Attempt $attempt of $MAX_ATTEMPTS failed with $retry_reason. Trying again in ${retry_delay}s."
  sleep "$retry_delay"
  attempt=$((attempt + 1))
done
