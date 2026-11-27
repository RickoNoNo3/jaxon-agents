#!/bin/sh
set -eu
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 22.19.0 or newer is required: https://nodejs.org" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<22||(a===22&&b<19))process.exit(1)' || { echo "Node.js 22.19.0 or newer is required." >&2; exit 1; }
npm ci --include=dev
npm run build
exec node dist/index.js console
