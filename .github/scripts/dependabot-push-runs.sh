#!/usr/bin/env bash
# Dispatches main's push workflows that a Dependabot auto-merge didn't start.
# Run by .github/workflows/dependabot-push-runs.yml; see the comment there.
#
# Needs gh (authenticated with actions: write), yq v4, and these variables:
#   REPO      OWNER/REPO
#   BRANCH    the default branch
#   LOOKBACK  how far back to look, as `date -d` understands it (3 days ago)
#   DRY_RUN   when set to 1, report what would be dispatched without doing it
#
# Run from the repository root; it reads the workflows in .github/workflows.
set -euo pipefail

: "${REPO:?}" "${BRANCH:?}"
LOOKBACK=${LOOKBACK:-3 days ago}
since=$(date -u -d "$LOOKBACK" +%Y-%m-%dT%H:%M:%SZ)

# Workflows whose push runs skip their real work unless certain paths
# changed, though their push trigger has no paths filter. Each entry is a yq
# expression reading those paths from the workflow, so they stay in one
# place. If it reads nothing, every commit counts.
declare -A internal_paths=(
  [daw-bundle.yml]='.jobs.changes.steps[] | select(.id == "filter") | .with.filters | from_yaml | .daw[]'
)

# Recent commits on the branch, newest first: "<sha> <author login>".
mapfile -t commits < <(gh api --paginate \
  "repos/$REPO/commits?sha=$BRANCH&since=$since&per_page=100" \
  --jq '.[] | "\(.sha) \(.author.login // "")"')
if ! printf '%s\n' "${commits[@]}" | grep -q ' dependabot\[bot\]$'; then
  echo "No Dependabot commits on $BRANCH since $since."
  exit 0
fi

declare -A files_of=()
commit_files() {
  if [ -z "${files_of[$1]+set}" ]; then
    files_of[$1]=$(gh api --paginate "repos/$REPO/commits/$1" --jq '.files[].filename')
  fi
  printf '%s\n' "${files_of[$1]}"
}

# Whether any file in the commit matches any of the glob patterns. With
# [[ == ]], `*` also matches `/`, so `site/**` covers everything under site/.
# A negated pattern isn't supported and makes every commit count.
touches() {
  local sha=$1 file pattern
  shift
  [ $# -eq 0 ] && return 0
  for pattern in "$@"; do
    [[ $pattern == '!'* ]] && return 0
  done
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    for pattern in "$@"; do
      # shellcheck disable=SC2053 # the pattern is a glob on purpose
      [[ $file == $pattern ]] && return 0
    done
  done < <(commit_files "$sha")
  return 1
}

status=0
for wf in .github/workflows/*.yml .github/workflows/*.yaml; do
  [ -f "$wf" ] || continue
  name=$(basename "$wf")
  if ! BRANCH=$BRANCH yq -e '.on.push.branches[] | select(. == strenv(BRANCH))' "$wf" >/dev/null 2>&1; then
    continue
  fi

  mapfile -t patterns < <(yq '.on.push.paths // [] | .[]' "$wf")
  if [ -n "${internal_paths[$name]:-}" ]; then
    mapfile -t extra < <(yq "${internal_paths[$name]}" "$wf" 2>/dev/null || true)
    patterns+=("${extra[@]}")
  fi

  # Commits this workflow ran for, on push or by dispatch. A dispatched run
  # is recorded against the branch head it built.
  ran=$(gh api --paginate \
    "repos/$REPO/actions/workflows/$name/runs?branch=$BRANCH&created=>=$since&per_page=100" \
    --jq '.workflow_runs[] | select(.event == "push" or .event == "workflow_dispatch") | .head_sha')

  missed=""
  for entry in "${commits[@]}"; do
    sha=${entry%% *}
    # A run at this commit built everything older too.
    if grep -qx "$sha" <<<"$ran"; then
      break
    fi
    if [ "${entry#* }" = "dependabot[bot]" ] && touches "$sha" "${patterns[@]}"; then
      missed=$sha
      break
    fi
  done
  [ -n "$missed" ] || continue

  if ! yq -e '.on | has("workflow_dispatch")' "$wf" >/dev/null 2>&1; then
    echo "::warning file=$wf::$name never ran for $missed and has no workflow_dispatch trigger to start it"
    continue
  fi
  echo "$name never ran for Dependabot commit $missed; dispatching it on $BRANCH."
  if [ "${DRY_RUN:-}" = 1 ]; then
    continue
  fi
  if ! gh workflow run "$name" --repo "$REPO" --ref "$BRANCH"; then
    echo "::error file=$wf::Couldn't dispatch $name"
    status=1
  fi
done
exit "$status"
