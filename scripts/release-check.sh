#!/bin/sh
# Checks the release scripts against the programs that ./build.sh made (spec 062): package.sh, install.sh from a file:// folder (with a
# good and a tampered checksum), the installed programs, the release's signature with a key made for this (spec 218), on macOS the programs as they are signed for a
# release, and the Homebrew formula.
# Usage: scripts/release-check.sh FOLDER TARGET      FOLDER such as bin/here
set -eu
bin=$(cd "$1" && pwd)
target=$2
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dist="$work/dist"
"$root/scripts/package.sh" "$bin" "$target" "$dist" >/dev/null
# Spec 198: the archive carries the license and the third-party notices (the themes' MIT notices).
# Spec 199: and the license texts and the libraries' own license files, every one THIRD-PARTY-NOTICES.md links to.
links=$(grep -o '(third-party-licenses/[^)]*)' "$root/THIRD-PARTY-NOTICES.md" | tr -d '()' | sort -u)
[ -n "$links" ] || { echo "release-check: THIRD-PARTY-NOTICES.md links to no license file" >&2; exit 1; }
for f in jharness jharness-engine sbom.cdx.json LICENSE THIRD-PARTY-NOTICES.md README.md $links; do
  tar -tzf "$dist/jharness-$target.tar.gz" | grep -qx "jharness-$target/$f" || { echo "release-check: the archive has no $f" >&2; exit 1; }
done
# Spec 218: `jharness update` takes plain files and folders only.
python3 -I "$root/scripts/archive-headers.py" "$dist/jharness-$target.tar.gz" "$target"
# The other targets' archives, so the formula has three checksums; only this target's is installed.
for t in linux-amd64 linux-aarch64 macos-aarch64; do
  [ -f "$dist/jharness-$t.tar.gz" ] || cp "$dist/jharness-$target.tar.gz" "$dist/jharness-$t.tar.gz"
done
(cd "$dist" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$dist/SHA256SUMS"

# A local build has no attestation, so install.sh is pointed at a gh that doesn't exist; scripts/install-check.sh
# checks the attestation step (spec 178).
export JHARNESS_GH="$work/no-gh"
out=$(JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin" sh "$root/scripts/install.sh")
echo "$out"
"$work/bin/jharness" --home "$work" --version | grep -q "^jharness " || { echo "release-check: the installed binary doesn't run" >&2; exit 1; }
# What is installed works as a whole: agent code runs in the engine beside it.
"$root/scripts/smoke.sh" "$work/bin"
echo "$out" | grep -q "The build attestation wasn't checked (gh isn't installed)" \
  || { echo "release-check: no line saying the attestation wasn't checked" >&2; exit 1; }
echo "$out" | grep -q "isn't on your PATH" || { echo "release-check: no PATH hint" >&2; exit 1; }
# Release test finding F-13 (spec 104): the hint names the file the user's login shell reads.
for case in "/bin/zsh:.zprofile" "/bin/bash:.profile" "/bin/sh:.profile"; do
  sh_path=${case%%:*}
  rc=${case#*:}
  o=$(SHELL="$sh_path" JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin" sh "$root/scripts/install.sh")
  echo "$o" | grep -q ">> ~/$rc\$" || { echo "release-check: with SHELL=$sh_path the PATH hint doesn't name ~/$rc: $o" >&2; exit 1; }
done
# Release test finding F-14: another jharness earlier on PATH is named, since it would run instead.
mkdir -p "$work/other"
printf '#!/bin/sh\necho jharness 0.0.1\n' > "$work/other/jharness"
chmod 755 "$work/other/jharness"
o=$(PATH="$work/other:$work/bin:$PATH" JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin" sh "$root/scripts/install.sh")
echo "$o" | grep -q "$work/other/jharness comes first on your PATH" \
  || { echo "release-check: no warning about $work/other/jharness: $o" >&2; exit 1; }
o=$(PATH="$work/bin:$work/other:$PATH" JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin" sh "$root/scripts/install.sh")
if echo "$o" | grep -q "comes first on your PATH"; then
  echo "release-check: a warning though the installed jharness comes first: $o" >&2
  exit 1
fi
# What the local reviewer runs is in it (spec 244): without weights it reports a load error as its first line and exits 2.
status=0
line=$("$work/bin/jharness" __reviewer --weights "$work/none.gguf" 2>/dev/null </dev/null) || status=$?
[ "$status" = 2 ] && echo "$line" | grep -q '^{"event":"load","status":"error","error":"no weights at ' \
  || { echo "release-check: the local reviewer's process doesn't run (exit code $status): $line" >&2; exit 1; }
[ "$(ls -A "$work/bin" | tr '\n' ' ')" = "jharness jharness-engine " ] || { echo "release-check: more was installed than two programs: $(ls -A "$work/bin")" >&2; exit 1; }

# A tampered archive is refused and nothing is installed.
cp "$dist/SHA256SUMS" "$work/good"
sed "s/^[0-9a-f]\{8\}/00000000/" "$work/good" > "$dist/SHA256SUMS"
if JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin2" sh "$root/scripts/install.sh" 2> "$work/err"; then
  echo "release-check: a bad checksum was installed" >&2
  exit 1
fi
grep -q "doesn't match SHA256SUMS" "$work/err" || { cat "$work/err" >&2; exit 1; }
[ ! -e "$work/bin2/jharness" ] && [ ! -e "$work/bin2/jharness-engine" ] || { echo "release-check: something was installed" >&2; exit 1; }

cp "$work/good" "$dist/SHA256SUMS"

# Spec 218: release.json and its signature fit these very archives, and the installer, with the keys of this check in the place of ours, takes them and nothing else.
version=$("$bin/jharness" --home "$work" --version | awk '{ print $2 }')
python3 -I "$root/scripts/release-manifest.py" write "$version" trial "$dist"
if openssl genpkey -algorithm ed25519 -out "$work/key.pem" 2>/dev/null && openssl pkeyutl -sign -rawin -inkey "$work/key.pem" -in "$dist/SHA256SUMS" -out "$work/x" 2>/dev/null; then
  public=$(openssl pkey -in "$work/key.pem" -pubout -outform DER | openssl base64 -A)
  echo "release $public" > "$work/keys.txt"
  RELEASE_SIGNING_KEY=$(cat "$work/key.pem") "$root/scripts/release-sign.sh" "$dist" "$work/keys.txt"
  sed "s#^key_release=.*#key_release=$public#" "$root/scripts/install.sh" > "$work/install.sh"
  o=$(JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin3" sh "$work/install.sh" --require-signature)
  echo "$o" | grep -q "Checked the release's signature: release.json of $version" || { echo "release-check: no line saying the signature was checked: $o" >&2; exit 1; }
  for p in jharness jharness-engine; do cmp "$work/bin3/$p" "$bin/$p"; done
  rm -r "$work/bin3"
  # Another archive, with checksums to match.
  cp "$dist/jharness-$target.tar.gz" "$work/archive"
  printf x >> "$dist/jharness-$target.tar.gz"
  (cd "$dist" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$dist/SHA256SUMS"
  if JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin4" sh "$work/install.sh" 2> "$work/err"; then
    echo "release-check: an archive was installed that isn't the signed release.json's" >&2
    exit 1
  fi
  grep -q "doesn't match the signed release.json" "$work/err" && [ ! -e "$work/bin4/jharness" ] || { cat "$work/err" >&2; exit 1; }
  mv "$work/archive" "$dist/jharness-$target.tar.gz"
  cp "$work/good" "$dist/SHA256SUMS"
elif [ "$(uname -s)" = Darwin ]; then
  # macOS's own openssl knows no Ed25519: the installer says so and goes on.
  echo unchecked > "$dist/release.json.sig"
  o=$(JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$work/bin3" sh "$root/scripts/install.sh")
  echo "$o" | grep -q "The release's signature wasn't checked (this openssl can't" || { echo "release-check: no line saying the signature wasn't checked: $o" >&2; exit 1; }
else
  echo "release-check: this openssl can't sign with Ed25519; OpenSSL 3 is needed" >&2
  exit 1
fi

# Spec 218: a copy signed as for a release, but without an identity, works under the hardened runtime with the entitlements it has. What CI keeps is the unsigned one.
if [ "$target" = macos-aarch64 ] && [ "$(uname -s)" = Darwin ]; then
  "$root/scripts/macos-sign.sh" "$dist/jharness-$target.tar.gz" - "$work/signed"
  python3 -I "$root/scripts/archive-headers.py" "$work/signed/jharness-$target.tar.gz" "$target"
  tar -C "$work" -xzf "$work/signed/jharness-$target.tar.gz"
  "$root/scripts/smoke.sh" "$work/jharness-$target"
fi

# The formula names the three archives with their checksums.
"$root/scripts/homebrew-formula.sh" "$version" "$work/good" > "$work/jharness.rb"
for t in linux-amd64 linux-aarch64 macos-aarch64; do
  s=$(awk -v f="jharness-$t.tar.gz" '$2 == f { print $1 }' "$work/good")
  grep -q "sha256 \"$s\"" "$work/jharness.rb" || { echo "release-check: no checksum for $t in the formula" >&2; exit 1; }
done
grep -q "version \"$version\"" "$work/jharness.rb"
grep -q 'doc.install "THIRD-PARTY-NOTICES.md", "third-party-licenses"' "$work/jharness.rb" \
  || { echo "release-check: the formula doesn't install the third-party notices" >&2; exit 1; }
if command -v ruby >/dev/null 2>&1; then
  ruby -c "$work/jharness.rb" >/dev/null
fi
echo "release-check: pass"
