#!/bin/bash
# Checks what signs a release (spec 218, D-253) without a secret or a Mac: which secrets a step has, the two scripts for macOS against stand-ins for Apple's
# tools, release.json and its signature with a key made here, and that the two public keys are the same in all three places. The lint job runs it; what the real
# tools do is seen in the macOS `programs` job (scripts/release-check.sh) and in a trial on master.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fails=0
fail() { echo "signing-check: $*" >&2; fails=$((fails + 1)); }
# ran COMMAND...: sets $status, $out (stdout) and $err; the command sees only the variables that the case gives it.
ran() {
  status=0
  : > "$work/summary"
  env -i PATH="${tools:-}$PATH" HOME="$work" TMPDIR="$work/tmp" GITHUB_STEP_SUMMARY="$work/summary" STAND="$work" "$@" > "$work/out" 2> "$work/err" || status=$?
  out=$(cat "$work/out") err=$(cat "$work/err") summary=$(cat "$work/summary")
}
mkdir "$work/tmp"

# --- Which secrets there are (scripts/release-secrets.sh) ---
secrets=$root/scripts/release-secrets.sh
# expect WHAT STATUS OUT WORD-IN-STDERR: of the last run.
expect() {
  [ "$status" = "$2" ] || fail "$1: exit code $status, not $2: $err"
  [ "$out" = "$3" ] || fail "$1: says '$out', not '$3'"
  case "$err" in *"$4"*) ;; *) fail "$1: doesn't say '$4': $err" ;; esac
}
ran A=true B=true "$secrets" "the test" A B
expect "all secrets" 0 "sign=true" ""
ran A=false B=false "$secrets" "the test" A B
expect "no secret" 0 "sign=false" "::warning::the test: left out, as these secrets aren't set: A B"
case "$summary" in *"the test: **not signed**"*) ;; *) fail "no secret: nothing in the summary: $summary" ;; esac
for v in "" false; do
  ran REQUIRE_SIGNING=$v A=false B=false "$secrets" "the test" A B
  expect "no secret, REQUIRE_SIGNING='$v'" 0 "sign=false" "::warning::"
done
ran REQUIRE_SIGNING=true A=false B=false "$secrets" "the test" A B
expect "no secret, but required" 1 "" "REQUIRE_SIGNING is true, and these secrets aren't set: A B"
ran REQUIRE_SIGNING=true A=true B=true "$secrets" "the test" A B
expect "all secrets, required" 0 "sign=true" ""
for r in "" true; do
  ran REQUIRE_SIGNING=$r A=true B=false C=true "$secrets" "the test" A B C
  expect "one of three missing, REQUIRE_SIGNING='$r'" 1 "" "only some secrets are set; missing: B"
done
# A word that isn't one of the two would otherwise count as no.
ran REQUIRE_SIGNING=yes A=true "$secrets" "the test" A
expect "REQUIRE_SIGNING=yes" 2 "" "REQUIRE_SIGNING is true or false"
# The secrets themselves never go in, only whether they are set.
ran A=hunter2 "$secrets" "the test" A
expect "a secret in place of true" 2 "" "A must be true or false"
case "$out$err$summary" in *hunter2*) fail "a secret was printed" ;; esac
ran B=true "$secrets" "the test" A
expect "a name that the step doesn't give" 2 "" "A must be true or false"
ran "$secrets" "the test"
[ "$status" = 2 ] || fail "no names: exit code $status"

# --- What the later jobs are told (scripts/release-signed.sh): empty is never "no", as it is also what a slip in the workflow gives ---
while read -r code publish result signed; do
  ran "$root/scripts/release-signed.sh" "the test" "$publish" "$result" "${signed#-}"
  [ "$status" = "$code" ] || fail "release-signed.sh, a tag: $publish, the job: $result, signed: '${signed#-}': exit code $status, not $code: $err"
done <<'EOT'
0 true success true
0 true success false
1 true success -
1 true skipped -
1 true success yes
1 true failure true
0 false success true
0 false success false
1 false success -
0 false skipped -
1 false skipped true
1 false failure -
1 no success true
EOT

# --- The programs for macOS (scripts/macos-keychain.sh, macos-sign.sh, macos-notarize.sh), against stand-ins for codesign, security and xcrun ---
# Each stand-in writes down what it is asked. A program "signed" here has a line with the options after its own text.
tools=$work/tools:
mkdir "$work/tools" "$work/in"
cat > "$work/tools/codesign" <<'EOT'
#!/bin/bash
echo "codesign $*" >> "$STAND/asked"
verb=$1 file=${*: -1} ent="" id="" ident="" opts="" time="" asked=" $* "
[ "$verb" != "--${BREAKS:-}" ] || { echo "$file: refused" >&2; exit 1; }
if [ "$verb" = --sign ]; then
  while [ $# -gt 1 ]; do
    case "$1" in --sign) ident=$2 ;; --identifier) id=$2 ;; --options) opts=$2 ;; --entitlements) ent=$2 ;; --timestamp) time=yes ;; esac
    shift
  done
  printf 'SIGNED|%s|%s|%s|%s|%s\n' "$ident" "$id" "$opts" "$time" "$(base64 < "$ent" | tr -d '\n')" >> "$file"
  exit 0
fi
grep -q '^SIGNED|' "$file" || { echo "$file: code object is not signed at all" >&2; exit 1; }
IFS='|' read -r _ ident id opts time ent <<< "$(grep '^SIGNED|' "$file" | tail -1)"
case "$verb$asked" in
  --verify*" -R "*) [ "$ident" != - ] || { echo "$file: code failed to satisfy specified code requirement(s)" >&2; exit 3; } ;;
  --display*" --entitlements "*) echo "$ent" | base64 --decode ;;
  --display*) { echo "Identifier=$id"; echo "CodeDirectory v=20500 size=1 flags=0x10000($opts) hashes=1+1 location=embedded"; [ -z "$time" ] || echo "Timestamp=1 Jan 2027 at 10:00:00"; } >&2 ;;
esac
EOT
chmod +x "$work/tools/codesign"
# The archive as scripts/package.sh makes it, of two programs that are none.
for p in jharness jharness-engine; do printf 'program %s\n' "$p" > "$work/in/$p"; done
"$root/scripts/package.sh" "$work/in" macos-aarch64 "$work/unsigned" > /dev/null
archive=$work/unsigned/jharness-macos-aarch64.tar.gz
hash=0123456789ABCDEF0123456789ABCDEF01234567
sign=$root/scripts/macos-sign.sh
for identity in "$hash" -; do
  rm -rf "$work/signed" "$work/asked"
  ran "$sign" "$archive" "$identity" "$work/signed"
  [ "$status" = 0 ] || fail "signing with '$identity' failed: $err"
  for p in jharness jharness-engine; do
    line=$(grep -e "^codesign --sign .*/$p\$" "$work/asked" || true)
    for w in "--sign $identity " "--force" "--options runtime" "--identifier dev.jharness.$p " "--entitlements $root/scripts/macos/$p.entitlements"; do
      [[ "$line " == *"$w"* ]] || fail "$p is signed with '$identity' without '$w': $line"
    done
    if [ "$identity" = - ]; then [[ "$line" == *--timestamp=none* ]]; else [[ "$line" == *"--timestamp "* ]]; fi || fail "$p, signed with '$identity', has the wrong timestamp: $line"
    grep -q -e "^codesign --verify --strict .*/$p\$" "$work/asked" || fail "$p isn't verified"
  done
  # A Developer ID's signature must be one, not just any that holds.
  n=$(grep -c "certificate leaf\[field.1.2.840.113635.100.6.1.13\]" "$work/asked" || true)
  if [ "$identity" = - ]; then [ "$n" = 0 ]; else [ "$n" = 2 ]; fi || fail "'$identity': $n programs were held to a Developer ID"
  cmp -s <(tar -tzf "$archive" | sort) <(tar -tzf "$work/signed/jharness-macos-aarch64.tar.gz" | sort) || fail "the signed archive holds other files than the unsigned one"
  mkdir -p "$work/open" && tar -C "$work/open" -xzf "$work/signed/jharness-macos-aarch64.tar.gz"
  grep -q "^SIGNED|" "$work/open/jharness-macos-aarch64/jharness" && grep -q "^SIGNED|" "$work/open/jharness-macos-aarch64/jharness-engine" || fail "the archive holds an unsigned program"
  [ -x "$work/open/jharness-macos-aarch64/jharness" ] || fail "a signed program can't be started"
done
[ -z "$(ls -A "$work/tmp")" ] || fail "signing left $(ls -A "$work/tmp")"
# Exactly these entitlements: the engine, which runs the agent's code, has no microphone.
for p in "jharness com.apple.security.cs.allow-jit com.apple.security.device.audio-input" "jharness-engine com.apple.security.cs.allow-jit"; do
  got=$(python3 -I -c 'import plistlib, sys; d = plistlib.load(open(sys.argv[1], "rb")); print(*sorted(k for k in d if d[k] is True), *(["?"] if any(v is not True for v in d.values()) else []))' "$root/scripts/macos/${p%% *}.entitlements")
  [ "$got" = "${p#* }" ] || fail "${p%% *} may have $got, not ${p#* }"
  # Apple's own reader refuses some comments that plutil takes.
  ! grep -q -e '<!--' "$root/scripts/macos/${p%% *}.entitlements" || fail "${p%% *}.entitlements has a comment"
done
# refused WHAT WORD: the last run made no archive, and says why.
refused() {
  [ "$status" != 0 ] || fail "$1 was taken"
  [ ! -e "$work/signed" ] || [ -z "$(ls -A "$work/signed")" ] || fail "$1: an archive was made"
  [[ "$err" == *"$2"* ]] || fail "$1: doesn't say '$2': $err"
}
for b in sign verify display; do
  rm -rf "$work/signed"
  ran BREAKS=$b "$sign" "$archive" "$hash" "$work/signed"
  refused "a codesign that fails to $b" ""
done
ran "$sign" "$archive" "" "$work/signed"
refused "no identity" "usage"
# --check, on what was installed: what is signed in part isn't signed.
# checked WHAT WORD ENGINE-FIELDS: --check of a good jharness and an engine that was signed with these fields; WORD - for one that passes.
e=$(base64 < "$root/scripts/macos/jharness-engine.entitlements" | tr -d '\n') j=$(base64 < "$root/scripts/macos/jharness.entitlements" | tr -d '\n')
checked() {
  rm -rf "$work/bin1"
  mkdir "$work/bin1"
  echo "SIGNED|$hash|dev.jharness.jharness|runtime|yes|$j" > "$work/bin1/jharness"
  echo "$3" > "$work/bin1/jharness-engine"
  ran "$sign" --check "$work/bin1"
  if [ "$2" = - ]; then [ "$status" = 0 ] || fail "--check refused $1: $err"
  else [ "$status" != 0 ] && [[ "$err" == *"$2"* ]] || fail "--check with $1 doesn't say '$2' (exit code $status): $err"; fi
}
i=dev.jharness.jharness-engine
checked "a good engine" - "SIGNED|$hash|$i|runtime|yes|$e"
checked "a good engine with another flag" - "SIGNED|$hash|$i|kill,runtime|yes|$e"
checked "an unsigned engine" "jharness-engine isn't signed with a Developer ID" "program"
checked "an engine without an identity" "jharness-engine isn't signed with a Developer ID" "SIGNED|-|$i|runtime|yes|$e"
checked "an engine of another name" "jharness-engine has another identifier" "SIGNED|$hash|jharness-engine|runtime|yes|$e"
checked "an engine without the hardened runtime" "jharness-engine is signed without the hardened runtime" "SIGNED|$hash|$i|none|yes|$e"
checked "an engine without a timestamp" "jharness-engine has no secure timestamp" "SIGNED|$hash|$i|runtime||$e"
checked "an engine with the microphone" "jharness-engine has other entitlements" "SIGNED|$hash|$i|runtime|yes|$j"

# What `jharness update` refuses in an archive is found where the archive is made (scripts/archive-headers.py), and signing passes nothing on that has it.
headers=$root/scripts/archive-headers.py
ran "$sign" "$archive" "$hash" "$work/signed"
ran python3 -I "$headers" "$work/signed/jharness-macos-aarch64.tar.gz" macos-aarch64
[ "$status" = 0 ] || fail "the signed archive's headers are refused: $err"
while IFS='|' read -r what word; do
  python3 -I - "$what" "$archive" "$work/odd.tar.gz" <<'EOT'
import io, sys, tarfile
what, source, to = sys.argv[1:]
top = "jharness-macos-aarch64"
fmt = tarfile.PAX_FORMAT if what.startswith("pax") else tarfile.USTAR_FORMAT
with tarfile.open(source) as old, tarfile.open(to, "w:gz", format=fmt, pax_headers={"comment": "x"} if what == "pax for all" else None) as new:
    for m in old:
        if what == "pax for one" and m.name.endswith("/jharness"):
            m.pax_headers = {"LIBARCHIVE.xattr.com.apple.provenance": "AQ"}
        new.addfile(m, old.extractfile(m) if m.isfile() else None)
    more = tarfile.TarInfo({"apple": top + "/._jharness", "outside": "other/x", "beside": top + "x/y", "up": top + "/../x"}.get(what, top + "/more"))
    if what == "link":
        more.type, more.linkname = tarfile.SYMTYPE, "jharness"
    if what == "hard link":
        more.type, more.linkname = tarfile.LNKTYPE, top + "/jharness"
    if not what.startswith("pax"):
        new.addfile(more, io.BytesIO(b""))
EOT
  ran python3 -I "$headers" "$work/odd.tar.gz" macos-aarch64
  [ "$status" = 1 ] && [[ "$err" == *"$word"* ]] || fail "an archive with '$what' doesn't end with '$word' (exit code $status): $err"
done <<'EOT'
pax for one|type 'x'
pax for all|type 'g'
apple|._jharness
link|type '2'
hard link|type '1'
outside|other/x
beside|jharness-macos-aarch64x/y
up|..
EOT
head -c 20000 "$archive" > "$work/odd.tar.gz"
ran python3 -I "$headers" "$work/odd.tar.gz" macos-aarch64
[ "$status" = 1 ] || fail "an archive that breaks off has good headers (exit code $status)"
# macOS's tar puts the extended attributes of a file into headers of their own: here one that does whatever it is told not to.
real_tar=$(command -v tar)
cat > "$work/tools/tar" <<EOT
#!/bin/bash
case "\$*" in *-czf*) "$real_tar" -C "\$2" --format=pax --pax-option=comment=x -czf "\${@: -2:1}" "\${@: -1}" ;; *) exec "$real_tar" "\$@" ;; esac
EOT
chmod +x "$work/tools/tar"
rm -rf "$work/signed"
ran "$sign" "$archive" "$hash" "$work/signed"
refused "an archive packed with pax headers" "type 'g'"
rm "$work/tools/tar"

# The certificate goes into a keychain of its own, from which the one Developer ID is taken.
cat > "$work/tools/security" <<'EOT'
#!/bin/bash
echo "security $*" >> "$STAND/asked"
[ "$1" != "${BREAKS:-}" ] || { echo "security: $1: refused" >&2; exit 1; }
case "$1" in
  create-keychain) touch "${*: -1}" ;;
  import) [ "$(cat "$2")" = "the certificate" ] || { echo "security: no certificate in $2" >&2; exit 1; } ;;
  list-keychains) [ $# -gt 3 ] || printf '    "/Users/x/Library/Keychains/login.keychain-db"\n' ;;
  find-identity) printf '%b' "$IDENTITIES" ;;
  delete-keychain) rm "$2" ;;
esac
EOT
chmod +x "$work/tools/security"
keychain=$root/scripts/macos-keychain.sh kc=$work/release.keychain-db
one="  1) $hash \"Developer ID Application: Some One (TEAM123456)\"\n" valid="     1 valid identities found\n"
p12=$(printf 'the certificate' | base64)
made() { rm -f "$kc" "$work/asked"; ran MACOS_CERTIFICATE_P12="$p12" MACOS_CERTIFICATE_PASSWORD=hunter2 "$@" "$keychain" create "$kc"; }
made IDENTITIES="$one$valid"
[ "$status" = 0 ] && [ "$out" = "$hash" ] || fail "the keychain's identity is '$out', not $hash: $err"
grep -q "^security list-keychains -d user -s $kc /Users/x/Library/Keychains/login.keychain-db\$" "$work/asked" || fail "the new keychain isn't searched, or the others aren't any more"
grep -q "^security import .* -T /usr/bin/codesign\$" "$work/asked" || fail "other programs than codesign may use the certificate"
made IDENTITIES="  1) FEDCBA9876543210FEDCBA9876543210FEDCBA98 \"Apple Development: Some One (TEAM123456)\"\n$one     2 valid identities found\n"
[ "$out" = "$hash" ] || fail "of two identities '$out' was taken, not the Developer ID"
for ids in "     0 valid identities found\n" "$one${one/0123/3210}$valid"; do
  made IDENTITIES="$ids"
  [ "$status" != 0 ] && [ -z "$out" ] && [[ "$err" == *"one Developer ID Application certificate"* ]] || fail "an identity was made up of '$ids': $out $err"
done
for b in create-keychain unlock-keychain import set-key-partition-list find-identity; do
  made IDENTITIES="$one$valid" BREAKS=$b
  [ "$status" != 0 ] && [ -z "$out" ] || fail "a failed $b was passed over"
  case "$out$err" in *hunter2*|*"$p12"*) fail "a secret was printed after a failed $b" ;; esac
  [ -z "$(ls -A "$work/tmp")" ] || fail "a failed $b left the certificate on the disk"
done
made IDENTITIES="$one$valid"
[ -z "$(ls -A "$work/tmp")" ] || fail "the certificate stayed on the disk"
ran "$keychain" delete "$kc"
[ "$status" = 0 ] && [ ! -e "$kc" ] || fail "the keychain wasn't deleted: $err"
# The step that deletes it always runs, also when none was made.
ran "$keychain" delete "$kc"
[ "$status" = 0 ] || fail "no keychain to delete is an error: $err"

# Notarization: Accepted, and nothing else, is a yes.
cat > "$work/tools/xcrun" <<'EOT'
#!/bin/bash
echo "xcrun $*" >> "$STAND/asked"
verb=$2
[ "$verb" != log ] || { echo '{"issues": "THE LOG"}'; exit 0; }
while [ $# -gt 0 ]; do [ "$1" != --key ] || cp "$2" "$STAND/key-seen"; shift; done
printf '%b' "$ANSWER"
exit "${CODE:-0}"
EOT
cat > "$work/tools/ditto" <<'EOT'
#!/bin/bash
echo "ditto $*" >> "$STAND/asked"
ls "${*: -2:1}" > "$STAND/zipped"; touch "${*: -1}"
EOT
chmod +x "$work/tools/xcrun" "$work/tools/ditto"
signed=$work/signed-by-id
ran "$sign" "$archive" "$hash" "$signed"
notarized() { rm -f "$work/asked" "$work/key-seen"; ran NOTARY_API_KEY_P8="PRIVATE hunter2" NOTARY_API_KEY_ID=KEYID NOTARY_API_ISSUER_ID=ISSUER "$@" "$root/scripts/macos-notarize.sh" "$signed/jharness-macos-aarch64.tar.gz"; }
id=2efe2717-52ef-43a5-96dc-0797e4ca1041
notarized ANSWER='{"id":"'$id'","status":"Accepted","message":"Processing complete"}\n'
[ "$status" = 0 ] || fail "an accepted submission failed: $err"
[[ "$out" == *"THE LOG"* ]] || fail "the notary's log isn't shown: $out"
[ "$(tr '\n' ' ' < "$work/zipped")" = "jharness jharness-engine " ] || fail "sent to the notary: $(cat "$work/zipped")"
[ "$(cat "$work/key-seen")" = "PRIVATE hunter2" ] || fail "notarytool got another key"
grep -q -e "notarytool submit .*--key-id KEYID --issuer ISSUER --wait --timeout [0-9]*m --output-format json" "$work/asked" || fail "notarytool was asked: $(cat "$work/asked")"
grep -q "notarytool log $id " "$work/asked" || fail "the log of another submission was asked for"
while IFS='|' read -r what answer code log; do
  notarized ANSWER="$answer" CODE="$code"
  [ "$status" != 0 ] || fail "$what counts as notarized"
  if [ "$log" ]; then [[ "$out" == *"THE LOG"* ]] || fail "$what: the log isn't shown"; fi
  case "$out$err" in *hunter2*) fail "$what: the key was printed" ;; esac
  [ -z "$(ls -A "$work/tmp")" ] || fail "$what: the key stayed on the disk"
done <<EOT
an invalid one|{"id":"$id","status":"Invalid"}|0|yes
a rejected one|{"id":"$id","status":"Rejected"}|1|yes
one that takes too long|{"id":"$id","status":"In Progress"}|0|yes
one without a status|{"id":"$id"}|0|yes
an answer that is a list|["Accepted"]|0|
an accepted one after an error|{"id":"$id","status":"Accepted"}|1|yes
no answer||69|
an answer that isn't JSON|status: Accepted|0|
EOT
tools=""

# --- release.json and its signature (scripts/release-manifest.py, release-sign.sh), with keys made here ---
manifest() { python3 -I "$root/scripts/release-manifest.py" "$@"; }
rel=$work/release
mkdir "$rel"
for t in linux-amd64 linux-aarch64 macos-aarch64; do echo "archive for $t" > "$rel/jharness-$t.tar.gz"; done
ran python3 -I "$root/scripts/release-manifest.py" write 1.2.3 stable "$rel"
[ "$status" = 0 ] || fail "release.json wasn't written: $err"
python3 -I - "$rel" <<'EOT' || fail "release.json isn't as the spec has it: $(cat "$rel/release.json")"
import hashlib, json, os, re, sys
folder = sys.argv[1]
r = json.load(open(os.path.join(folder, "release.json")))
assert list(r) == ["name", "version", "channel", "published", "files"], list(r)
assert (r["name"], r["version"], r["channel"]) == ("jharness", "1.2.3", "stable")
assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", r["published"])
assert len(r["files"]) == 3
for f, e in r["files"].items():
    data = open(os.path.join(folder, f), "rb").read()
    assert e == {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}, f
EOT
manifest check 1.2.3 stable "$rel" > /dev/null || fail "a release that fits its release.json is refused"
cp "$rel/release.json" "$work/good.json"
# misfit WHAT WORD ARGS...: `check` refuses what lies in the folder now, which is then put right again.
misfit() {
  local what=$1 word=$2
  shift 2
  ran python3 -I "$root/scripts/release-manifest.py" check "$@" "$rel"
  [ "$status" = 1 ] && [[ "$err" == *"$word"* ]] || fail "$what: exit code $status, without '$word': $err"
  cp "$work/good.json" "$rel/release.json"
}
misfit "another version" "version" 1.2.4 stable
misfit "a trial taken for a release" "channel" 1.2.3 trial
echo "archive for linux-amd6X" > "$rel/jharness-linux-amd64.tar.gz"
misfit "a changed archive" "jharness-linux-amd64.tar.gz: sha256" 1.2.3 stable
echo "archive for linux-amd64 and more" > "$rel/jharness-linux-amd64.tar.gz"
misfit "a longer archive" "jharness-linux-amd64.tar.gz" 1.2.3 stable
echo "archive for linux-amd64" > "$rel/jharness-linux-amd64.tar.gz"
mv "$rel/jharness-macos-aarch64.tar.gz" "$work/mac"
misfit "an archive that is gone" "macos-aarch64" 1.2.3 stable
ran python3 -I "$root/scripts/release-manifest.py" write 1.2.3 stable "$rel"
[ "$status" = 1 ] || fail "a release without macOS was written down"
ran python3 -I "$root/scripts/release-manifest.py" write 1.2.3 trial "$rel"
[ "$status" = 0 ] || fail "a trial without macOS wasn't written down: $err"
mv "$work/mac" "$rel/jharness-macos-aarch64.tar.gz"
misfit "an archive that isn't named" "macos-aarch64" 1.2.3 trial
sed 's/"channel": "stable"/"channel": "trial", "channel": "stable"/' "$work/good.json" > "$rel/release.json"
misfit "a name twice" "twice" 1.2.3 stable
for bad in "1.2 stable" "1.2.3 nightly" "v1.2.3 stable"; do
  # shellcheck disable=SC2086 # two words
  ran python3 -I "$root/scripts/release-manifest.py" write $bad "$rel"
  [ "$status" = 2 ] || fail "'$bad' was written down (exit code $status)"
done
cp "$work/good.json" "$rel/release.json"

mkdir "$work/keys"
for k in release backup; do
  openssl genpkey -algorithm ed25519 -out "$work/keys/$k.pem" 2> /dev/null
  echo "$k $(openssl pkey -in "$work/keys/$k.pem" -pubout -outform DER | base64)" >> "$work/keys/public.txt"
done
sig=$rel/release.json.sig
# As in a run for a pushed tag, which alone signs a manifest with the channel stable.
signs() { rm -f "$sig"; ran GITHUB_EVENT_NAME=push GITHUB_REF=refs/tags/v1.2.3 RELEASE_SIGNING_KEY="$1" "$root/scripts/release-sign.sh" "$rel" "$work/keys/public.txt"; }
signs "$(cat "$work/keys/release.pem")"
[ "$status" = 0 ] || fail "release.json wasn't signed: $err"
[ "$(wc -c < "$sig" | tr -d ' ')" = 64 ] || fail "the signature isn't 64 bytes"
openssl pkeyutl -verify -rawin -pubin -inkey <(openssl pkey -in "$work/keys/release.pem" -pubout) -in "$rel/release.json" -sigfile "$sig" > /dev/null || fail "the signature isn't one of release.json"
keyid=$(openssl pkey -in "$work/keys/release.pem" -pubout -outform DER | sha256sum | cut -c1-16)
[[ "$out" == *"$keyid"* ]] || fail "the key's ID, $keyid, isn't named: $out"
openssl genpkey -algorithm ed25519 -out "$work/keys/other.pem" 2> /dev/null
openssl genpkey -algorithm rsa -out "$work/keys/rsa.pem" 2> /dev/null
for k in backup other rsa none; do
  text=$(cat "$work/keys/$k.pem" 2> /dev/null || echo "no key")
  signs "$text"
  [ "$status" != 0 ] || fail "the key '$k' signed the release"
  [ ! -e "$sig" ] || fail "the key '$k' left a signature"
  [ "$k" = none ] || [[ "$out$err" != *"$(sed -n 2p <<< "$text")"* ]] || fail "the key '$k' was printed"
  [ -z "$(ls -A "$work/tmp")" ] || fail "the key '$k' stayed on the disk"
done

# A trial has the same key, and its signature must never make a release: whatever the workflow wrote into the file, this step looks at the run.
key=$(cat "$work/keys/release.pem")
while read -r event ref; do
  rm -f "$sig"
  ran ${event:+GITHUB_EVENT_NAME="$event"} ${ref:+GITHUB_REF="$ref"} RELEASE_SIGNING_KEY="$key" "$root/scripts/release-sign.sh" "$rel" "$work/keys/public.txt"
  [ "$status" != 0 ] && [ ! -e "$sig" ] && [[ "$err" == *"only a pushed version tag"* ]] || fail "a release's manifest was signed in a run for '$event $ref': $err"
done <<'EOT'

workflow_dispatch refs/heads/master
workflow_dispatch refs/tags/v1.2.3
push refs/heads/master
push refs/heads/v1.2.3
push refs/tags/x1.2.3
EOT
for channel in nightly trial; do
  sed "s/\"stable\"/\"$channel\"/" "$work/good.json" > "$rel/release.json"
  ran GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/master RELEASE_SIGNING_KEY="$key" "$root/scripts/release-sign.sh" "$rel" "$work/keys/public.txt"
  if [ $channel = trial ]; then [ "$status" = 0 ]; else [ "$status" != 0 ]; fi || fail "a manifest of the channel $channel: exit code $status: $err"
done
sed 's/"channel": "stable"/"channel": "stable", "channel": "trial"/' "$work/good.json" > "$rel/release.json"
ran RELEASE_SIGNING_KEY="$key" "$root/scripts/release-sign.sh" "$rel" "$work/keys/public.txt"
[ "$status" != 0 ] || fail "a manifest with two channels was signed"
cp "$work/good.json" "$rel/release.json"

# --- The two public keys are the same in all three places ---
keys=$(cut -d' ' -f1,2 "$root/assets/release-keys.txt")
[ "$(cut -d' ' -f1 <<< "$keys" | tr '\n' ' ')" = "release backup " ] || fail "assets/release-keys.txt has other keys than release and backup"
[ "$(sed -n 's/^key_\([a-z]*\)=\([A-Za-z0-9+/=]*\)$/\1 \2/p' "$root/scripts/install.sh")" = "$keys" ] || fail "scripts/install.sh has other keys than assets/release-keys.txt"
[ "$(grep -o 'MCowBQYDK2VwAyEA[A-Za-z0-9+/=]*' "$root/docs/releasing.md")" = "$(cut -d' ' -f2 <<< "$keys")" ] || fail "docs/releasing.md has other keys than assets/release-keys.txt"
while read -r name key; do
  id=$(base64 --decode <<< "$key" | sha256sum | cut -c1-16)
  grep -q "^| \`$name\` | \`$id\` |" "$root/docs/releasing.md" || fail "docs/releasing.md doesn't give the ID $id of the key '$name'"
done <<< "$keys"

if [ "$fails" -gt 0 ]; then
  echo "signing-check: $fails failed" >&2
  exit 1
fi
echo "signing-check: pass"
