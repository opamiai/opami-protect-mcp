#!/usr/bin/env bash
# Usage: scripts/vendor-sdk.sh <path-to-js-sdk-checkout>
# Builds the opami-protect JS SDK, vendors its tarball into vendor/, and keeps
# package.json on a caret range (^<version>) while the lockfile resolves to the tarball.
set -euo pipefail
sdk="${1:?usage: vendor-sdk.sh <path-to-js-sdk-checkout>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/vendor"
mkdir -p "$dest"
cd "$sdk"
npm ci
npm run build
tgz="$(npm pack --silent | tail -n 1)"
sdk_dir="$(pwd)"
cd "$root"
rm -f "$dest"/opami-protect-*.tgz
mv "$sdk_dir/$tgz" "$dest/$tgz"
version="$(tar -xzOf "$dest/$tgz" package/package.json | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).version')"
npm install --offline --no-audit --no-fund "./vendor/$tgz"
npm pkg set "dependencies.opami-protect=^$version"
npm install --offline --no-audit --no-fund
echo "opami-protect -> ^$version (vendor/$tgz)"
