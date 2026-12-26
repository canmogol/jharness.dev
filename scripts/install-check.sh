#!/bin/sh
# Spec 178, D-214: checks install.sh's attestation step against a stand-in gh, with a stand-in release in a file://
# folder: a passing attestation installs, a failing one or one gh couldn't check installs nothing, gh missing or logged out installs with a
# line saying how to check by hand, and --require-attestation refuses both. Run by the lint job.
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
  chmod 755 "$work/pkg/jharness-$t/jharness"
  # Spec 199: the notices the archives carry next to the binary.
  echo MIT > "$work/pkg/jharness-$t/LICENSE"
  echo notices > "$work/pkg/jharness-$t/THIRD-PARTY-NOTICES.md"
  mkdir -p "$work/pkg/jharness-$t/third-party-licenses"
  echo text > "$work/pkg/jharness-$t/third-party-licenses/MIT.txt"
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
# install MODE GH [ARGS...]: runs install.sh into a new folder; sets $out, $err, $bin and $status.
install() {
  n=$((n + 1))
  bin="$work/bin$n"
  mode=$1
  gh=$2
  shift 2
  status=0
  GH_MODE=$mode GH_ARGS="$work/args$n" JHARNESS_GH=$gh JHARNESS_DOWNLOAD_BASE="file://$dist" JHARNESS_INSTALL_DIR="$bin" \
    sh "$root/scripts/install.sh" "$@" > "$work/out" 2> "$work/err" || status=$?
  out=$(cat "$work/out")
  err=$(cat "$work/err")
  args=$(cat "$work/args$n" 2>/dev/null || true)
}
installed() { [ "$status" = 0 ] && [ -x "$bin/jharness" ]; }
refused() { [ "$status" != 0 ] && [ ! -e "$bin/jharness" ]; }

install pass "$work/gh"
installed || fail "a passing attestation didn't install: $err"
echo "$out" | grep -q "Checked the build attestation: canmogol/jharness.dev's release workflow built jharness-" \
  || fail "no line saying the attestation was checked: $out"
echo "$args" | grep -q -- "--repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml" \
  || fail "gh wasn't asked for this repository's release workflow: $args"
case "$args" in *--source-ref*) fail "a latest install named a tag: $args" ;; esac

# Spec 199: the notices go to share/doc/jharness beside the install folder, or to JHARNESS_DOC_DIR.
for f in LICENSE THIRD-PARTY-NOTICES.md third-party-licenses/MIT.txt; do
  [ -f "$work/share/doc/jharness/$f" ] || fail "$f wasn't installed beside the binary's folder"
done
echo "$out" | grep -q "The license and third-party notices are in $work/share/doc/jharness" \
  || fail "no line saying where the notices are: $out"
export JHARNESS_DOC_DIR="$work/docs"
install pass "$work/gh"
unset JHARNESS_DOC_DIR
[ -f "$work/docs/THIRD-PARTY-NOTICES.md" ] && [ -f "$work/docs/third-party-licenses/MIT.txt" ] \
  || fail "JHARNESS_DOC_DIR didn't get the notices"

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
export JHARNESS_VERSION=0.4.2
install pass "$work/gh"
unset JHARNESS_VERSION
echo "$args" | grep -q -- "--source-ref refs/tags/v0.4.2" || fail "a versioned install didn't name its tag: $args"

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
echo "$out" | grep -q "wasn't checked (gh isn't installed); SHA256SUMS matched. To check it: gh attestation verify jharness-.*.tar.gz --repo canmogol/jharness.dev --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml" \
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

if [ "$fails" -gt 0 ]; then
  echo "install-check: $fails failed" >&2
  exit 1
fi
echo "install-check: pass"
