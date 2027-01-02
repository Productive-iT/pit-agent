#!/bin/bash
# ============================================================
# PIT Agent - Linux Build Script
# Builds an AppImage and a .deb package into release/
# ============================================================
# @author Virender Dhiman
# @project PIT Agent
# @license Proprietary. See LICENSE.

set -euo pipefail
cd "$(dirname "$0")/.."

if ! node -e 'const v = process.versions.node.split(".").map(Number); const ok = (v[0] === 22 && (v[1] > 22 || (v[1] === 22 && v[2] >= 2))) || (v[0] === 24 && v[1] >= 15) || v[0] >= 26; process.exit(ok ? 0 : 1)'; then
  echo "ERROR: Building PIT Agent requires Node.js 22.22.2+ or 24.15+ or 26+ (found $(node -v))."
  exit 1
fi

VERSION=$(node -p "require('./package.json').version")

echo ""
echo "  ========================================"
echo "   PIT Agent ${VERSION} - Linux Build"
echo "  ========================================"
echo ""
echo "Node $(node -v) (22.22.2+ or 24.15+ or 26+ required). Running the AppImage later needs the host fuse package (libfuse2 + fusermount) and unprivileged user namespaces (no --no-sandbox)."
echo ""

echo "[1/7] Cleaning previous builds..."
rm -rf release dist dist-electron

echo "[2/7] Installing dependencies..."
npm install

echo "[3/7] Running tests..."
npm test || { echo "ERROR: Tests failed. Fix them before packaging."; exit 1; }

echo "[4/7] Running TypeScript typecheck..."
npm run lint || { echo "ERROR: Typecheck failed. Fix errors before building."; exit 1; }

echo "[5/7] Building renderer and Electron main process..."
npm run build || { echo "ERROR: Build failed."; exit 1; }

echo ""
echo "[6/7] Packaging with electron-builder (AppImage + deb)..."
npx electron-builder --linux --publish never || { echo "ERROR: electron-builder failed."; exit 1; }

echo "[7/7] Writing SHA-256 checksums..."
npm run checksums || { echo "ERROR: Checksum generation failed."; exit 1; }

echo ""
echo "  ========================================"
echo "   BUILD COMPLETE"
echo "  ========================================"
echo ""
echo "  Output (release/):"
echo "    - PIT Agent-${VERSION}.AppImage"
echo "    - vd-agent_${VERSION}_amd64.deb"
echo "    - SHA256SUMS.txt   (checksums to publish with the release)"
echo ""
echo "  Before publishing, follow docs/RELEASE_CHECKLIST.md"
echo ""
