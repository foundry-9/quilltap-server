#!/bin/bash
#
# The one rule for "this change is documentation only". /commit's docs-only
# mode (which commits with --no-verify) and CI's Test job (which skips the
# suites for a docs-only pull request) both ask here, so they never disagree.
#
# A path is documentation when it is under docs/, or is a .md file anywhere
# except help/ and plugins/. Help pages and plugin prompt files ship in the
# app and have tests, and a help change on main or bugfix bumps the version.
#
# Usage:
#   scripts/docs-only.sh --staged               the index against HEAD: what `git commit` would record
#   scripts/docs-only.sh --commit <rev>         one commit against its first parent
#   scripts/docs-only.sh --range <base> <head>  everything between two commits
#
# Prints every changed path with its verdict, then a summary line.
# Exit status: 0 when every changed path is documentation; 1 when any path is
# not, or nothing changed; 2 on a usage or git error.
#
# Renames are listed as a delete and an add (--no-renames), so moving code
# into docs/ still counts the code that left.

set -uo pipefail

usage() {
  echo "usage: scripts/docs-only.sh --staged | --commit <rev> | --range <base> <head>" >&2
  exit 2
}

is_docs() {
  case "$1" in
    help/* | plugins/*) return 1 ;;
    docs/*) return 0 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

case "${1:-}" in
  --staged)
    [ $# -eq 1 ] || usage
    diff_args=(--cached)
    ;;
  --commit)
    [ $# -eq 2 ] || usage
    diff_args=("$2^" "$2")
    ;;
  --range)
    [ $# -eq 3 ] || usage
    diff_args=("$2" "$3")
    ;;
  *)
    usage
    ;;
esac

listing=$(mktemp)
trap 'rm -f "$listing"' EXIT

if ! git diff --name-only --no-renames -z "${diff_args[@]}" -- >"$listing"; then
  echo "docs-only: git diff failed" >&2
  exit 2
fi

total=0
not_docs=0
while IFS= read -r -d '' path; do
  total=$((total + 1))
  if is_docs "$path"; then
    printf '  docs      %s\n' "$path"
  else
    printf '  NOT DOCS  %s\n' "$path"
    not_docs=$((not_docs + 1))
  fi
done <"$listing"

if [ "$total" -eq 0 ]; then
  echo "docs-only: no: nothing changed"
  exit 1
fi

if [ "$not_docs" -gt 0 ]; then
  echo "docs-only: no: $not_docs of $total changed paths are not documentation"
  exit 1
fi

echo "docs-only: yes: all $total changed paths are documentation"
exit 0
