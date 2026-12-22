#!/bin/bash
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "Usage: $0 <new-version>"
  echo "Example: $0 3.0.1"
  exit 1
fi

NEW_VER="$1"
CURRENT_VER=$(node -p "require('./package.json').version")

echo "Bumping version: v$CURRENT_VER → v$NEW_VER"

# package.json
node -e "
const p = require('./package.json');
p.version = '$NEW_VER';
require('fs').writeFileSync('./package.json', JSON.stringify(p, null, 2) + '\n');
"

# Plugin manifests (keep them in sync)
for PJ in ./plugin.json ./.claude-plugin/plugin.json; do
  [ -f "$PJ" ] || continue
  node -e "
  const fs = require('fs');
  const p = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
  p.version = '$NEW_VER';
  fs.writeFileSync(process.argv[1], JSON.stringify(p, null, 2) + '\n');
  " "$PJ"
done

# docs/index.html (only if it carries the version string)
if [ -f docs/index.html ]; then
  sed -i '' "s|v$CURRENT_VER|v$NEW_VER|g" docs/index.html
fi

echo "✅ Version bumped to v$NEW_VER in package.json, plugin manifests and docs/index.html"
