#!/bin/bash
#
# The one stamp for the version. It writes the same version into root
# package.json, packages/quilltap/package.json and the README badge; nothing
# else writes those three fields. It never touches package-lock.json.
#
#   scripts/update_version.sh
#       Works the version out from the branch and the commit count: `dev` on
#       main and feature branches, `bugfix` on bugfix, the bare base version on
#       release. /commit runs this form.
#
#   scripts/update_version.sh --set <version>
#       Writes exactly <version>: X.Y.Z (green badge), X.Y.Z-dev.N or
#       X.Y.Z-bugfix.N (yellow badge). No branch or commit-count logic. Anything
#       else exits 1 having written nothing. The release steps in
#       .claude/commands/tag-for-release.md run this form.

set -euo pipefail

if [[ "$OSTYPE" == "darwin"* ]]; then
  SED_INPLACE=(-i '')
else
  SED_INPLACE=(-i)
fi

# Writes $1 into the three version fields, with $2 as the badge colour.
write_version() {
  local new_version="$1"
  local badge_color="$2"

  sed "${SED_INPLACE[@]}" -E "s/\"version\": \"[^\"]+\"/\"version\": \"$new_version\"/" package.json

  # Sync version to the quilltap npm package (thin CLI launcher)
  if [ -f packages/quilltap/package.json ]; then
    sed "${SED_INPLACE[@]}" -E "s/\"version\": \"[^\"]+\"/\"version\": \"$new_version\"/" packages/quilltap/package.json
  fi

  if [ -f README.md ]; then
    local badge_version
    badge_version=$(echo "$new_version" | sed 's/-/--/g')
    sed "${SED_INPLACE[@]}" -E "s|badge/version-[^]]+\.svg|badge/version-$badge_version-$badge_color.svg|" README.md
  fi
}

if [ "$#" -gt 0 ]; then
  if [ "$1" != "--set" ]; then
    echo "❌ Unknown argument '$1'. Usage: scripts/update_version.sh [--set <version>]" >&2
    exit 1
  fi
  if [ "$#" -ne 2 ]; then
    echo "❌ --set takes exactly one version: X.Y.Z, X.Y.Z-dev.N or X.Y.Z-bugfix.N" >&2
    exit 1
  fi

  SET_VERSION="$2"
  if [[ "$SET_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    SET_COLOR="green"
  elif [[ "$SET_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+-(dev|bugfix)\.[0-9]+$ ]]; then
    SET_COLOR="yellow"
  else
    echo "❌ '$SET_VERSION' is not X.Y.Z, X.Y.Z-dev.N or X.Y.Z-bugfix.N; nothing written." >&2
    exit 1
  fi

  if [ ! -f package.json ]; then
    echo "❌ No package.json here; run from the repository root. Nothing written." >&2
    exit 1
  fi

  write_version "$SET_VERSION" "$SET_COLOR"
  echo "✅ Version set: $SET_VERSION (--set)"
  exit 0
fi

CURRENT_VERSION=$(grep -m1 '"version"' package.json | sed 's/.*"\([^"]*\)".*/\1/')
BASE_VERSION=$(echo "$CURRENT_VERSION" | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+).*/\1/')
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
BASE_VERSION_FIRST_COMMIT=""

while IFS= read -r commit_hash; do
  VERSION_AT_COMMIT=$(git show "$commit_hash:package.json" 2>/dev/null | grep -m1 '"version"' | sed 's/.*"\([^"]*\)".*/\1/' || echo "")
  COMMIT_BASE=$(echo "$VERSION_AT_COMMIT" | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+).*/\1/')

  if [ "$COMMIT_BASE" = "$BASE_VERSION" ]; then
    PARENT_COMMIT="${commit_hash}^"
    PARENT_VERSION=$(git show "$PARENT_COMMIT:package.json" 2>/dev/null | grep -m1 '"version"' | sed 's/.*"\([^"]*\)".*/\1/' || echo "")
    PARENT_BASE=$(echo "$PARENT_VERSION" | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+).*/\1/')

    if [ "$PARENT_BASE" != "$BASE_VERSION" ]; then
      BASE_VERSION_FIRST_COMMIT="$commit_hash"
      break
    fi
  fi
done < <(git log --format="%h" -- package.json 2>/dev/null)

if [ -n "$BASE_VERSION_FIRST_COMMIT" ]; then
  COMMIT_COUNT=$(git rev-list --count "$BASE_VERSION_FIRST_COMMIT"..HEAD 2>/dev/null || echo "0")
else
  COMMIT_COUNT=0
fi

if [[ "$CURRENT_BRANCH" == "release" || "$CURRENT_BRANCH" == release/* ]]; then
  CHANNEL=""
  BADGE_COLOR="green"
elif [[ "$CURRENT_BRANCH" == "bugfix" || "$CURRENT_BRANCH" == bugfix/* ]]; then
  CHANNEL="bugfix"
  BADGE_COLOR="yellow"
else
  # main and every feature/session branch share the dev channel, so a version
  # never carries a branch name into package.json or the README badge.
  CHANNEL="dev"
  BADGE_COLOR="yellow"
fi

if [ -z "$CHANNEL" ]; then
  NEW_VERSION="$BASE_VERSION"
else
  # The commit count is a function of HEAD, so it cannot advance when HEAD does
  # not: re-running the script, amending, or amending in a fast-forwarded branch
  # commit all recompute the same number. Worse, amending stamps HEAD's own
  # distance into the commit at that distance, which leaves every later
  # pre-commit run reproducing the stored number for good. Treat the count as a
  # floor and force a strict increase over whatever is already recorded for this
  # same base and channel, so running the script always bumps.
  PREFIX="$BASE_VERSION-$CHANNEL."
  GUARDED_FROM=""

  if [[ "$CURRENT_VERSION" == "$PREFIX"* ]]; then
    CURRENT_SUFFIX="${CURRENT_VERSION#"$PREFIX"}"

    if [[ "$CURRENT_SUFFIX" =~ ^[0-9]+$ ]] && [ "$COMMIT_COUNT" -le "$CURRENT_SUFFIX" ]; then
      GUARDED_FROM="$COMMIT_COUNT"
      COMMIT_COUNT=$((CURRENT_SUFFIX + 1))
    fi
  fi

  NEW_VERSION="$PREFIX$COMMIT_COUNT"
fi

write_version "$NEW_VERSION" "$BADGE_COLOR"

echo "✅ Version set: $NEW_VERSION (base: $BASE_VERSION, branch: $CURRENT_BRANCH)"

if [ -n "${GUARDED_FROM:-}" ]; then
  echo "   ↑ commit count was $GUARDED_FROM, not ahead of the recorded $CURRENT_VERSION — stepped past it instead."
fi
