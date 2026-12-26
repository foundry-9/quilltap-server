#!/usr/bin/env bash
# Copies a release's notes (docs/releases/X.Y.Z.md) to the places outside this
# repository that keep a copy: the website's checkout beside this one, and
# anywhere else the person cutting the release has listed.
#
# Where they go is RELEASE_NOTES_DESTINATIONS, read from .env.local at the
# repository root (or from the environment, which wins). It is a colon-separated
# list of destination file paths, like PATH:
#
#   {version}  becomes the release version, so "v{version}.md" renames the file
#   ~/         at the start of a path is the home directory
#   a relative path is relative to the repository root
#
# With no setting, the one destination is the website checkout:
#   ../quilltap-website/src/content/releases/{version}.md
# Set it to an empty string to copy nowhere. See .env.example.
#
# A destination whose folder does not exist is skipped with a note, not created:
# a machine without the website checkout (or without the notes vault) simply
# has nowhere to put that copy. The script never commits or pushes anything in
# the place it copies to.
#
# Usage:
#   scripts/copy-release-notes.sh X.Y.Z            copy that release's notes
#   scripts/copy-release-notes.sh --dry-run X.Y.Z  say what would be copied
#
# Exits 1 if the notes file is missing or a copy fails; a skipped destination
# is not a failure.
set -uo pipefail

DEFAULT_DESTINATIONS='../quilltap-website/src/content/releases/{version}.md'

dry_run=false
version=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=true ;;
    -h|--help) sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "copy-release-notes: unknown option $arg" >&2; exit 2 ;;
    *) version=$arg ;;
  esac
done

if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: scripts/copy-release-notes.sh [--dry-run] X.Y.Z" >&2
  exit 2
fi

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel) || exit 1
source_file="$root/docs/releases/$version.md"
if [ ! -f "$source_file" ]; then
  echo "copy-release-notes: no release notes at docs/releases/$version.md" >&2
  exit 1
fi

# The environment wins; otherwise the last assignment in .env.local; otherwise
# the default. The file is read, never sourced: it holds the server's settings
# too, and nothing in it should run here.
if [ -n "${RELEASE_NOTES_DESTINATIONS+set}" ]; then
  destinations=$RELEASE_NOTES_DESTINATIONS
else
  destinations=$DEFAULT_DESTINATIONS
  env_file="$root/.env.local"
  if [ -f "$env_file" ]; then
    line=$(grep -E '^[[:space:]]*(export[[:space:]]+)?RELEASE_NOTES_DESTINATIONS=' "$env_file" | tail -n1)
    if [ -n "$line" ]; then
      value=${line#*=}
      value=${value%$'\r'}
      case "$value" in
        \"*\") value=${value#\"}; value=${value%\"} ;;
        \'*\') value=${value#\'}; value=${value%\'} ;;
      esac
      destinations=$value
    fi
  fi
fi

if [ -z "$destinations" ]; then
  echo "copy-release-notes: RELEASE_NOTES_DESTINATIONS is empty, nothing to copy"
  exit 0
fi

failed=0
IFS=':' read -r -a entries <<< "$destinations"
for entry in "${entries[@]}"; do
  # Trim surrounding spaces, so a list may be written "a : b".
  entry="${entry#"${entry%%[![:space:]]*}"}"
  entry="${entry%"${entry##*[![:space:]]}"}"
  [ -z "$entry" ] && continue

  dest=${entry//\{version\}/$version}
  case "$dest" in
    "~/"*) dest="$HOME/${dest#"~/"}" ;;
    /*) ;;
    *) dest="$root/$dest" ;;
  esac
  # Named a folder rather than a file: keep the notes' own filename.
  [ -d "$dest" ] && dest="${dest%/}/$version.md"

  dest_dir=$(dirname "$dest")
  if [ ! -d "$dest_dir" ]; then
    echo "skipped  $dest (no folder $dest_dir)"
    continue
  fi
  if [ -f "$dest" ] && cmp -s "$source_file" "$dest"; then
    echo "current  $dest"
    continue
  fi
  if $dry_run; then
    echo "would copy to  $dest"
    continue
  fi
  if cp "$source_file" "$dest"; then
    echo "copied   $dest"
  else
    echo "copy-release-notes: could not write $dest" >&2
    failed=1
  fi
done

exit $failed
