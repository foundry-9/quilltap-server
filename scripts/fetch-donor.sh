#!/bin/bash
#
# Fetches the donor for the Quilltap 5.0 port (runbook row R0.3): the shelved
# Angular app in foundry-9/quilltap-v5, at the one commit the specs were
# written against, into .donor/ at the repository root.
#
# .donor/ is git-ignored and is skipped by ESLint, tsc and Jest. It is read,
# never written, and nothing from it enters the tree unchecked (decision D7 in
# docs/developer/features/v5-0.md; the method is spec 3 §4.2). This script and
# .donor/ are deleted at cutover (C3).
#
# Usage:
#   scripts/fetch-donor.sh           fetch the pinned commit, or confirm it is already there
#   scripts/fetch-donor.sh --check   say whether .donor/ holds the pinned commit; fetch nothing
#
# DONOR_URL names another source for the same repository: an SSH address, or
# the path of a local clone. The commit is pinned either way.
#
# Exit status: 0 when .donor/ holds the pinned commit; 1 when it does not
# (--check) or .donor/ holds something this script will not overwrite; 2 on a
# usage error; 3 when the repository could not be reached or does not have
# the commit.

set -uo pipefail

DONOR_COMMIT="c456013d8436ba068b7743edb6adc3d1110c510d"
DONOR_URL="${DONOR_URL:-https://github.com/foundry-9/quilltap-v5.git}"

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
DONOR_DIR="$REPO_ROOT/.donor"

MODE="fetch"
if [ "$#" -gt 1 ]; then
  echo "usage: scripts/fetch-donor.sh [--check]" >&2
  exit 2
elif [ "$#" -eq 1 ]; then
  if [ "$1" != "--check" ]; then
    echo "usage: scripts/fetch-donor.sh [--check]" >&2
    exit 2
  fi
  MODE="check"
fi

# The commit .donor/ has checked out, or nothing when it is not a checkout of its own.
donor_head() {
  [ -e "$DONOR_DIR/.git" ] || return 0
  # Without this guard a .donor/ that is not a repository would answer with
  # the enclosing repository's HEAD.
  local top
  top=$(git -C "$DONOR_DIR" rev-parse --show-toplevel 2>/dev/null) || return 0
  [ "$top" = "$(cd "$DONOR_DIR" && pwd -P)" ] || return 0
  git -C "$DONOR_DIR" rev-parse --verify --quiet 'HEAD^{commit}' 2>/dev/null || true
}

CURRENT=$(donor_head)

if [ "$CURRENT" = "$DONOR_COMMIT" ]; then
  if [ -n "$(git -C "$DONOR_DIR" status --porcelain 2>/dev/null)" ]; then
    echo "fetch-donor: .donor/ is at ${DONOR_COMMIT:0:9} but has local changes. The donor is read, never written:" >&2
    echo "  discard them with: git -C .donor checkout -- . && git -C .donor clean -fd" >&2
    exit 1
  fi
  echo "fetch-donor: .donor/ is at ${DONOR_COMMIT:0:9}."
  exit 0
fi

if [ "$MODE" = "check" ]; then
  if [ -z "$CURRENT" ]; then
    echo "fetch-donor: .donor/ is not there. Run scripts/fetch-donor.sh." >&2
  else
    echo "fetch-donor: .donor/ is at ${CURRENT:0:9}, not ${DONOR_COMMIT:0:9}. Run scripts/fetch-donor.sh." >&2
  fi
  exit 1
fi

if [ -e "$DONOR_DIR" ] && [ -z "$CURRENT" ]; then
  if [ -n "$(ls -A "$DONOR_DIR" 2>/dev/null)" ]; then
    echo "fetch-donor: .donor/ exists and is not a checkout this script made. Move or remove it, then run again." >&2
    exit 1
  fi
fi

mkdir -p "$DONOR_DIR"
if [ -z "$CURRENT" ]; then
  # The donor is a SHA-1 repository; a git whose default is SHA-256 must be told.
  git -C "$DONOR_DIR" init --quiet --object-format=sha1 || exit 3
fi

echo "fetch-donor: fetching ${DONOR_COMMIT:0:9} from $DONOR_URL ..."
# One commit, no history. A server that refuses a fetch by commit id gets a
# full fetch instead.
if ! git -C "$DONOR_DIR" fetch --quiet --depth 1 "$DONOR_URL" "$DONOR_COMMIT" 2>/dev/null; then
  if ! git -C "$DONOR_DIR" fetch --quiet "$DONOR_URL" '+refs/heads/*:refs/remotes/donor/*'; then
    echo "fetch-donor: could not reach $DONOR_URL." >&2
    echo "  The repository is private. Give this session access to it, or set DONOR_URL to an" >&2
    echo "  address or local clone that works here. If neither is possible, stop and tell the" >&2
    echo "  owner (runbook §6, row R0.3)." >&2
    exit 3
  fi
fi

if ! git -C "$DONOR_DIR" cat-file -e "${DONOR_COMMIT}^{commit}" 2>/dev/null; then
  echo "fetch-donor: $DONOR_URL does not have commit $DONOR_COMMIT." >&2
  exit 3
fi

git -C "$DONOR_DIR" -c advice.detachedHead=false checkout --quiet --force "$DONOR_COMMIT" || exit 3

if [ "$(donor_head)" != "$DONOR_COMMIT" ]; then
  echo "fetch-donor: the checkout did not land on $DONOR_COMMIT." >&2
  exit 3
fi

echo "fetch-donor: .donor/ is at ${DONOR_COMMIT:0:9} ($(git -C "$DONOR_DIR" ls-files | wc -l | tr -d ' ') files)."
