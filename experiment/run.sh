#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" GIT_CONFIG_NOSYSTEM=1
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_COMMON_DIR
for scenario in complete crash; do
  export ROOT="$sandbox/$scenario"
  export PI_CODING_AGENT_DIR="$ROOT/home"
  mkdir -p "$PI_CODING_AGENT_DIR"
  git init -q "$ROOT/P"
  echo P > "$ROOT/P/marker"
  git -C "$ROOT/P" add marker
  git -C "$ROOT/P" -c user.name=Test -c user.email=test@example.invalid commit -qm base
  for id in A B; do
    git -C "$ROOT/P" worktree add -q --detach "$ROOT/$id"
    echo "$id" > "$ROOT/$id/marker"
  done
  # The watchdog protects the test runner if a fixture stalls.
  if [[ "$scenario" == complete ]]; then
    timeout 30 node live.mjs complete
    node verify.mjs
  else
    status=0
    timeout 30 node live.mjs crash || status=$?
    [[ "$status" == 73 ]] || { echo "Expected fixture exit 73, got $status" >&2; exit 1; }
    node recover.mjs
  fi
done

for scenario in idle combined split naive; do
  home="$sandbox/delivery-$scenario"
  mkdir "$home"
  env -i PATH="$PATH" HOME="$sandbox" PI_CODING_AGENT_DIR="$home" \
    timeout 30 node delivery.mjs "$scenario"
done
