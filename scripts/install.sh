#!/bin/sh
# Installs jharness from a GitHub release and checks its SHA-256 first (spec 062), then its build attestation with
# gh when gh is installed and logged in (spec 178).
#
#   curl -fsSL https://raw.githubusercontent.com/canmogol/bun-jharness/master/scripts/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/canmogol/bun-jharness/master/scripts/install.sh | sh -s -- --require-attestation
#
# JHARNESS_VERSION      a version such as 0.1.0 or 0.1.0-preview.1 (default: the latest release, never a preview)
# JHARNESS_INSTALL_DIR  where the programs go (default: ~/.local/bin; no sudo needed)
# JHARNESS_DOC_DIR      where the license and third-party notices go (default: share/doc/jharness beside the
#                       install folder, so ~/.local/share/doc/jharness)
# JHARNESS_DOWNLOAD_BASE  a URL or file:// folder with the release files, instead of GitHub (for tests and mirrors)
# JHARNESS_ATTESTATION  auto (default): check the attestation when gh can; require: install nothing unless it passes
#                       (the same as --require-attestation)
# JHARNESS_GH           the gh command (default: gh)
set -eu

repo=canmogol/bun-jharness
version=${JHARNESS_VERSION:-latest}
dir=${JHARNESS_INSTALL_DIR:-$HOME/.local/bin}
doc=${JHARNESS_DOC_DIR:-$(dirname "$dir")/share/doc/jharness}
base=${JHARNESS_DOWNLOAD_BASE:-}
attestation=${JHARNESS_ATTESTATION:-auto}
gh=${JHARNESS_GH:-gh}

die() {
  echo "install.sh: $*" >&2
  exit 1
}

for arg in "$@"; do
  case "$arg" in
    --require-attestation) attestation=require ;;
    *) die "unknown option $arg (there is --require-attestation)" ;;
  esac
done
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

tmp=$(mktemp -d)
# What isn't in place yet goes too, however this ends.
clean() {
  rm -rf "$tmp"
  rm -f "$dir/.jharness.$$.new" "$dir/.jharness-engine.$$.new" "$dir/.jharness-model-helper.$$.new"
}
trap clean EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
file="jharness-$target.tar.gz"
fetch() {
  curl -fsSL --proto "$proto" --retry 3 "$base/$1" -o "$tmp/$1" || die "couldn't download $base/$1"
}
fetch "$file"
fetch SHA256SUMS

want=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
[ -n "$want" ] || die "SHA256SUMS has no line for $file"
if command -v sha256sum >/dev/null 2>&1; then
  got=$(sha256sum "$tmp/$file" | awk '{ print $1 }')
elif command -v shasum >/dev/null 2>&1; then
  got=$(shasum -a 256 "$tmp/$file" | awk '{ print $1 }')
else
  die "sha256sum or shasum is needed to check the download"
fi
[ "$got" = "$want" ] || die "$file doesn't match SHA256SUMS (got $got, expected $want); nothing was installed"

# SHA256SUMS comes from the same release, so it only proves the download is whole. The attestation proves this
# repository's release workflow built the archive (spec 178, D-214). gh exits 4 when it isn't logged in.
workflow="$repo/.github/workflows/release.yml"
# It is run by hand on master, before there is a tag.
ref=refs/heads/master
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
# The attestation is as good for an older release of ours: what was asked for is compared with what the archive says it is.
if [ "$version" != latest ]; then
  holds=$(awk -F'"' '$2 == "name" { mine = $4 == "jharness" } $2 == "version" && mine { print $4; exit }' "$tmp/jharness-$target/sbom.cdx.json" 2>/dev/null || true)
  [ "$holds" = "${version#v}" ] || die "$file holds version ${holds:-unknown}, not ${version#v}; nothing was installed"
fi
# mv would put a program into a folder of its name.
for p in jharness-engine jharness jharness-model-helper; do
  [ ! -d "$dir/$p" ] || die "$dir/$p is a folder; nothing was installed"
done
mkdir -p "$dir"
# jharness looks for its engine next to itself. Both are there before either takes its place, so that they always fit.
for p in jharness-engine jharness; do
  [ -f "$tmp/jharness-$target/$p" ] || die "$file has no $p; nothing was installed"
  cp "$tmp/jharness-$target/$p" "$dir/.$p.$$.new"
  chmod 755 "$dir/.$p.$$.new"
done
for p in jharness-engine jharness; do mv -f "$dir/.$p.$$.new" "$dir/$p"; done
# The local reviewer's model process (spec 075) goes next to jharness, which looks for it there.
if [ -f "$tmp/jharness-$target/jharness-model-helper" ]; then
  cp "$tmp/jharness-$target/jharness-model-helper" "$dir/.jharness-model-helper.$$.new"
  chmod 755 "$dir/.jharness-model-helper.$$.new"
  mv -f "$dir/.jharness-model-helper.$$.new" "$dir/jharness-model-helper"
fi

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
