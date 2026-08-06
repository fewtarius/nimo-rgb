#!/bin/bash
# update-version.sh - sync VERSION into package.json and plugin.json.
#
# Reads the canonical version from the VERSION file and writes it into
# every other place that records a version (package.json, plugin.json).
# Run before tagging a release. If the VERSION file does not exist,
# falls back to the latest git tag and increments the patch component.
#
# Usage:
#   ./update-version.sh              # read VERSION, write everywhere
#   ./update-version.sh 0.4.0        # override VERSION with explicit arg

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION_FILE="$SCRIPT_DIR/VERSION"

# Accept explicit override, then VERSION file, then latest git tag.
if [ -n "${1:-}" ]; then
    VERSION="$1"
elif [ -f "$VERSION_FILE" ]; then
    VERSION=$(cat "$VERSION_FILE" | tr -d '\n\r')
else
    tag=$(git -C "$SCRIPT_DIR" describe --tags --abbrev=0 2>/dev/null | sed 's/^v//' || true)
    if [ -z "$tag" ]; then
        echo "ERROR: no VERSION file, no git tag, no explicit argument" >&2
        exit 1
    fi
    VERSION="$tag"
fi

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "ERROR: version '$VERSION' is not semver (X.Y.Z)" >&2
    exit 1
fi

echo "Version: $VERSION"

# package.json (jq if available, sed fallback)
for manifest in "$SCRIPT_DIR/package.json" "$SCRIPT_DIR/plugin.json"; do
    [ -f "$manifest" ] || continue
    if command -v jq >/dev/null 2>&1; then
        tmp=$(mktemp)
        jq --arg v "$VERSION" '.version = $v' "$manifest" > "$tmp" && mv "$tmp" "$manifest"
    else
        sed -i "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" "$manifest"
    fi
    echo "  synced $manifest"
done

# Write back to VERSION file so the file matches what we just published.
echo "$VERSION" > "$VERSION_FILE"
echo "  wrote $VERSION_FILE"
