#!/bin/bash
# What the tests with real tools need and CI's runners don't have (spec 250): language servers for Python, TypeScript, Go and Java, a JDK with Maven and the
# plugins and packages that work offline, and Chromium with Playwright. Each has its version and checksum here, or in real-tools.sha256, and is held to it before
# anything of it runs; a changed one stops this script. gopls is built from source that Go itself holds to sums.
#
#   scripts/real-tools.sh DIR [REPOSITORY]    # Linux x86-64; fills DIR and Maven's REPOSITORY (~/.m2/repository), and writes DIR/env.sh for `.`
#
# It installs nothing else. Node with npm must be on PATH, and Go for gopls: without Go that one is left out, and said.
set -euo pipefail
[ $# -ge 1 ] && [ $# -le 2 ] || { echo "usage: $0 DIR [REPOSITORY]" >&2; exit 2; }
[ "$(uname -sm)" = "Linux x86_64" ] || { echo "Linux on x86-64 only" >&2; exit 2; }
# JHarness gives each run an empty /tmp, and starts no program that others can change.
case $1 in /tmp/*) echo "DIR must be outside /tmp" >&2; exit 2;; esac
umask 022
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1/dl" "$1/bin" "$1/npm/bin" "$1/npm/lib/node_modules" "$1/browsers"
dir=$(cd "$1" && pwd) m2=${2:-$HOME/.m2/repository}

fetch() { # name, SHA-256, URL
  local f=$dir/dl/$1
  [ -f "$f" ] || { curl -fsSL --retry 3 -o "$f.part" "$3"; mv "$f.part" "$f"; }
  echo "$2  $f" | sha256sum --check --quiet || { rm -f "$f"; echo "$1 from $3 has another checksum" >&2; exit 1; }
}
unpack() { # name, folder: without the archive's top folder
  [ -d "$2" ] && return
  mkdir -p "$2.part"
  tar -xzf "$dir/dl/$1" -C "$2.part" --strip-components="${3:-1}"
  mv "$2.part" "$2"
}
npm=https://registry.npmjs.org modules=$dir/npm/lib/node_modules
package() { # name, version, SHA-256: a package without dependencies, as npm would put it, and none of its scripts is run
  fetch "$1-$2.tgz" "$3" "$npm/$1/-/$1-$2.tgz"
  unpack "$1-$2.tgz" "${4:-$modules}/$1"
}
link() { chmod +x "$modules/$2"; ln -sfn "../lib/node_modules/$2" "$dir/npm/bin/$1"; }

# The Java language server needs Java 25.
fetch jdk.tar.gz 760f91b22c3efc9bd1b64ff950598231be82928cc807e30691a0e7a2995a62c0 \
  "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jdk_x64_linux_hotspot_25.0.5.1_2.tar.gz"
unpack jdk.tar.gz "$dir/jdk"
fetch maven.tar.gz 8ba13121794243e604dbca50439f6ae649ce602675a167129556fd502947b249 \
  https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.10.2/apache-maven-3.10.2-bin.tar.gz
unpack maven.tar.gz "$dir/maven"
fetch jdtls.tar.gz 3621cbc4649c676873676bfde8bcf07bf3ed08da19e04bd98ab8aff5debdf6fd \
  https://download.eclipse.org/jdtls/milestones/1.64.0/jdt-language-server-1.64.0-202612071418.tar.gz
unpack jdtls.tar.gz "$dir/jdtls" 0

package pyright 1.1.414 bf5f473f6167c0d14175492c3263d783b4489a6956e1c06c18e15228e3a3fa42
link pyright-langserver pyright/langserver.index.js
# TypeScript 7 has no tsserver, which the language server needs.
package typescript 6.0.3 33cd0ee1beaa8c9e9d15a9da836c62ddea4c34a42d7c2d349dbc80d94165d22a
link tsc typescript/bin/tsc
package typescript-language-server 6.1.0 7e32f3958f4ce9f6e5d7169dd091602456896d2768a62a32b5abc62ea51767b0
link typescript-language-server typescript-language-server/lib/cli.mjs

# Playwright fetches the browser that its version names, and has no checksum for it. So all files of its two folders are held to one here, before any is run.
# The ffmpeg that comes with them records videos, which no test does: it goes, unchecked and never run.
package playwright 1.65.1 e2ebec5abb40f511c7a4442e83042fd8a4e654c3367e120b76e94a61a8f91e01
mkdir -p "$modules/playwright/node_modules"
package playwright-core 1.65.1 6f5a60be62a4fddfbe7d10c448d8fbd54547da3358f2f8a04211440471ee863e "$modules/playwright/node_modules"
PLAYWRIGHT_BROWSERS_PATH=$dir/browsers node "$modules/playwright/cli.js" install chromium > "$dir/dl/browsers.txt" 2>&1 ||
  { tail -n 5 "$dir/dl/browsers.txt" >&2; exit 1; }
held() { # folder, SHA-256 of the list of its files with theirs
  local got; got=$(cd "$dir/browsers/$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
  [ "$got" = "$2" ] || { echo "$1 has another checksum: $got" >&2; exit 1; }
}
rm -rf "$dir"/browsers/ffmpeg-*
held chromium-1255/chrome-linux64 cdc517739626c4ce3b79194009447da47d4a4420944be45324b49c49c0c93461
held chromium_headless_shell-1255/chrome-headless-shell-linux64 66b32db18fb207a7c11d6dda4b5897ad5533cc0632d5a51006b7b0e01ec5ee00

if command -v go > /dev/null; then
  # The sum that Go's checksum database has for this version; its dependencies are held by the sums in its own go.sum.
  export GOPATH=$dir/go GOBIN=$dir/bin GOFLAGS=-modcacherw GOTOOLCHAIN=local
  sum=$(cd "$dir" && go mod download -json golang.org/x/tools/gopls@v0.25.0 | sed -n 's/^\t"Sum": "\(.*\)",*$/\1/p')
  [ "$sum" = "h1:BF5h3/yaq+++w+mMRlp1Iggdt7sgCRrCIXoWAcgises=" ] || { echo "gopls has another checksum: $sum" >&2; exit 1; }
  (cd "$dir" && go install golang.org/x/tools/gopls@v0.25.0)
else echo "no Go here, so gopls is left out"; fi

# Maven's own packages, plugins among them: those that a build of this small project needs. The list beside this script names each with its checksum. They are
# fetched by that list and held to it, and only then does Maven run, offline: it can take nothing that isn't on the list, and fails when one is missing there.
mkdir -p "$m2"
central=https://repo.maven.apache.org/maven2
(cd "$m2" && while read -r _ path; do [ -f "$path" ] || printf 'url = "%s/%s"\noutput = "%s"\n' "$central" "$path" "$path"; done < "$here/real-tools.sha256") > "$dir/dl/maven.txt"
[ ! -s "$dir/dl/maven.txt" ] || (cd "$m2" && curl -fsSL --retry 3 --parallel --parallel-max 8 --create-dirs -K "$dir/dl/maven.txt")
(cd "$m2" && sha256sum --check --quiet "$here/real-tools.sha256") || { echo "a package of Maven's has another checksum" >&2; exit 1; }
export JAVA_HOME=$dir/jdk
project=$dir/project
mkdir -p "$project/src/main/java/a" "$project/src/main/resources"
echo "package a; class A { com.fasterxml.jackson.core.JsonFactory f; }" > "$project/src/main/java/a/A.java"
echo x > "$project/src/main/resources/x.txt"
cp "$here/real-tools.pom.xml" "$project/pom.xml"
"$dir/maven/bin/mvn" -B -q --offline -f "$project/pom.xml" -Dmaven.repo.local="$m2" install

cat > "$dir/env.sh" <<EOF
export PATH="$dir/bin:$dir/npm/bin:$dir/jdtls/bin:$dir/maven/bin:$dir/jdk/bin:\$PATH"
export JAVA_HOME="$dir/jdk" NPM_CONFIG_PREFIX="$dir/npm" PLAYWRIGHT_BROWSERS_PATH="$dir/browsers"
EOF
echo "real tools in $dir"
