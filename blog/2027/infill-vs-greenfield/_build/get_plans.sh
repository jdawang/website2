#!/usr/bin/env bash
# Download the City's neighbourhood plan consolidations used in nsp-stats.csv.
# Usage: ./get_plans.sh OUT_DIR
set -euo pipefail
out=${1:?usage: get_plans.sh OUT_DIR}
mkdir -p "$out"
base=https://webdocs.edmonton.ca/infraplan/plans_in_effect
tail -n +2 "$(dirname "$0")/../nsp-stats.csv" | cut -d, -f2 | sort -u |
  xargs -P 8 -I{} sh -c 'curl -fsSL -m 120 -o "$1/$(printf %s "$2" | sed "s/%27/_/g")" "$3/$2"' _ "$out" {} "$base"
