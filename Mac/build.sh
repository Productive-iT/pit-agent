#!/bin/bash
# ============================================================
# PIT Agent - macOS Build Script
# Builds a .dmg installer and a .zip archive into release/
# ============================================================
# @author Virender Dhiman
# @project PIT Agent
# @license Proprietary. See LICENSE.

set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")

echo ""
echo "  ========================================"
echo "   PIT Agent ${VERSION} - macOS Build"
echo "  ========================================"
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

# Signing: CSC_LINK + CSC_KEY_PASSWORD (or CSC_NAME). Notarization: APPLE_ID /
# APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID (skipped cleanly when absent).
# See docs/macos-build.md.
echo ""
echo "[6/7] Packaging with electron-builder (DMG + ZIP, x64 + arm64)..."
node scripts/run-electron-builder-mac.mjs || { echo "ERROR: electron-builder failed."; exit 1; }

echo "[7/7] Writing SHA-256 checksums..."
npm run checksums || { echo "ERROR: Checksum generation failed."; exit 1; }

echo ""
echo "  ========================================"
echo "   BUILD COMPLETE"
echo "  ========================================"
echo ""
echo "  Output (release/):"
echo "    - PIT Agent-${VERSION}.dmg       (installer)"
echo "    - PIT Agent-${VERSION}-mac.zip   (archive)"
echo "    - SHA256SUMS.txt                (checksums to publish with the release)"
echo ""
echo "  Before publishing, follow docs/RELEASE_CHECKLIST.md"
echo ""

open release
