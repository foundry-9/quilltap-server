#!/usr/bin/env bash
# Unpublishes old prerelease versions of the `quilltap` CLI from npm.
# The npm half of /remove-old-dev-tags (.claude/commands/remove-old-dev-tags.md).
#
# Usage: scripts/npm-unpublish-prereleases.sh [dev|bugfix] [all] [--keep X.Y.Z-label.N ...]
#
#   dev | bugfix   which prerelease label to sweep (default: dev)
#   all            keep nothing; if the `dev` dist-tag points at a doomed version, remove it first
#   --keep V       keep this version too (the tag /remove-old-dev-tags kept); repeatable
#
# In the default mode, whatever the `dev` dist-tag points at is always kept. It stops
# if npm cannot be read, or reports no dev tag for the dev label and no --keep is given.
# Bare X.Y.Z versions, the `latest` dist-tag and the other label are never touched.
#
# Run it yourself, in a real terminal, signed in with `npm login`. npm asks for a
# browser approval on each unpublish ("Press ENTER to open in the browser..."); the
# script presses ENTER for you through `expect`, so you only approve in the browser.
# Ticking npm's "skip two-factor for 5 minutes" there saves most of the approvals.
#
# It rebuilds the list from npm every run, so it is safe to stop (Ctrl-C) and rerun.

set -u
PKG=quilltap
LABEL=dev
MODE=default
KEEP_VERSIONS=""

while [ $# -gt 0 ]; do
  case "$1" in
    dev|bugfix) LABEL="$1" ;;
    all) MODE=all ;;
    --keep) shift; KEEP_VERSIONS="$KEEP_VERSIONS ${1:?--keep needs a version}" ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown argument: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done

command -v expect >/dev/null || { echo "expect is not installed." >&2; exit 1; }
if ! npm whoami >/dev/null 2>&1; then
  echo "Not signed in to npm. Run 'npm login' first." >&2; exit 1
fi

# The dev dist-tag decides what the default mode keeps, and an unpublish cannot be
# undone, so a failed lookup stops the run rather than reading as "no dev tag".
if ! DEV_TAG=$(npm view "$PKG" dist-tags.dev); then
  echo "Could not read the dev dist-tag from npm (see the error above); stopping before anything is unpublished." >&2
  exit 1
fi
if [ "$MODE" = default ] && [ "$LABEL" = dev ] && [ -z "$DEV_TAG" ] && [ -z "${KEEP_VERSIONS// /}" ]; then
  echo "npm reports no dev dist-tag, so the default mode has nothing it knows to keep; stopping." >&2
  echo "Name the version to keep with --keep X.Y.Z-dev.N, or use 'all' to keep nothing." >&2
  exit 1
fi
if [ "$MODE" = all ]; then
  KEEP_VERSIONS=""
else
  KEEP_VERSIONS="$KEEP_VERSIONS $DEV_TAG"
fi

ALL_OF_LABEL=$(npm view "$PKG" versions --json \
  | grep -oE "\"[0-9]+\.[0-9]+\.[0-9]+-${LABEL}\.[0-9]+\"" | tr -d '"' | sort -V)
DOOMED=""
for v in $ALL_OF_LABEL; do
  case " $KEEP_VERSIONS " in *" $v "*) continue ;; esac
  DOOMED="$DOOMED $v"
done
COUNT=$(echo $DOOMED | wc -w | tr -d ' ')

echo "Label: $LABEL   Mode: $MODE"
echo "Keeping: $(echo $KEEP_VERSIONS)"
echo "dist-tags: dev=$DEV_TAG"
if [ "$COUNT" -eq 0 ]; then echo "Nothing to unpublish."; exit 0; fi
echo "$COUNT versions to unpublish: $(echo $DOOMED | cut -d' ' -f1) ... $(echo $DOOMED | awk '{print $NF}')"
printf "Go ahead? [y/N] "
read -r answer
case "$answer" in y|Y|yes) ;; *) echo "Stopped."; exit 0 ;; esac

if [ "$MODE" = all ] && [ -n "$DEV_TAG" ]; then
  case " $DOOMED " in *" $DEV_TAG "*)
    echo "Removing the dev dist-tag (it points at $DEV_TAG, which is being unpublished)"
    npm dist-tag rm "$PKG" dev || { echo "Could not remove the dev dist-tag; stopping." >&2; exit 1; }
  ;; esac
fi

LOG=$(mktemp -t npm-unpublish.XXXXXX)
trap 'rm -f "$LOG"' EXIT

# Unpublish one version inside a pseudo-terminal, pressing ENTER at npm's browser prompt.
# Exit status is npm's own. The version goes in through the environment: `expect -c`
# reads extra arguments as script files, not as $argv.
one() {
  : > "$LOG"
  NPM_TARGET="$1" NPM_LOG="$LOG" expect -c '
    set timeout 300
    log_file -a $env(NPM_LOG)
    spawn npm unpublish $env(NPM_TARGET)
    expect {
      -re {ENTER} { sleep 0.3; send "\r"; exp_continue }
      eof
    }
    catch wait result
    exit [lindex $result 3]
  '
}

DONE=0; REFUSED=""; FAILED=""; streak=0
for v in $DOOMED; do
  if one "$PKG@$v"; then
    echo "unpublished $v"; DONE=$((DONE+1)); streak=0
  elif grep -qE 'E40[35]' "$LOG" && ! grep -q 'EOTP' "$LOG"; then
    # npm's unpublish policy (older than 72h with dependents, downloads or co-owners): don't retry
    echo "REFUSED $v (npm policy)"; REFUSED="$REFUSED $v"; streak=0
  else
    echo "FAILED $v"; FAILED="$FAILED $v"; streak=$((streak+1))
    if [ "$streak" -ge 3 ]; then echo "3 failures in a row; stopping. Rerun to pick up where this left off."; break; fi
  fi
done

echo
echo "Unpublished: $DONE"
[ -n "$REFUSED" ] && echo "Refused by npm policy:$REFUSED"
[ -n "$FAILED" ] && echo "Failed:$FAILED"
echo "Left of the $LABEL label: $(npm view "$PKG" versions --json | grep -cE -- "-${LABEL}\.")"
npm view "$PKG" dist-tags
