#!/usr/bin/env bash
# Makes the jharness.dev demo videos (spec 208, D-237, D-238): the same task done in the terminal UI and in the Web UI,
# each recorded on its own with Claude as the model. Run on request and before a release whose UI changed; never in CI
# (it needs a key and costs a few cents a take). docs/testing/manual-checks.md says when and how.
#
#   ANTHROPIC_API_KEY=... scripts/demo/make.sh [tui|web]...     (both takes when none is named)
#
# Settings, from the environment:
#   JHARNESS             the jharness to record (default: jharness on PATH)
#   DEMO_MODEL           the Claude model (default claude-opus-5-5, D-241)
#   DEMO_PRICE           the model's price as JSON (known for claude-sonnet-5-5 and claude-opus-5-5)
#   DEMO_CRF             VP9 and H.264 quality, higher is smaller (default 40 and 30; set as "VP9,H264")
#   DEMO_FPS             frames per second of the output (default 15)
#   DEMO_POSTER_QUALITY  the WebP poster's quality (default 70)
#   DEMO_WORK            scratch folder (default ${XDG_CACHE_HOME:-~/.cache}/jharness-demo/work)
#
# Each take runs in the clean setting (scripts/demo/clean-env.sh): a fresh HOME, user demo, the project copied to
# /tmp/jharness-demo/shop, permission mode ask. A take whose end check fails (scripts/demo/check.py end) is thrown away
# and tried again, at most 3 times. Writes website/media/demo-{tui,web}.{webm,mp4,webp} and prints each take's cost.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
MEDIA="$REPO/website/media"
ROOT=/tmp/jharness-demo
TRIES=3
MODEL=${DEMO_MODEL:-claude-opus-5-5}
FPS=${DEMO_FPS:-15}
CRF=${DEMO_CRF:-40,30}
CRF_VP9=${CRF%,*}
CRF_H264=${CRF#*,}
POSTER_QUALITY=${DEMO_POSTER_QUALITY:-70}
WORK=${DEMO_WORK:-${XDG_CACHE_HOME:-$HOME/.cache}/jharness-demo/work}
# Prices in US dollars per million tokens, so /usage can show each take's cost; DEMO_PRICE sets them for another model.
case "$MODEL" in
  claude-sonnet-5-5) default_price='{"input": 2, "output": 10, "cacheRead": 0.1, "cacheWrite": 2.5}' ;;
  claude-opus-5-5) default_price='{"input": 4, "output": 20, "cacheRead": 0.2, "cacheWrite": 5}' ;;
  *) default_price='{}' ;;
esac
PRICE=${DEMO_PRICE:-$default_price}

# shellcheck source=scripts/demo/tools.sh
. "$HERE/tools.sh"

die() {
  echo "make.sh: $*" >&2
  exit 1
}

takes=("$@")
[ ${#takes[@]} -gt 0 ] || takes=(tui web)
for t in "${takes[@]}"; do
  case "$t" in tui | web) ;; *) die "unknown take $t; give tui, web or nothing for both" ;; esac
done

# Everything missing at once, before anything runs.
[ -n "${ANTHROPIC_API_KEY:-}" ] || die "ANTHROPIC_API_KEY isn't set: the takes use Claude (export it in this shell; it is never shown or written)"
command -v python3 >/dev/null 2>&1 || die "python3 is needed for the checks"
JHARNESS=${JHARNESS:-$(command -v jharness || true)}
[ -n "$JHARNESS" ] && [ -x "$JHARNESS" ] || die "no jharness: install it (scripts/install.sh) or set JHARNESS to a build"
demo_tools_check || die "install what is missing above, then run make.sh again"
command -v npm >/dev/null 2>&1 || die "npm is needed: the agent runs the demo project's test with it"
JHARNESS=$(cd "$(dirname "$JHARNESS")" && pwd)/$(basename "$JHARNESS")
export JHARNESS

mkdir -p "$WORK/bin" "$WORK/tmp" "$MEDIA"
# The recording's tools on the clean PATH: VHS, ttyd and Playwright's Chromium (which VHS drives, so it downloads none).
ln -sf "$VHS" "$WORK/bin/vhs"
ln -sf "$(command -v ttyd)" "$WORK/bin/ttyd"
ln -sf "$(command -v ffmpeg)" "$WORK/bin/ffmpeg"
ln -sf "$(node -p "require('$PLAYWRIGHT_DIR').chromium.executablePath()")" "$WORK/bin/chromium"
export DEMO_BIN="$WORK/bin" DEMO_TMP="$WORK/tmp" PLAYWRIGHT_DIR

# A fresh clean setting: HOME with the demo's settings, the project copy (a git repository), trusted, and npm test
# allowed for the project (the edit is the question the video shows).
prepare() {
  rm -rf "$ROOT"
  mkdir -p "$ROOT/demo/.jharness"
  cp -R "$HERE/project" "$ROOT/shop"
  git -C "$ROOT/shop" init -q -b main
  git -C "$ROOT/shop" add -A
  git -C "$ROOT/shop" -c user.name=demo -c user.email=demo@example.com -c commit.gpgSign=false commit -qm "A shop"
  python3 -I - "$ROOT" "$MODEL" "$PRICE" "$(command -v npm)" <<'EOF'
import hashlib, json, os, re, sys
root, model, price, npm = sys.argv[1:]
home = os.path.join(root, "demo", ".jharness")
project = os.path.realpath(os.path.join(root, "shop"))
profile = {"provider": "anthropic", "model": model}
if json.loads(price):
    profile["price"] = json.loads(price)
with open(os.path.join(home, "settings.json"), "w") as f:
    json.dump({"model": "claude", "models": {"claude": profile}, "permissions": {"mode": "ask"},
               "ui": {"events": "details"}}, f, indent=2)
with open(os.path.join(home, "trusted.json"), "w") as f:
    json.dump({"projects": {project: {"trusted": True, "tools": {}}}}, f)
# The project's folder name as JHarness makes it (SessionLog.projectFolder): a slug of the path and 7 hex of its SHA-256.
slug = re.sub(r"^[-.]+|[-.]+$", "", re.sub(r"[^a-z0-9.]+", "-", project.lower()))[-80:].lstrip("-.") or "root"
folder = os.path.join(home, "projects", slug + "-" + hashlib.sha256(project.encode()).hexdigest()[:7])
os.makedirs(folder)
with open(os.path.join(folder, "permissions.json"), "w") as f:
    json.dump({"allow": [{"kind": "build", "op": "npm test (%s)" % os.path.realpath(npm)}]}, f)
EOF
}

newest_log() {
  find "$ROOT/demo/.jharness/sessions" -name '*.jsonl' -print 2>/dev/null | sort | tail -1
}

record() {
  case "$1" in
    tui)
      rm -f "$WORK/tui-raw.mp4" "$WORK/tui-poster.png"
      (cd "$WORK" && "$HERE/clean-env.sh" vhs "$HERE/tui.tape") >"$WORK/tui-vhs.log" 2>&1 \
        || { tail -5 "$WORK/tui-vhs.log" >&2; return 1; }
      ;;
    web)
      rm -f "$WORK/web-raw.webm" "$WORK/web-poster.png"
      node "$HERE/web.mjs" "$WORK" || return 1
      ;;
  esac
}

cost() {
  (cd "$ROOT/shop" && "$HERE/clean-env.sh" "$JHARNESS" usage --json last) 2>/dev/null | python3 -I -c '
import json, sys
t = json.load(sys.stdin).get("total", {})
c = next((v for k, v in t.items() if "cost" in k.lower()), None)
print("$%.4f" % c if isinstance(c, (int, float)) else "unknown (no price)")' || echo unknown
}

encode() {
  local take=$1 raw start=0
  raw="$WORK/$take-raw.$([ "$take" = tui ] && echo mp4 || echo webm)"
  if [ "$take" = web ]; then
    start=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["start"])' "$WORK/web-take.json")
  fi
  local dur fade
  dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$raw")
  fade=$(python3 -I -c 'import sys; print(max(0.0, float(sys.argv[1]) - float(sys.argv[2]) - 0.6))' "$dur" "$start")
  # Short fades at both ends, so the loop starts and ends on the page's background.
  local vf="fps=$FPS,scale=960:600:flags=lanczos,format=yuv420p,fade=t=in:st=0:d=0.4,fade=t=out:st=$fade:d=0.6"
  ffmpeg -v error -y -ss "$start" -i "$raw" -an -vf "$vf" -c:v libvpx-vp9 -b:v 0 -crf "$CRF_VP9" -row-mt 1 \
    -deadline good -cpu-used 2 "$MEDIA/demo-$take.webm"
  ffmpeg -v error -y -ss "$start" -i "$raw" -an -vf "$vf" -c:v libx264 -preset slow -crf "$CRF_H264" -tune animation \
    -movflags +faststart "$MEDIA/demo-$take.mp4"
  ffmpeg -v error -y -i "$WORK/$take-poster.png" -vf "scale=960:600:flags=lanczos" -c:v libwebp -quality "$POSTER_QUALITY" \
    "$MEDIA/demo-$take.webp"
}

for take in "${takes[@]}"; do
  ok=""
  for try in $(seq 1 "$TRIES"); do
    echo "take $take, try $try of $TRIES ($MODEL)"
    prepare
    if ! record "$take"; then
      echo "  the $take take stopped; thrown away"
      continue
    fi
    log=$(newest_log)
    if reasons=$(python3 -I "$HERE/check.py" end "$log" "$HERE/project" "$ROOT/shop"); then
      echo "  kept; cost $(cost)"
      ok=1
      break
    fi
    echo "  thrown away; cost $(cost):"
    printf '    %s\n' "$reasons"
  done
  [ -n "$ok" ] || die "the $take take failed its end check $TRIES times; see the reasons above"
  python3 -I "$HERE/check.py" secret "$ROOT/demo/.jharness/sessions" "$WORK" "$HERE" \
    || die "an API key was found in the files above; nothing was written"
  encode "$take"
done

python3 -I "$HERE/check.py" size "$MEDIA" "${takes[@]}" || die "over the size limits"
ls -l "$MEDIA"
