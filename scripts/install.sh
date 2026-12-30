#!/bin/sh
# Installs jharness from a GitHub release. Before that it checks the release's signature when openssl can (spec 218), the archive's SHA-256 (spec 062), and
# its build attestation when gh is installed and logged in (spec 178).
#
#   curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh
#   curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh -s -- --require-signature --require-attestation
#
# JHARNESS_VERSION      a version such as 0.1.0 (default: the latest release); those before 0.0.7 have an installer of their own
# JHARNESS_INSTALL_DIR  where the programs go (default: ~/.local/bin; no sudo needed)
# JHARNESS_DOC_DIR      where the license and third-party notices go (default: share/doc/jharness beside the
#                       install folder, so ~/.local/share/doc/jharness)
# JHARNESS_DOWNLOAD_BASE  a URL or file:// folder with the release files, instead of GitHub (for tests and mirrors)
# JHARNESS_SIGNATURE    auto (default): check the release's signature when openssl can, and install nothing when it is wrong or missing, but
#                       0.0.7, when JHARNESS_VERSION names it, and a file:// folder may have none; require: install nothing unless it passes
#                       (the same as --require-signature)
# JHARNESS_ATTESTATION  auto (default): check the attestation when gh can; require: install nothing unless it passes
#                       (the same as --require-attestation)
# JHARNESS_GH           the gh command (default: gh)
set -eu

# The keys that sign a release: the release workflow's, and a second one that is kept offline. They are those of assets/release-keys.txt, which
# scripts/signing-check.sh holds them to; nothing else adds one.
key_release=MCowBQYDK2VwAyEA9U3u4EikXfCe2Ryv2u7QNiFBtrrN/ylJwj8u63m3W6k=
key_backup=MCowBQYDK2VwAyEA0H4GRUctm74znPLUJJvKxwuoJUbxw9rt/7/qiTXdLn0=

repo=canmogol/jharness.dev
version=${JHARNESS_VERSION:-latest}
dir=${JHARNESS_INSTALL_DIR:-$HOME/.local/bin}
doc=${JHARNESS_DOC_DIR:-$(dirname "$dir")/share/doc/jharness}
base=${JHARNESS_DOWNLOAD_BASE:-}
signature=${JHARNESS_SIGNATURE:-auto}
attestation=${JHARNESS_ATTESTATION:-auto}
gh=${JHARNESS_GH:-gh}

die() {
  echo "install.sh: $*" >&2
  exit 1
}

for arg in "$@"; do
  case "$arg" in
    --require-signature) signature=require ;;
    --require-attestation) attestation=require ;;
    *) die "unknown option $arg (there are --require-signature and --require-attestation)" ;;
  esac
done
case "$signature" in
  auto | require) ;;
  *) die "JHARNESS_SIGNATURE is auto or require, not $signature" ;;
esac
case "$attestation" in
  auto | require) ;;
  *) die "JHARNESS_ATTESTATION is auto or require, not $attestation" ;;
esac

command -v curl >/dev/null 2>&1 || die "curl is needed"
command -v tar >/dev/null 2>&1 || die "tar is needed"

os=$(uname -s)
arch=$(uname -m)
if [ "$os" = Darwin ] && [ "$arch" = x86_64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64 # a Rosetta shell on Apple silicon
fi
case "$os/$arch" in
  Linux/x86_64 | Linux/amd64) target=linux-amd64 ;;
  Linux/aarch64 | Linux/arm64) target=linux-aarch64 ;;
  Darwin/arm64) target=macos-aarch64 ;;
  Darwin/x86_64) die "Intel Macs aren't supported" ;;
  *) die "no jharness build for $os $arch (there are linux-amd64, linux-aarch64 and macos-aarch64)" ;;
esac

if [ -z "$base" ]; then
  if [ "$version" = latest ]; then
    base="https://github.com/$repo/releases/latest/download"
  else
    base="https://github.com/$repo/releases/download/v${version#v}"
  fi
  proto="=https"
else
  proto="=https,file"
fi

# The archives of the releases before 0.0.7 don't say their version, and this installer takes none that doesn't. What comes from a folder says so further down.
case "$base/${version#v}" in
  file://*) ;;
  */0.0.[123456]) die "JHarness ${version#v} has an installer of its own; nothing was installed. To install it: curl -fsSL https://github.com/$repo/releases/download/v${version#v}/install.sh | JHARNESS_VERSION=${version#v} sh" ;;
esac

tmp=$(mktemp -d)
programs="jharness-engine jharness"
placing=no
# What isn't in place yet goes too, however this ends; an end halfway through placing them puts back what was there.
clean() {
  rm -rf "$tmp"
  for p in jharness-engine jharness jharness-model-helper; do
    if [ "$placing" = yes ]; then
      if [ -e "$dir/.$p.$$.old" ]; then
        mv -f "$dir/.$p.$$.old" "$dir/$p" || true
      elif [ ! -e "$dir/.$p.$$.new" ]; then
        case " $programs " in *" $p "*) rm -f "$dir/$p" ;; esac
      fi
    fi
    rm -f "$dir/.$p.$$.new" "$dir/.$p.$$.old"
  done
}
trap clean EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
file="jharness-$target.tar.gz"
fetch() {
  curl -fsSL --proto "$proto" --retry 3 "$base/$1" -o "$tmp/$1" || die "couldn't download $base/$1"
}
# found NAME: fetches a file that a release may lack. It fails when there is none; that a file couldn't be fetched says nothing about whether there is one,
# so any other failure ends the install.
found() {
  code=0
  http=$(curl -fsSL --proto "$proto" --retry 3 -w '%{http_code}' "$base/$1" -o "$tmp/$1" 2> "$tmp/curl") || code=$?
  [ "$code" != 0 ] || return 0
  case "$base" in
    file://*) [ "$code" != 37 ] || [ -e "${base#file://}/$1" ] || return 1 ;;
    *) [ "$http" != 404 ] || return 1 ;;
  esac
  cat "$tmp/curl" >&2
  die "couldn't download $base/$1; nothing was installed"
}

# Spec 218, D-253: the signature is over release.json, which names the version and each archive's SHA-256.
# signed_by KEY FILE SIGNATURE: whether the key made this Ed25519 signature over the file.
signed_by() {
  { echo "-----BEGIN PUBLIC KEY-----"; echo "$1"; echo "-----END PUBLIC KEY-----"; } > "$tmp/key.pem"
  openssl pkeyutl -verify -rawin -pubin -inkey "$tmp/key.pem" -in "$2" -sigfile "$3" >/dev/null 2>&1
}
# Whether this openssl can tell, which macOS's own can't: it must take a signature that is good, and refuse the same one for another text.
openssl_can() {
  known=MCowBQYDK2VwAyEA4myuoFHvcssl+lGkTVsy8RCLwCqKyf5LUVJoK4/JO1c=
  printf jharness > "$tmp/good"
  printf other > "$tmp/bad"
  echo "RbtDx6kCuxpogs6Q89s1DY4QxzlXb7F5KWCdV95061YoJQCXZd6XKA2o8u/QhSCe8iwREJHg09yd9SdoQh2MBg==" | openssl base64 -d -A > "$tmp/known.sig" 2>/dev/null &&
    signed_by "$known" "$tmp/good" "$tmp/known.sig" && ! signed_by "$known" "$tmp/bad" "$tmp/known.sig"
}
not_signed() {
  [ "$signature" = require ] && die "$1, so the release's signature can't be checked; nothing was installed"
  echo "The release's signature wasn't checked ($1)"
}
signed_version=""
signed_sha=""
if ! command -v openssl >/dev/null 2>&1; then
  not_signed "openssl isn't installed"
elif ! openssl_can; then
  not_signed "this openssl can't check an Ed25519 signature; OpenSSL 3.0 or later can, macOS's own can't"
elif ! found release.json.sig; then
  case "$base" in
    # A build or a candidate has none. It may be there all the same: the address may be written so that curl finds the file and the shell doesn't.
    file://*) not_signed "there is no release.json.sig in $base that can be read" ;;
    *)
      # 0.0.7 is the last release without a signature, and must have been asked for by its name: whoever serves a release without one as the newest gets nowhere.
      # An older release that is signed can still be given as the newest: the signature holds, and the last lines name the version.
      case "${version#v}" in
        0.0.7) not_signed "this release has none, like every one up to 0.0.7" ;;
        *) die "there is no $base/release.json.sig; nothing was installed. A release after 0.0.7 always has a signature: this one was changed, is incomplete or doesn't exist. 0.0.7 is the last one without: JHARNESS_VERSION=0.0.7 installs it" ;;
      esac ;;
  esac
else
  fetch release.json
  signed_by "$key_release" "$tmp/release.json" "$tmp/release.json.sig" || signed_by "$key_backup" "$tmp/release.json" "$tmp/release.json.sig" ||
    die "release.json isn't signed with one of JHarness's keys; nothing was installed"
  # Only now is it read. Without blanks each field has one form; what comes before "files" is about the release, and each file's entry is one pair of braces.
  json=$(tr -d ' \t\r\n' < "$tmp/release.json")
  field() { printf '%s\n' "${json%%\"files\":*}" | sed -n 's/.*"'"$1"'":"\([^"]*\)".*/\1/p'; }
  [ "$(field name)" = jharness ] || die "the signed release.json isn't one of jharness; nothing was installed"
  signed_version=$(field version)
  [ "$version" = latest ] || [ "$signed_version" = "${version#v}" ] || die "the signed release.json is that of version $signed_version, not ${version#v}; nothing was installed"
  case "$(field channel)/$base" in
    stable/* | trial/file://*) ;;
    *) die "$signed_version from $base is a trial, not a release; nothing was installed" ;;
  esac
  signed_sha=$(printf '%s\n' "$json" | sed -n 's/.*"'"$file"'":{\([^{}]*\)}.*/\1/p' | sed -n 's/.*"sha256":"\([0-9a-f]*\)".*/\1/p')
  [ -n "$signed_sha" ] || die "the signed release.json doesn't name $file; nothing was installed"
fi
fetch "$file"
fetch SHA256SUMS

want=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
[ -n "$want" ] || die "SHA256SUMS has no line for $file"
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | awk '{ print $1 }'; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | awk '{ print $1 }'; }
else
  die "sha256sum or shasum is needed to check the download"
fi
got=$(sha256 "$tmp/$file")
if [ -n "$signed_sha" ]; then
  [ "$got" = "$signed_sha" ] || die "$file doesn't match the signed release.json (got $got, expected $signed_sha); nothing was installed"
fi
[ "$got" = "$want" ] || die "$file doesn't match SHA256SUMS (got $got, expected $want); nothing was installed"

# The version that the archive says it is, from its bill of materials: what was asked for is compared with it, and the
# attestation must be one for that version's tag. So an older release of ours can't take the place of the one that was named.
holds=$(tar -xzOf "$tmp/$file" "jharness-$target/sbom.cdx.json" 2>/dev/null |
  awk -F'"' '$2 == "name" { mine = $4 == "jharness" } $2 == "version" && mine { print $4; exit }' || true)
case "$holds" in
  '' | *[!0-9A-Za-z.-]*) die "$file doesn't say which version it holds; nothing was installed (0.0.6 and earlier need the install.sh of their own release, run with JHARNESS_VERSION set to that version)" ;;
esac
[ "$version" = latest ] || [ "$holds" = "${version#v}" ] || die "$file holds version $holds, not ${version#v}; nothing was installed"
if [ -n "$signed_sha" ]; then
  [ "$holds" = "$signed_version" ] || die "$file holds version $holds, and the signed release.json is that of $signed_version; nothing was installed"
  echo "Checked the release's signature: release.json of $signed_version is signed with JHarness's key and names this $file"
fi

# SHA256SUMS comes from the same release, so it only proves the download is whole. The attestation proves this
# repository's release workflow built the archive (spec 178, D-214). gh exits 4 when it isn't logged in.
workflow="$repo/.github/workflows/release.yml"
# A pushed tag starts it.
ref=refs/tags/v$holds
by_hand="gh attestation verify $file --repo $repo --signer-workflow $workflow --source-ref $ref"
not_checked() {
  [ "$attestation" = require ] && die "$1, so the build attestation can't be checked; nothing was installed"
  echo "The build attestation wasn't checked ($1); SHA256SUMS matched. To check it: $by_hand"
}
if ! command -v "$gh" >/dev/null 2>&1; then
  not_checked "gh isn't installed"
elif ! "$gh" attestation verify --help >/dev/null 2>&1; then
  not_checked "this gh has no attestation command; gh 2.49 or later has"
else
  set -- "$tmp/$file" --repo "$repo" --signer-workflow "$workflow" --source-ref "$ref"
  status=0
  "$gh" attestation verify "$@" > "$tmp/attestation" 2>&1 || status=$?
  if [ "$status" = 0 ]; then
    echo "Checked the build attestation: $repo's release workflow built $file"
  elif [ "$status" = 4 ]; then
    not_checked "gh isn't logged in; run gh auth login"
  elif grep -Eq "^(error creating Sigstore verifier: |Error: (failed to (find recognized issuer from bundle content|choose verifier based on provided bundle issuer): )?(failed to (create (Public Good|GitHub)( Sigstore)? verifier|create TUF client|get trusted root): |(public good|GitHub) verifier is not available ))" "$tmp/attestation"; then
    # gh got no further than its own start, so it says nothing about the file.
    cat "$tmp/attestation" >&2
    die "$file's build attestation couldn't be checked: gh couldn't start its verifier or get the trust data it needs; nothing was installed. Try again later, or from another network (a proxy, a firewall or IPv6 may be in the way): gh gets the data from tuf-repo-cdn.sigstore.dev and tuf-repo.github.com. A newer gh may help too"
  else
    cat "$tmp/attestation" >&2
    die "$file's build attestation doesn't verify (gh exited $status); nothing was installed"
  fi
fi

tar -C "$tmp" -xzf "$tmp/$file"
# Until 0.0.7 an archive had a third program, the local reviewer's model process: an archive of that time still brings it.
[ ! -f "$tmp/jharness-$target/jharness-model-helper" ] || programs="$programs jharness-model-helper"
# mv would put a program into a folder of its name.
for p in $programs; do
  [ -f "$tmp/jharness-$target/$p" ] || die "$file has no $p; nothing was installed"
  [ ! -d "$dir/$p" ] || die "$dir/$p is a folder; nothing was installed"
done
mkdir -p "$dir"
# jharness looks for its engine next to itself. All are there before one takes its place, and what they replace is kept until
# all are in place, so that the programs always fit each other.
for p in $programs; do
  cp "$tmp/jharness-$target/$p" "$dir/.$p.$$.new"
  chmod 755 "$dir/.$p.$$.new"
done
for p in $programs; do
  [ ! -e "$dir/$p" ] || ln "$dir/$p" "$dir/.$p.$$.old" 2>/dev/null || cp -p "$dir/$p" "$dir/.$p.$$.old"
done
placing=yes
for p in $programs; do
  mv -f "$dir/.$p.$$.new" "$dir/$p" || die "couldn't put $p into $dir; what was there before is back"
done
placing=no

# Spec 244: jharness runs the local reviewer's model itself now, so nothing uses the third program any more. It goes when it is one
# of ours, which its checksum says: these are of every release that had one (0.0.7 brought 0.0.6's). Any other file of its name
# isn't ours to delete.
helpers="
d9895ffd4bdc5eb6e8d4abc1e9c35aff44eaeda805b0a0e24b4a5797a5956f62 0.0.2 linux-amd64
8b90e482ddae4779f5ef70a9a707c5d512d58e86db1400553208bd93890f78c1 0.0.2 linux-aarch64
1f254982c5591a4fd84f1fe02b030719cff75d5c69c91cef56643b837342f7b0 0.0.2 macos-aarch64
b39df995fb8bd92ae5d0442872d934e9124cc358a2ad0c9832374c67cc116468 0.0.3 linux-amd64
638ec844209f9e8a54380f7a28d9e094a258aeee62eacbcf41f8e64e3b3969a5 0.0.3 linux-aarch64
a0f275aa7dc04c1c10c86e59351d389182f844bf72fc4c363b2617571c45c302 0.0.3 macos-aarch64
3ae70e0104e291ea6f4fcc1551b3e24d90292ef63097ae5c25061d9516baf3a7 0.0.4 linux-amd64
6d894bb897cb4f19febc1abd12fc9f109fb50d3699dfe363abcd8fe029ea24b1 0.0.4 linux-aarch64
0fe63cb36389db4c619afb101f8581fd1c60c851a08460a53007df9c9c1ddd4e 0.0.4 macos-aarch64
27ec16ef318a54f3cbdf46e45b4e6cbdea2755f836e2a1e74b9d3c8344fc9532 0.0.5 linux-amd64
ec6ce4ea5cb0e5b3fee99bf129c22218417cac19ae3e85df47a3c634bd8e9f77 0.0.5 linux-aarch64
14f8da7ebafd29e6744bdb3abf502c16c45eacc04beb477323298b3295191075 0.0.5 macos-aarch64
989518bd933c94a696fa48128844b4fc92c0e61d0cccce846dd2049bce2da7b3 0.0.6 linux-amd64
177cfe60a71c448fbe9ed0a5c618a1f70fe93cba0b09ea06118cb4d6289c276e 0.0.6 linux-aarch64
efcb51be6736a4b45fb5f70f893befdde2a80555d6e4203dc21b15e8eeb510c1 0.0.6 macos-aarch64
"
helper="$dir/jharness-model-helper"
case " $programs " in
  *" jharness-model-helper "*) ;;
  *)
    if [ -e "$helper" ] || [ -L "$helper" ]; then
      came=""
      if [ -f "$helper" ] && [ ! -L "$helper" ]; then
        came=$(echo "$helpers" | awk -v h="$(sha256 "$helper" 2>/dev/null || true)" 'h != "" && $1 == h { print $2 }')
      fi
      if [ -z "$came" ]; then
        echo "Note: JHarness doesn't use $helper any more. It was left there, as its checksum isn't that of one we released; delete it if you don't need it."
      elif rm -f "$helper" 2>/dev/null; then
        echo "Removed $helper, which came with JHarness $came (its checksum says so): jharness runs the local reviewer's model itself now"
      else
        echo "install.sh: warning: couldn't remove $helper, which nothing uses any more" >&2
      fi
    fi ;;
esac

# Spec 199: the license and the third-party notices go with the binaries; the libraries' licenses ask for them.
# The binaries are already in place, so a doc folder that can't be written warns and the install carries on.
pkg="$tmp/jharness-$target"
install_docs() {
  mkdir -p "$doc" &&
    cp "$pkg/THIRD-PARTY-NOTICES.md" "$doc/" &&
    { [ ! -f "$pkg/LICENSE" ] || cp "$pkg/LICENSE" "$doc/"; } &&
    { [ ! -d "$pkg/third-party-licenses" ] || cp -R "$pkg/third-party-licenses" "$doc/"; }
}
docs=none
if [ -f "$pkg/THIRD-PARTY-NOTICES.md" ]; then
  if install_docs; then
    docs=installed
  else
    docs=failed
  fi
fi

echo "Installed $("$dir/jharness" --version 2>/dev/null || echo jharness) to $dir/jharness"
case "$docs" in
  installed) echo "The license and third-party notices are in $doc" ;;
  failed)
    echo "install.sh: warning: couldn't put the license and third-party notices in $doc;" \
      "they are in the release archive, or set JHARNESS_DOC_DIR to a folder you can write and install again" >&2 ;;
esac
case ":$PATH:" in
  *":$dir:"*) ;;
  *)
    # The file the user's login shell reads: zsh (macOS's default) never reads ~/.profile.
    case "${SHELL:-}" in
      */zsh) rc=.zprofile ;;
      *) rc=.profile ;;
    esac
    echo "$dir isn't on your PATH; add it, for example: echo 'export PATH=\"$dir:\$PATH\"' >> ~/$rc" ;;
esac
# Another jharness earlier on PATH (an older install, Homebrew's) would run instead of this one.
first=$(command -v jharness 2>/dev/null || true)
if [ -n "$first" ] && [ "$first" != "$dir/jharness" ]; then
  echo "Note: $first comes first on your PATH ($("$first" --version 2>/dev/null || echo "unknown version")), so \`jharness\` runs that one."
  echo "      Remove it, or put $dir before it on your PATH."
fi
