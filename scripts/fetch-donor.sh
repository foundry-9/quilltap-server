#!/bin/bash
#
# Lays out the donor for the Quilltap 5.0 port (runbook row R0.3): the source
# of the shelved Angular app in foundry-9/quilltap-v5, at the one commit the
# specs were written against, under .donor/apps/web/src/.
#
# The donor repository is private and a cloud session cannot reach it, so its
# apps/web/src at the pinned commit is committed here as one archive,
# scripts/donor-src-<commit>.tar.gz. This script checks the archive against a
# pinned SHA-256 and extracts it. It uses no network.
#
# .donor/ is git-ignored and is skipped by ESLint, tsc and Jest. It is read,
# never written, and nothing from it enters the tree unchecked (decision D7 in
# docs/developer/features/v5-0.md; the method is spec 3 §4.2). This script,
# the archive and .donor/ are deleted at cutover (C3).
#
# Usage:
#   scripts/fetch-donor.sh           extract the archive, or confirm the donor is already there
#   scripts/fetch-donor.sh --check   say whether the donor is there; extract nothing
#
# A .donor/ that is a git checkout of the donor repository at the pinned commit
# (what this script made before the archive existed) also counts as there.
#
# Exit status: 0 when the donor is there; 1 when it is not (--check) or .donor/
# holds something this script will not overwrite; 2 on a usage error; 3 when
# the archive is missing, does not match its checksum, or will not extract.

set -uo pipefail

DONOR_COMMIT="c456013d8436ba068b7743edb6adc3d1110c510d"
DONOR_SHA256="56d56936c74a7e9dad830d459562d18096871fb05a8423a6cb5186ef47793cde"

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
ARCHIVE="$REPO_ROOT/scripts/donor-src-${DONOR_COMMIT:0:9}.tar.gz"
DONOR_DIR="$REPO_ROOT/.donor"
SRC_DIR="$DONOR_DIR/apps/web/src"
# Written last, so a half-finished extraction never counts as there.
STAMP="$DONOR_DIR/.archive-sha256"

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

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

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

if [ "$(donor_head)" = "$DONOR_COMMIT" ]; then
  echo "fetch-donor: .donor/ is a checkout at ${DONOR_COMMIT:0:9}."
  exit 0
fi

if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$DONOR_SHA256" ] && [ -d "$SRC_DIR" ]; then
  echo "fetch-donor: .donor/apps/web/src is there (${DONOR_COMMIT:0:9})."
  exit 0
fi

if [ "$MODE" = "check" ]; then
  echo "fetch-donor: the donor is not there. Run scripts/fetch-donor.sh." >&2
  exit 1
fi

if [ -e "$DONOR_DIR" ] && [ ! -f "$STAMP" ] && [ -n "$(ls -A "$DONOR_DIR" 2>/dev/null)" ]; then
  echo "fetch-donor: .donor/ exists and is not something this script made. Move or remove it, then run again." >&2
  exit 1
fi

if [ ! -f "$ARCHIVE" ]; then
  echo "fetch-donor: ${ARCHIVE#"$REPO_ROOT"/} is missing." >&2
  exit 3
fi

ACTUAL=$(sha256_of "$ARCHIVE")
if [ "$ACTUAL" != "$DONOR_SHA256" ]; then
  echo "fetch-donor: ${ARCHIVE#"$REPO_ROOT"/} does not match its checksum." >&2
  echo "  expected $DONOR_SHA256" >&2
  echo "  found    $ACTUAL" >&2
  exit 3
fi

rm -rf "$SRC_DIR" "$STAMP"
mkdir -p "$SRC_DIR" || exit 3
# The archive's root is the contents of apps/web/src.
if ! tar -xzf "$ARCHIVE" -C "$SRC_DIR"; then
  echo "fetch-donor: the archive would not extract." >&2
  exit 3
fi
printf '%s\n' "$DONOR_SHA256" > "$STAMP"

echo "fetch-donor: .donor/apps/web/src is there (${DONOR_COMMIT:0:9}, $(find "$SRC_DIR" -type f | wc -l | tr -d ' ') files)."
