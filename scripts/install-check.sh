#!/bin/sh
# Spec 178, D-214: checks install.sh's attestation step against a stand-in gh, with a stand-in release in a file://
# folder: a passing attestation installs, a failing one or one gh couldn't check installs nothing, gh missing or logged out installs with a
# line saying how to check by hand, and --require-attestation refuses both. Then what the installer puts in place: all programs or none,
# over an earlier version too. The lint job and test/release.test.ts run it.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fails=0
fail() {
  echo "install-check: $*" >&2
  fails=$((fails + 1))
}

# A release with one archive per target, each holding a jharness that prints its version.
dist="$work/dist"
mkdir -p "$dist"
for t in linux-amd64 linux-aarch64 macos-aarch64; do
  mkdir -p "$work/pkg/jharness-$t"
  printf '#!/bin/sh\necho jharness 9.9.9\n' > "$work/pkg/jharness-$t/jharness"
  cp "$work/pkg/jharness-$t/jharness" "$work/pkg/jharness-$t/jharness-engine"
  chmod 755 "$work/pkg/jharness-$t/jharness" "$work/pkg/jharness-$t/jharness-engine"
  # Spec 199: the notices the archives carry next to the binary.
  echo MIT > "$work/pkg/jharness-$t/LICENSE"
  cat > "$work/pkg/jharness-$t/sbom.cdx.json" <<'EOF'
{
  "version": 1,
  "metadata": {
    "component": {
      "name": "jharness",
      "version": "9.9.9"
    }
  },
  "components": [
    {
      "name": "bun",
      "version": "1.5.0"
    }
  ]
}
EOF
  echo notices > "$work/pkg/jharness-$t/THIRD-PARTY-NOTICES.md"
  mkdir -p "$work/pkg/jharness-$t/third-party-licenses/bun" "$work/pkg/jharness-$t/third-party-licenses/org.jsoup/jsoup"
  echo text > "$work/pkg/jharness-$t/third-party-licenses/Apache-2.0.txt"
  echo "all works" > "$work/pkg/jharness-$t/third-party-licenses/bun/works.txt"
  echo "deeper" > "$work/pkg/jharness-$t/third-party-licenses/org.jsoup/jsoup/LICENSE.txt"
  tar -C "$work/pkg" -czf "$dist/jharness-$t.tar.gz" "jharness-$t"
done
(cd "$dist" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$dist/SHA256SUMS"

# The stand-in gh: GH_MODE pass, fail, logged-out, old or no-verifier (GH_SAYS is its error then); it records its arguments.
cat > "$work/gh" <<'EOF'
#!/bin/sh
[ "$1 $2" = "attestation verify" ] || { echo "unknown command $1" >&2; exit 1; }
[ "$GH_MODE" = old ] && { echo "unknown command \"attestation\" for \"gh\"" >&2; exit 1; }
[ "$3" = --help ] && exit 0
echo "$*" > "$GH_ARGS"
case "$GH_MODE" in
  pass) echo "Verification succeeded!" ;;
  fail) echo "Error: verifying with issuer \"sigstore.dev\": no matching attestations" >&2; exit 1 ;;
  no-verifier) echo "$GH_SAYS" >&2; exit 1 ;;
  logged-out) echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4 ;;
esac
EOF
chmod 755 "$work/gh"

n=0
script="$root/scripts/install.sh"
# install MODE GH [ARGS...]: runs install.sh into a new folder; sets $out, $err, $bin and $status.
install() {
  n=$((n + 1))
  bin="$work/bin$n"
  mode=$1
  gh=$2
  shift 2
  status=0
  GH_MODE=$mode GH_ARGS="$work/args$n" JHARNESS_GH=$gh JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$bin" \
    sh "$script" "$@" > "$work/out" 2> "$work/err" || status=$?
  out=$(cat "$work/out")
  err=$(cat "$work/err")
  args=$(cat "$work/args$n" 2>/dev/null || true)
}
installed() { [ "$status" = 0 ] && [ -x "$bin/jharness" ] && [ -x "$bin/jharness-engine" ]; }
refused() { [ "$status" != 0 ] && [ ! -e "$bin/jharness" ] && [ ! -e "$bin/jharness-engine" ]; }

install pass "$work/gh"
installed || fail "a passing attestation didn't install: $err"
echo "$out" | grep -q "Checked the build attestation: canmogol/jharness.dev's release workflow built jharness-" \
  || fail "no line saying the attestation was checked: $out"
echo "$args" | grep -q -- "--repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml" \
  || fail "gh wasn't asked for this repository's release workflow: $args"
echo "$args" | grep -q -- "--source-ref refs/tags/v9.9.9" || fail "gh wasn't asked for a build from the archive's own tag: $args"

# Spec 199: the notices go to share/doc/jharness beside the install folder, or to JHARNESS_DOC_DIR.
# doc_whole FOLDER: everything of the archive's notices is there, folders in them too, also over an earlier install.
doc_whole() {
  (cd "$work/pkg/jharness-linux-amd64" && find LICENSE THIRD-PARTY-NOTICES.md third-party-licenses -type f) > "$work/texts"
  [ "$(wc -l < "$work/texts")" -eq 5 ] || fail "the stand-in archive has other notices than expected"
  while IFS= read -r f; do
    cmp -s "$work/pkg/jharness-linux-amd64/$f" "$1/$f" || fail "$f wasn't installed in $1"
  done < "$work/texts"
}
doc_whole "$work/share/doc/jharness"
echo "$out" | grep -q "The license and third-party notices are in $work/share/doc/jharness" \
  || fail "no line saying where the notices are: $out"
export JHARNESS_DOC_DIR="$work/docs"
install pass "$work/gh"
unset JHARNESS_DOC_DIR
doc_whole "$work/docs"
rm "$work/docs/third-party-licenses/bun/works.txt"
echo old > "$work/docs/third-party-licenses/Apache-2.0.txt"
export JHARNESS_DOC_DIR="$work/docs"
install pass "$work/gh"
unset JHARNESS_DOC_DIR
doc_whole "$work/docs"
[ ! -e "$work/docs/third-party-licenses/third-party-licenses" ] || fail "a second install put the texts into a folder in the first one's"

# A doc folder that can't be written (a file in its place, a read-only parent) doesn't stop the install:
# the binaries are in place and reported, and a warning names the folder.
# doc_refused WHAT: the last install put the binary in, said so and warned about $docdir.
doc_refused() {
  installed || fail "$1 failed the install: $err"
  echo "$out" | grep -q "^Installed .* to $bin/jharness" || fail "$1: no Installed line: $out"
  echo "$err" | grep -q "couldn't put the license and third-party notices in $docdir" \
    || fail "$1: no warning naming the doc folder: $err"
  case "$out" in *"notices are in"*) fail "$1: said the notices were installed: $out" ;; esac
}
docdir="$work/docfile"
echo "not a folder" > "$docdir"
export JHARNESS_DOC_DIR="$docdir"
install pass "$work/gh"
unset JHARNESS_DOC_DIR
doc_refused "a doc folder that is a file"
if [ "$(id -u)" != 0 ]; then
  mkdir "$work/readonly"
  chmod 555 "$work/readonly"
  docdir="$work/readonly/share/doc/jharness"
  export JHARNESS_DOC_DIR="$docdir"
  install pass "$work/gh"
  unset JHARNESS_DOC_DIR
  chmod 755 "$work/readonly"
  doc_refused "a read-only doc parent"
fi

install pass "$work/gh" --require-attestation
installed || fail "--require-attestation with a passing attestation didn't install: $err"

# Function calls don't take VAR=value prefixes portably, so these set and unset the variable.
for v in 9.9.9 v9.9.9; do
  export JHARNESS_VERSION=$v
  install pass "$work/gh"
  unset JHARNESS_VERSION
  installed || fail "version $v didn't install: $err"
done
# An older release, attested as well, in the place of the one that was asked for.
for v in 0.4.2 1.5.0 9.9.9-preview.1; do
  export JHARNESS_VERSION=$v
  install pass "$work/gh"
  unset JHARNESS_VERSION
  refused || fail "an archive of 9.9.9 was installed for $v"
  echo "$err" | grep -q "holds version 9.9.9, not $v; nothing was installed" || fail "no message about the version: $err"
done

# A folder in a program's place: mv would put the program into it.
for p in jharness jharness-engine; do
  mkdir -p "$work/bin$((n + 1))/$p"
  install pass "$work/gh"
  [ "$status" != 0 ] || fail "a folder named $p didn't stop the install"
  echo "$err" | grep -q "$bin/$p is a folder; nothing was installed" || fail "no message about the folder $p: $err"
  [ -z "$(find "$bin" -type f)" ] || fail "something was installed beside the folder $p"
done

# A copy that fails, as on a full disk, leaves none of the files that weren't in place yet.
mkdir "$work/path"
cat > "$work/path/cp" <<'EOF'
#!/bin/sh
case "$2" in */.jharness.*.new) echo half > "$2"; echo "cp: no space left" >&2; exit 1 ;; esac
PATH=$REAL_PATH exec cp "$@"
EOF
chmod 755 "$work/path/cp"
export REAL_PATH="$PATH"
PATH="$work/path:$PATH"
install pass "$work/gh"
PATH=$REAL_PATH
refused || fail "a failed copy was installed"
[ -z "$(ls -A "$bin")" ] || fail "a failed copy left $(ls -A "$bin")"

install fail "$work/gh"
refused || fail "a failing attestation was installed"
echo "$err" | grep -q "build attestation doesn't verify (gh exited 1); nothing was installed" \
  || fail "no refusal message: $err"
echo "$err" | grep -q "no matching attestations" || fail "gh's reason isn't shown: $err"

echo "$err" | grep -q "couldn't be checked" && fail "a failing attestation reads as one that wasn't checked: $err"

# Spec 234: gh that can't start its verifier or get its trust data has checked nothing. Nothing is installed all the
# same, and the message says which it is. The texts are those of gh 2.49 to 2.105.
export GH_SAYS
while IFS= read -r GH_SAYS; do
  for how in auto require; do
    export JHARNESS_ATTESTATION=$how
    install no-verifier "$work/gh"
    unset JHARNESS_ATTESTATION
    refused || fail "installed ($how) though gh couldn't check: $GH_SAYS"
    echo "$err" | grep -q "build attestation couldn't be checked: gh couldn't start its verifier.*nothing was installed" \
      || fail "no line saying it couldn't be checked ($how): $err"
    echo "$err" | grep -q "tuf-repo-cdn.sigstore.dev" || fail "no hint on what to try: $err"
    echo "$err" | grep -q "doesn't verify" && fail "says the attestation doesn't verify: $err"
    echo "$err" | grep -qF "$GH_SAYS" || fail "gh's reason isn't shown: $err"
  done
done <<'EOT'
error creating Sigstore verifier: no valid Sigstore verifiers could be initialized
Error: failed to find recognized issuer from bundle content: failed to create Public Good Sigstore verifier: failed to create TUF client: tuf refresh failed
Error: failed to choose verifier based on provided bundle issuer: public good verifier is not available (initialization may have failed)
Error: failed to create Public Good verifier: failed to get trusted root: HTTP 403
Error: failed to create TUF client: tuf refresh failed
EOT
# Any other failure, one that only mentions the verifier too, keeps the plain message.
while IFS= read -r GH_SAYS; do
  install no-verifier "$work/gh"
  refused || fail "installed though gh failed: $GH_SAYS"
  echo "$err" | grep -q "build attestation doesn't verify (gh exited 1); nothing was installed" \
    || fail "not the plain message for: $GH_SAYS: $err"
done <<'EOT'
Error: HTTP 404: Not Found
Error: no attestations were verified
Error: failed to find recognized issuer from bundle content: leaf certificate issuer is not recognized
Error: verifying with issuer "error creating Sigstore verifier: x"
EOT
unset GH_SAYS

install logged-out "$work/gh"
installed || fail "gh logged out didn't install: $err"
echo "$out" | grep -q "The build attestation wasn't checked (gh isn't logged in; run gh auth login); SHA256SUMS matched" \
  || fail "no line saying the attestation wasn't checked: $out"

install logged-out "$work/gh" --require-attestation
refused || fail "--require-attestation installed with gh logged out"

install pass "$work/no-such-gh"
installed || fail "no gh didn't install: $err"
echo "$out" | grep -q "wasn't checked (gh isn't installed); SHA256SUMS matched. To check it: gh attestation verify jharness-.*.tar.gz --repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml --source-ref refs/tags/v9.9.9" \
  || fail "no line on checking by hand: $out"

export JHARNESS_ATTESTATION=require
install pass "$work/no-such-gh"
unset JHARNESS_ATTESTATION
refused || fail "JHARNESS_ATTESTATION=require installed without gh"
echo "$err" | grep -q "gh isn't installed, so the build attestation can't be checked; nothing was installed" \
  || fail "no refusal message without gh: $err"

install old "$work/gh"
installed || fail "an old gh didn't install: $err"
echo "$out" | grep -q "this gh has no attestation command" || fail "no line about an old gh: $out"

install pass "$work/gh" --no-such-option
refused || fail "an unknown option was accepted"
export JHARNESS_ATTESTATION=maybe
install pass "$work/gh"
unset JHARNESS_ATTESTATION
refused || fail "a bad JHARNESS_ATTESTATION was accepted"

# A tampered archive fails the SHA-256 check before gh is asked.
cp "$dist/SHA256SUMS" "$work/good"
sed "s/^[0-9a-f]\{8\}/00000000/" "$work/good" > "$dist/SHA256SUMS"
install pass "$work/gh"
refused || fail "a tampered archive was installed"
echo "$err" | grep -q "doesn't match SHA256SUMS" || fail "no checksum message: $err"
[ -z "$args" ] || fail "gh was asked about a tampered archive"
cp "$work/good" "$dist/SHA256SUMS"

# Over the Java version, which was one program and the local reviewer's helper: jharness is replaced, the engine comes with it, and the helper goes, as nothing
# uses it any more (spec 244). It goes only when its checksum is that of one we released, so the stand-in for it is added to the installer's list here.
old_install() {
  bin="$work/bin$((n + 1))"
  mkdir -p "$bin"
  printf '#!/bin/sh\necho jharness 0.0.6\n' > "$bin/jharness"
  echo old helper > "$bin/jharness-model-helper"
  chmod 755 "$bin/jharness" "$bin/jharness-model-helper"
}
echo old helper > "$work/helper"
ours=$( (sha256sum "$work/helper" 2>/dev/null || shasum -a 256 "$work/helper") | cut -d' ' -f1)
sed "s/^[0-9a-f]\{64\} 0\.0\.6 linux-amd64\$/$ours 0.0.6 linux-amd64/" "$root/scripts/install.sh" > "$work/install.sh"
[ "$(grep -c "^$ours 0.0.6 " "$work/install.sh")" = 1 ] && [ "$(grep -Ec '^[0-9a-f]{64} 0\.0\.[2-6] (linux-amd64|linux-aarch64|macos-aarch64)$' "$root/scripts/install.sh")" = 15 ] \
  || fail "install.sh's list of the helpers we released isn't as expected"
script="$work/install.sh"
old_install
install pass "$work/gh"
installed || fail "an update of 0.0.6 didn't install: $err"
[ "$("$bin/jharness")" = "jharness 9.9.9" ] || fail "an update of 0.0.6 left the old program"
[ "$(ls -A "$bin" | tr '\n' ' ')" = "jharness jharness-engine " ] || fail "an update left $(ls -A "$bin")"
echo "$out" | grep -qF "Removed $bin/jharness-model-helper, which came with JHarness 0.0.6 (its checksum says so)" || fail "no line about the helper that was removed: $out"
# One of another content, a link and a folder aren't ours, and stay.
for what in other link folder; do
  old_install
  rm "$bin/jharness-model-helper"
  case $what in
    other) echo "somebody's own" > "$bin/jharness-model-helper" ;;
    link) ln -s "$work/helper" "$bin/jharness-model-helper" ;;
    folder) mkdir "$bin/jharness-model-helper" ;;
  esac
  install pass "$work/gh"
  installed || fail "an update beside a helper that isn't ours ($what) didn't install: $err"
  [ -e "$bin/jharness-model-helper" ] && [ -e "$work/helper" ] || fail "a helper that isn't ours ($what) was removed"
  echo "$out" | grep -qF "Note: JHarness doesn't use $bin/jharness-model-helper any more. It was left there" || fail "no line about the helper that was left ($what): $out"
done
# A first install says nothing of it.
install pass "$work/gh"
case "$out$err" in *model-helper*) fail "a first install speaks of the helper: $out" ;; esac

# An archive of 0.0.7 still has the helper, which its jharness needs: it is put in place, and none is removed.
for t in linux-amd64 linux-aarch64 macos-aarch64; do
  echo new helper > "$work/pkg/jharness-$t/jharness-model-helper"
  tar -C "$work/pkg" -czf "$dist/jharness-$t.tar.gz" "jharness-$t"
done
(cd "$dist" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$dist/SHA256SUMS"
old_install
install pass "$work/gh"
installed || fail "an archive with a helper didn't install: $err"
[ "$(cat "$bin/jharness-model-helper")" = "new helper" ] || fail "an archive's own helper wasn't put in place"
[ "$(ls -A "$bin" | tr '\n' ' ')" = "jharness jharness-engine jharness-model-helper " ] || fail "an update left $(ls -A "$bin")"

# An update that breaks off halfway puts back what was there; a first install leaves nothing.
cat > "$work/path/mv" <<'EOF'
#!/bin/sh
case "$2 $3" in */.jharness.*.new*/jharness) echo "mv: no" >&2; exit 1 ;; esac
PATH=$REAL_PATH exec mv "$@"
EOF
chmod 755 "$work/path/mv"
rm "$work/path/cp"
old_install
PATH="$work/path:$PATH"
install pass "$work/gh"
PATH=$REAL_PATH
[ "$status" != 0 ] || fail "a program that couldn't be put in place didn't stop the install"
echo "$err" | grep -q "couldn't put jharness into $bin; what was there before is back" || fail "no message about the program: $err"
[ "$("$bin/jharness")" = "jharness 0.0.6" ] && [ "$(cat "$bin/jharness-model-helper")" = "old helper" ] || fail "a broken update changed a program"
[ "$(ls -A "$bin" | tr '\n' ' ')" = "jharness jharness-model-helper " ] || fail "a broken update left $(ls -A "$bin")"
PATH="$work/path:$PATH"
install pass "$work/gh"
PATH=$REAL_PATH
[ "$status" != 0 ] && [ -z "$(ls -A "$bin")" ] || fail "a broken first install left $(ls -A "$bin")"

# An archive that doesn't say its version, as 0.0.6's doesn't.
cp -R "$work/pkg" "$work/pkg-0.0.6"
for t in linux-amd64 linux-aarch64 macos-aarch64; do
  rm "$work/pkg-0.0.6/jharness-$t/sbom.cdx.json"
  tar -C "$work/pkg-0.0.6" -czf "$dist/jharness-$t.tar.gz" "jharness-$t"
done
(cd "$dist" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$dist/SHA256SUMS"
install pass "$work/gh"
refused || fail "an archive without a version was installed"
echo "$err" | grep -q "doesn't say which version it holds; nothing was installed" || fail "no message about the missing version: $err"

# An archive without the engine installs nothing: jharness alone can't run agent code.
rm "$work"/pkg/jharness-*/jharness-engine
for t in linux-amd64 linux-aarch64 macos-aarch64; do tar -C "$work/pkg" -czf "$dist/jharness-$t.tar.gz" "jharness-$t"; done
(cd "$dist" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$dist/SHA256SUMS"
install pass "$work/gh"
refused || fail "an archive without the engine was installed"
echo "$err" | grep -q "has no jharness-engine; nothing was installed" || fail "no message about the engine: $err"

if [ "$fails" -gt 0 ]; then
  echo "install-check: $fails failed" >&2
  exit 1
fi
echo "install-check: pass"
