#!/bin/sh
# Writes every stored report to exports/reports-<date>.jsonl (one SolveReport per line).
# Extra arguments go to export.mjs: --since YYYY-MM-DD, --channel <channel>, --local, --url <base>.
set -eu
cd "$(dirname "$0")/.."
mkdir -p exports
out="exports/reports-$(date -u +%Y-%m-%d).jsonl"
node scripts/export.mjs "$@" > "$out"
echo "$out"
