#!/usr/bin/env bash
# Runner for linear-project-status-skill
# Resolves symlinks, finds repo root, delegates to npm scripts
#
# Usage:
#   bash run.sh collect --team "TeamName" [--transcript-file "/path/to/transcript.txt"]
#   bash run.sh publish --updates '[{"projectId":"...","health":"onTrack","body":"..."}]'

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

if [[ ! -f "$REPO_ROOT/package.json" ]]; then
  echo "Error: repo root not found. Expected package.json in $REPO_ROOT" >&2
  exit 1
fi

cd "$REPO_ROOT"

if [[ ! -d "node_modules" ]]; then
  echo "Installing dependencies..." >&2
  npm install --silent
fi

npm run build --silent 2>/dev/null || npm run build

COMMAND="${1:-}"
shift || true

case "$COMMAND" in
  collect)
    exec npm run collect --silent -- "$@"
    ;;
  publish)
    exec npm run publish --silent -- "$@"
    ;;
  *)
    echo "Usage: bash run.sh {collect|publish} [args...]" >&2
    exit 1
    ;;
esac
