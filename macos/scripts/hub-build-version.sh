#!/bin/bash
# Sparkle compares CFBundleVersion, not the marketing version. A letter suffix
# sorts before the corresponding stable version; a hyphen suffix is ignored.
set -euo pipefail
if [[ $# != 1 || ! "$1" =~ ^v?([0-9]+\.[0-9]+\.[0-9]+)(-[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?$ ]]; then
  echo "Release tag must be a three-part version with an optional prerelease suffix." >&2
  exit 1
fi
version="${BASH_REMATCH[1]}"
if [[ -n "${BASH_REMATCH[2]}" ]]; then
  version="${version}b1"
fi
printf '%s\n' "$version"
