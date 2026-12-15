#!/usr/bin/env bash
# Spec 187, D-223: the host setup's Maven metadata guard (.github/actions/maven-metadata-guard) against a stand-in home:
# its main step drops downloaded metadata and keeps mvn install's own; its post step fails on downloaded metadata only.
set -euo pipefail
guard="$(cd "$(dirname "$0")/.." && pwd)/.github/actions/maven-metadata-guard"
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
repo="$home/.m2/repository"
export RUNNER_TEMP="$home"
mkdir -p "$repo/org/graalvm/buildtools" "$repo/dev/jharness/jharness-events/0.1.0-SNAPSHOT"
touch "$repo/org/graalvm/buildtools/maven-metadata-central.xml" "$repo/dev/jharness/jharness-events/maven-metadata-local.xml"
fail() { echo "maven-metadata-guard-check: $*" >&2; exit 1; }

if out=$(HOME="$home" node "$guard/post.js"); then fail "post passed with downloaded metadata"; fi
grep -q "::error::A Maven build downloaded org/graalvm/buildtools/maven-metadata-central.xml" <<<"$out" || fail "post didn't name the file: $out"
grep -q "jharness-events" <<<"$out" && fail "post named mvn install's own metadata: $out"

out=$(HOME="$home" node "$guard/main.js") || fail "main failed"
grep -q "removed 1 downloaded" <<<"$out" || fail "main didn't remove the downloaded file"
[ -e "$repo/dev/jharness/jharness-events/maven-metadata-local.xml" ] || fail "main removed mvn install's metadata"
out=$(HOME="$home" node "$guard/post.js") || fail "post failed with no downloaded metadata"
grep -q "no build downloaded" <<<"$out" || fail "post said: $out"

grep -q "Maven downloads this job: 0 file" <<<"$out" || fail "post counted downloads with none: $out"
sleep 0.1
mkdir -p "$repo/org/example/a/1.0" && touch "$repo/org/example/a/1.0/a-1.0.jar" "$repo/org/example/a/1.0/_remote.repositories"
out=$(HOME="$home" node "$guard/post.js") || fail "post failed with a new artifact"
grep -q "Maven downloads this job: 1 file(s) not in the restored cache, e.g. org/example/a/1.0/a-1.0.jar" <<<"$out" || fail "post didn't count the download: $out"

touch "$repo/org/graalvm/buildtools/maven-metadata-central-fallback.xml"
if HOME="$home" node "$guard/post.js" >/dev/null; then fail "post passed with metadata from the fallback repository"; fi
echo "maven-metadata-guard-check: ok"
