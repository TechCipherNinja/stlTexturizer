#!/bin/sh
# Usage: ./set-github-user.sh <your-github-username>
# Fills your GitHub username into the Umbrel app manifest and compose file.
set -eu
[ $# -eq 1 ] || { echo "usage: $0 <github-username>" >&2; exit 1; }
USER_LC=$(printf '%s' "$1" | tr 'A-Z' 'a-z')   # GHCR image names must be lowercase
sed -i.bak "s|YOUR_GITHUB_USER/bumpmesh|$USER_LC/bumpmesh|g; s|YOUR_GITHUB_USER|$1|g" \
  maker-bumpmesh/umbrel-app.yml maker-bumpmesh/docker-compose.yml
rm -f maker-bumpmesh/*.bak
echo "Done. Commit and push the change."
