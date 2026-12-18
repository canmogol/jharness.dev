#!/usr/bin/env bash
# The demo video's tools (spec 208, D-237). Sourced by make.sh; `scripts/demo/tools.sh vhs` alone prints the VHS to use.
#
# VHS is the only tool these scripts download: its pinned release, checked against the SHA-256 from the release's
# checksums.txt, into ${XDG_CACHE_HOME:-~/.cache}/jharness-demo/vhs-VERSION/. A `vhs` already on PATH is used only when it
# is this version. ttyd (which VHS drives), ffmpeg, Node and Playwright come from the system: demo_tools_check names
# each one missing and how to get it, and prints the versions found.

VHS_VERSION=2.0.1

# Each release archive's SHA-256, from https://github.com/charmbracelet/vhs/releases/download/v2.0.1/checksums.txt
vhs_sha256() {
  case "$1" in
    Linux_x86_64) echo 3924d3e9fc9ae84704171475c4bc3d139a22b292025ed9d1c26dca1bd73ae9f2 ;;
    Linux_arm64) echo 40dd3f91461e95c20193bbec9b76089d1c164638a883e1cc9c83b588036f77a0 ;;
    Darwin_arm64) echo fd6ebdca9c4d824926c6eaf1d52c3ab164d47b122bcd155dbcb5bb8d0c5d0438 ;;
    *) return 1 ;;
  esac
}

# The release asset's platform part for this machine, or nothing.
vhs_platform() {
  local os arch
  os=$(uname -s)
  arch=$(uname -m)
  case "$os/$arch" in
    Linux/x86_64) echo Linux_x86_64 ;;
    Linux/aarch64 | Linux/arm64) echo Linux_arm64 ;;
    Darwin/arm64) echo Darwin_arm64 ;;
    *) return 1 ;;
  esac
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# Prints the path of a VHS at VHS_VERSION, downloading and checking it once if needed. Fails with the reason.
vhs_path() {
  local found platform want dir tarball
  found=$(command -v vhs 2>/dev/null || true)
  if [ -n "$found" ] && [[ "$("$found" --version 2>/dev/null || true)" == *"v$VHS_VERSION "* ]]; then
    echo "$found"
    return 0
  fi
  platform=$(vhs_platform) || { echo "tools.sh: no VHS $VHS_VERSION release for $(uname -s) $(uname -m)" >&2; return 1; }
  want=$(vhs_sha256 "$platform")
  dir="${XDG_CACHE_HOME:-$HOME/.cache}/jharness-demo/vhs-$VHS_VERSION"
  if [ -x "$dir/vhs" ]; then
    echo "$dir/vhs"
    return 0
  fi
  command -v curl >/dev/null 2>&1 || { echo "tools.sh: curl is needed to download VHS" >&2; return 1; }
  mkdir -p "$dir"
  tarball="$dir/vhs_${VHS_VERSION}_$platform.tar.gz"
  curl -fsSL -o "$tarball" "https://github.com/charmbracelet/vhs/releases/download/v$VHS_VERSION/vhs_${VHS_VERSION}_$platform.tar.gz" \
    || { echo "tools.sh: couldn't download VHS $VHS_VERSION" >&2; return 1; }
  if [ "$(sha256_of "$tarball")" != "$want" ]; then
    rm -f "$tarball"
    echo "tools.sh: the VHS $VHS_VERSION download doesn't match its SHA-256; nothing was installed" >&2
    return 1
  fi
  tar -xzf "$tarball" -C "$dir" --strip-components=1 "vhs_${VHS_VERSION}_$platform/vhs" \
    || { echo "tools.sh: couldn't unpack VHS" >&2; return 1; }
  rm -f "$tarball"
  echo "$dir/vhs"
}

# Finds Playwright the way scripts/viewer-check.mjs does: a local or global npm install. Prints its folder.
playwright_path() {
  node -e '
    const { createRequire } = require("node:module");
    const { execSync } = require("node:child_process");
    const path = require("node:path");
    const tries = [process.cwd() + "/"];
    try { tries.push(path.join(execSync("npm root -g", { encoding: "utf8" }).trim(), "/")); } catch {}
    for (const t of tries) {
      try { console.log(path.dirname(createRequire(t).resolve("playwright/package.json"))); process.exit(0); } catch {}
    }
    process.exit(1);' 2>/dev/null
}

# Checks every tool make.sh needs, naming each missing one and how to get it; prints the versions. Sets VHS.
demo_tools_check() {
  local missing=0
  if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
    echo "missing: ffmpeg and ffprobe (apt install ffmpeg, or brew install ffmpeg)" >&2
    missing=1
  fi
  if ! command -v ttyd >/dev/null 2>&1; then
    echo "missing: ttyd, which VHS drives (apt install ttyd, brew install ttyd, or https://github.com/tsl0922/ttyd/releases)" >&2
    missing=1
  fi
  if ! command -v tmux >/dev/null 2>&1; then
    echo "missing: tmux, which runs the Web UI take's session (apt install tmux, or brew install tmux)" >&2
    missing=1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "missing: Node 20 or newer (https://nodejs.org, or nvm)" >&2
    missing=1
  elif ! PLAYWRIGHT_DIR=$(playwright_path); then
    echo "missing: Playwright with Chromium (npm install -g playwright && npx playwright install chromium)" >&2
    missing=1
  fi
  if [ "$missing" = 0 ] && ! VHS=$(vhs_path); then
    echo "missing: VHS $VHS_VERSION (the download above failed)" >&2
    missing=1
  fi
  [ "$missing" = 0 ] || return 1
  export PLAYWRIGHT_DIR VHS
  echo "tools: VHS $VHS_VERSION, $(ffmpeg -version | head -1 | cut -d' ' -f1-3), ttyd $(ttyd --version 2>&1 | awk '{print $NF}'), Node $(node --version), Playwright $(node -p "require('$PLAYWRIGHT_DIR/package.json').version")"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  case "${1:-}" in
    vhs) vhs_path ;;
    *) echo "usage: scripts/demo/tools.sh vhs" >&2; exit 2 ;;
  esac
fi
