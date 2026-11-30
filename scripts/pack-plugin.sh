#!/usr/bin/env bash
set -euo pipefail
test -f paseo-plugin.json
mkdir -p release-package
npm pack --json --pack-destination release-package > release-package/npm-pack.json
package_file="$(node -p "require('./release-package/npm-pack.json')[0].filename")"
tar -tzf "release-package/$package_file" > release-package/npm-pack-contents.txt
grep -Fxq 'package/paseo-plugin.json' release-package/npm-pack-contents.txt
if grep -Eiq '(^|/)(\.env([./]|$)|\.git/|\.paseo/|\.grok/|node_modules/|grok(\.exe)?$)|\.(pem|key|par|db|sqlite3?)$' release-package/npm-pack-contents.txt; then
  echo 'npm tarball contains a forbidden runtime artifact' >&2
  exit 1
fi
