#!/usr/bin/env bash

set -euo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0
check_auth=0
scheduled=0
host_action=""
if [[ "${0##*/}" == "zenkaitv-embed-host" && "$#" == "0" ]]; then set -- --list-hosts; fi
case "$#:${1-}" in
  0:) ;;
  1:--check-auth) check_auth=1 ;;
  1:--scheduled) scheduled=1 ;;
  1:--list-hosts) host_action=list ;;
  2:--approve-host) host_action=approve ;;
  *) echo "Usage: run-adult-refresh-linux.sh [--check-auth | --scheduled | --list-hosts | --approve-host HOST]"; exit 2 ;;
esac

state="${ZENKAITV_ADULT_STATE_DIR:-${HOME}/.local/state/zenkaitv-adult-refresh}"
export ZENKAITV_ADULT_STATE_DIR="$state"
repository="${ZENKAITV_ADULT_REPOSITORY_URL:-https://github.com/JSolanoDev/AnimeTV.git}"
checkout="${state}/checkout"
candidate_path="${state}/refresh-candidate"
deploy_key="${ZENKAITV_ADULT_DEPLOY_KEY:-}"
known_hosts="${ZENKAITV_ADULT_KNOWN_HOSTS:-${state}/github_known_hosts}"

if [[ -n "$host_action" ]]; then
  review="$checkout/scripts/review-lulustream-host.mjs"
  [[ -f "$review" ]] || { echo "The refresher has not downloaded the host review command yet." >&2; exit 1; }
  if [[ "$host_action" == "list" ]]; then exec node "$review" list; fi
  exec 9>"${state}/refresh.lock"
  flock -w 300 9 || { echo "A catalog refresh is still running. Try approving again after it finishes." >&2; exit 1; }
  timeout --kill-after=5s 2m node "$review" approve "$2"
  flock -u 9
  systemctl --user start --no-block zenkaitv-adult-refresh.service
  exit
fi

executables=(node npm git flock timeout)
if [[ -n "$deploy_key" ]]; then executables+=(ssh stat); else executables+=(gh); fi
for executable in "${executables[@]}"; do
  command -v "$executable" >/dev/null || { echo "Required command unavailable: ${executable}"; exit 1; }
done
mkdir -p "$state"
exec 9>"${state}/refresh.lock"
if ! flock -n 9; then
  echo "A catalog refresh is already running; no duplicate requests were made."
  exit 0
fi

# Avoid re-crawling when a persistent timer catches up just after a manual run.
if [[ "$check_auth" == "0" && "$scheduled" == "0" && "${ZENKAITV_ADULT_FORCE_REFRESH:-0}" != "1" && -f "${state}/last-completed-at" ]]; then
  read -r previous <"${state}/last-completed-at" || previous=""
  now="$(date +%s)"
  if [[ "$previous" =~ ^[0-9]{1,12}$ ]]; then
    previous=$((10#$previous))
    if ((now >= previous && now - previous < 3600)); then
      echo "A protected check completed within the last hour; no duplicate requests were made."
      exit 0
    fi
  fi
fi

mkdir -p "${state}/logs"
log="${state}/logs/$(date -u +%Y%m%dT%H%M%SZ)-$$.log"
stage="initialization"
candidate=""
finish() {
  local code=$?
  if [[ -n "$candidate" ]] && ! git -C "$checkout" worktree remove --force "$candidate" >>"$log" 2>&1; then
    echo "The temporary catalog worktree will be cleaned up on the next run." >&2
    if ((code == 0)); then code=1; fi
  fi
  if ((code != 0)); then
    printf "Catalog refresh failed during %s (exit %s). Private log: %s\n" "$stage" "$code" "$log" >&2
  fi
  exit "$code"
}
trap finish EXIT

run() {
  stage="$1"
  shift
  printf '%s\n' "$stage"
  "$@" >>"$log" 2>&1
}

if [[ -n "$deploy_key" ]]; then
  [[ "$repository" == "https://github.com/JSolanoDev/AnimeTV.git" ]] || { echo "Deploy key is restricted to the expected repository."; exit 1; }
  [[ -f "$deploy_key" && -r "$deploy_key" && -f "$known_hosts" && -r "$known_hosts" ]] || { echo "Deploy key or pinned host keys unavailable; refusing credential fallback."; exit 1; }
  [[ "$(stat -c '%u' "$deploy_key")" == "$UID" ]] || { echo "Deploy key has an unexpected owner."; exit 1; }
  key_mode="$(stat -c '%a' "$deploy_key")"
  [[ "$key_mode" == "600" || "$key_mode" == "400" ]] || { echo "Deploy key must be private (mode 600 or 400)."; exit 1; }
  printf -v GIT_SSH_COMMAND 'ssh -F /dev/null -i %q -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o UserKnownHostsFile=%q -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 -o ConnectTimeout=15' "$deploy_key" "$known_hosts"
  export GIT_SSH_COMMAND GIT_SSH_VARIANT=ssh
  unset SSH_AUTH_SOCK GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
else
  run "Check GitHub authentication" timeout --kill-after=10s 60s gh auth status
fi
if [[ ! -e "$checkout" ]]; then
  run "Create isolated catalog checkout" timeout --kill-after=30s 5m git -c credential.helper= clone --no-tags --depth 50 "$repository" "$checkout"
fi
[[ -d "${checkout}/.git" ]] || { echo "Refusing to overwrite a non-repository checkout."; exit 1; }
cd "$checkout"
[[ "$(git remote get-url origin)" == "$repository" ]] || { echo "Unexpected checkout remote; refusing to publish."; exit 1; }
[[ "$(git branch --show-current)" == "main" ]] || { echo "Unexpected checkout branch; refusing to publish."; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo "Checkout has pending changes; preserving them and refusing to publish."; exit 1; }
git config --local --replace-all credential.helper ''
if [[ -n "$deploy_key" ]]; then
  git config --local --replace-all remote.origin.pushurl 'git@github.com:JSolanoDev/AnimeTV.git'
else
  git config --local --add credential.helper '!gh auth git-credential'
  # Switching back to the legacy mode must not retain the SSH-only push URL.
  git config --local --replace-all remote.origin.pushurl "$repository"
fi
run "Fetch trusted main branch" timeout --kill-after=30s 5m git fetch --no-tags --depth 50 origin '+refs/heads/main:refs/remotes/origin/main'
run "Update without discarding local work" git merge --ff-only refs/remotes/origin/main
if [[ -n "$deploy_key" ]]; then
  run "Check unattended repository write access without publishing" timeout --kill-after=10s 60s git push --dry-run origin HEAD:main
fi
if [[ "$check_auth" == "1" ]]; then
  echo "Configured authentication check passed; no provider requests or publication."
  exit 0
fi

# The permanent checkout stays clean even if the machine loses power mid-write or mid-push.
if [[ -e "$candidate_path" || -L "$candidate_path" ]]; then
  worktrees="$(git worktree list --porcelain)"
  if [[ $'\n'"$worktrees"$'\n' == *$'\n'"worktree $candidate_path"$'\n'* ]]; then
    run "Remove interrupted temporary catalog worktree" git worktree remove --force "$candidate_path"
  else
    echo "Unexpected path at $candidate_path; preserving it." >&2
    exit 1
  fi
fi

export npm_config_cache="${state}/npm-cache"
fingerprint="$( { sha256sum package.json package-lock.json; node --version; npm --version; } | sha256sum | cut -d ' ' -f 1)"
installed=""
if [[ -f "${state}/dependencies.sha256" ]]; then read -r installed <"${state}/dependencies.sha256" || installed=""; fi
if [[ "$fingerprint" != "$installed" || ! -d node_modules ]]; then
  run "Install locked dependencies without lifecycle scripts" timeout --kill-after=30s 10m npm ci --ignore-scripts --no-audit --no-fund
  printf '%s\n' "$fingerprint" >"${state}/dependencies.sha256"
fi

provider_fingerprint=""
if [[ "$scheduled" == "1" ]]; then
  stage="Check provider for catalog updates"
  printf '%s\n' "$stage"
  if provider_fingerprint="$(timeout --kill-after=10s 2m node scripts/build-underhentai-catalog.mjs --fingerprint 2>>"$log")"; then
    [[ "$provider_fingerprint" =~ ^[0-9a-f]{64}$ ]] || { echo "Provider fingerprint is invalid." >&2; exit 1; }
  else
    code=$?
    if [[ "$code" == "75" ]]; then
      echo "Provider unavailable during the update check; the next scheduled run will check again."
      exit 0
    fi
    exit "$code"
  fi
  previous_time=""
  previous_fingerprint=""
  if [[ -f "${state}/last-validated-fingerprint" ]]; then
    read -r previous_time previous_fingerprint <"${state}/last-validated-fingerprint" || previous_time=""
  fi
  if [[ "${ZENKAITV_ADULT_FORCE_REFRESH:-0}" != "1" && "$provider_fingerprint" == "$previous_fingerprint" && "$previous_time" =~ ^[0-9]{1,12}$ ]]; then
    now="$(date +%s)"
    previous_time=$((10#$previous_time))
    if ((now >= previous_time && now - previous_time < 86400)); then
      echo "Provider listing, sitemap, and release calendar are unchanged; the latest validated catalog is current."
      exit 0
    fi
  fi
fi

run "Test refresh and publication protections" node --test scripts/test-adult-refresh.mjs scripts/test-linux-adult-refresh.mjs scripts/test-catalog-commit-race.mjs scripts/test-adult-releases.mjs
run "Create temporary catalog worktree" git worktree add --detach --quiet "$candidate_path" HEAD
candidate="$candidate_path"
if [[ -d "$checkout/node_modules" ]]; then ln -s "$checkout/node_modules" "$candidate/node_modules"; fi
cd "$candidate"
export UNDERHENTAI_CRAWL_CONCURRENCY=2 UNDERHENTAI_DETAIL_CONCURRENCY=2 UNDERHENTAI_WATCH_CONCURRENCY=2 UNDERHENTAI_REQUEST_INTERVAL_MS=550
run "Refresh with bounded requests and transactional rollback" timeout --signal=TERM --kill-after=30s 45m node scripts/refresh-adult-catalog.mjs
run "Validate publication eligibility" node scripts/check-adult-refresh-status.mjs --allow-preserved-outage
run "Validate catalog and release calendar" npm run adult:verify
run "Validate release dates" npm run test:releases

report="artifacts/adult-refresh-report.json"
status="$(node -e 'const fs = require("node:fs"); const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(r.status);' "$report")"
case "$status" in
  fresh)
    export CATALOG_UPDATE_SCOPE=adult
    run "Publish only validated adult assets" timeout --kill-after=30s 5m bash scripts/commit-catalog-update.sh
    git rev-parse HEAD >"${state}/last-published-commit"
    echo "Validated adult catalog published. Vercel Git integration handles deployment."
    ;;
  unchanged) echo "Provider check passed; no changes to publish or deploy." ;;
  stale) echo "Validated existing catalog preserved. Nothing published or deployed." ;;
  *) echo "Unknown refresh status; refusing to publish."; exit 1 ;;
esac
node scripts/review-lulustream-host.mjs record "$report"
cp "$report" "${state}/latest-report.json.tmp"
mv "${state}/latest-report.json.tmp" "${state}/latest-report.json"
now="$(date +%s)"
if [[ -n "$provider_fingerprint" && "$status" != "stale" ]]; then
  printf '%s %s\n' "$now" "$provider_fingerprint" >"${state}/last-validated-fingerprint.tmp"
  mv "${state}/last-validated-fingerprint.tmp" "${state}/last-validated-fingerprint"
fi
printf '%s\n' "$now" >"${state}/last-completed-at"
