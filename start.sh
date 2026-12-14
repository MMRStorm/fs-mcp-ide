#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERREUR] Node.js 18+ est requis : https://nodejs.org"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installation des dépendances (première fois uniquement)..."
  npm install
fi

exec node src/launch.js "$@"
