#!/usr/bin/env bash
# Rebuild the vendored @enterprise-ui/react tarball from a local ENTERPRISE-UI checkout.
# Usage: scripts/update-enterprise-ui.sh [path-to-ENTERPRISE-UI]   (default: ../ENTERPRISE-UI)
set -euo pipefail
src="${1:-../ENTERPRISE-UI}"
here="$(cd "$(dirname "$0")/.." && pwd)"
(cd "$src" && npm ci && npm run build:lib && rm -f enterprise-ui-react-*.tgz && npm pack --silent)
cp "$src"/enterprise-ui-react-*.tgz "$here/vendor/"
(cd "$here" && npm install)
