#!/usr/bin/env bash
# Spec 185 (D-221): runs the npm build tool tests with Ubuntu 24.04's own npm 9.2.0 (Debian's packaging, with
# https-proxy-agent 7, which never sends the proxy URL's credentials) through the real egress proxy and the Linux bridge.
# Linux only: Debian's npm doesn't run on macOS, and there nothing sits between a tool and the proxy.
#
# Usage: scripts/npm9-proxy-check.sh DIR [--setup]
#   DIR gets Node 18.19.1 and the npm packages (about 60 MB). It must be outside /tmp: the sandbox gives each run its own
#   empty /tmp, so a tool kept there can't start. With --setup it only prepares DIR/bin (npm and node) for CI's own run.
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || { [ "$#" -eq 2 ] && [ "$2" != --setup ]; }; then
    echo "usage: $0 DIR [--setup]" >&2
    exit 2
fi
if [ "$(uname -s)" != Linux ]; then
    echo "Linux only: Debian's npm 9 is a Linux package" >&2
    exit 2
fi
case "$1" in
    /tmp/*) echo "DIR must be outside /tmp" >&2; exit 2 ;;
esac
for t in curl ar zstd tar sha256sum; do
    command -v "$t" >/dev/null || { echo "needs $t" >&2; exit 2; }
done
repo="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$1"
dir="$(cd "$1" && pwd)"
cd "$dir"

case "$(uname -m)" in
    x86_64) arch=x64; node_sha=f35f24edd4415cd609a2ebc03be03ed2cfe211d7333d55c752d831754fb849f0 ;;
    aarch64) arch=arm64; node_sha=228ad1eee660fba3f9fd2cccf02f05b8ebccc294d27f22c155d20b233a9d76b3 ;;
    *) echo "no Node 18 build for $(uname -m)" >&2; exit 2 ;;
esac

# name, URL, SHA-256
fetch() {
    if [ ! -f "$1" ]; then
        curl -sSfL -o "$1.part" "$2"
        mv "$1.part" "$1"
    fi
    echo "$3  $1" | sha256sum -c --quiet -
}

pool=http://archive.ubuntu.com/ubuntu/pool/universe/n
fetch node.tar.xz "https://nodejs.org/dist/v18.19.1/node-v18.19.1-linux-$arch.tar.xz" "$node_sha"
fetch npm-upstream.tgz https://registry.npmjs.org/npm/-/npm-9.2.0.tgz e2574f7da94665dd2f717f8e67bd1874134c4b301f8781dabceecdfc3d685071
fetch npm.deb "$pool/npm/npm_9.2.0~ds1-2_all.deb" 06a371996498192c510fe67b058c382c8fc133c264cdfd87298121a6931015fc
fetch https-proxy-agent.deb "$pool/node-proxy-agents/node-https-proxy-agent_7.0.1~0~2023071921-5_all.deb" \
    66834d7229c40c497d7b0f7edda135073ba1baad0035fffe5bcfc8b0eebd52f6
fetch http-proxy-agent.deb "$pool/node-proxy-agents/node-http-proxy-agent_7.0.0~0~2023071921-5_all.deb" \
    f37a8bb91cbf14cad4881793528325f0505f118effca2fc7328146de24280be9
fetch agent-base.deb "$pool/node-proxy-agents/node-agent-base_7.1.0~0~2023071921-5_all.deb" \
    a0f0f47277b9a02b32353dbf2a8088e2af131e1dc7c1826dd566d904e6cc8a8c

mkdir -p node root upstream bin deb
tar -xJf node.tar.xz -C node --strip-components=1
tar -xzf npm-upstream.tgz -C upstream
for d in npm https-proxy-agent http-proxy-agent agent-base; do
    (cd deb && ar x "../$d.deb" data.tar.zst && zstd -dcq data.tar.zst | tar -xf - -C ../root)
done

# Debian's npm first, then Debian's proxy agents; upstream npm 9.2.0's bundled modules stand in for the other node-*
# packages Debian splits out, which have nothing to do with the proxy.
cat > bin/npm <<EOF
#!/bin/sh
NODE_PATH="$dir/root/usr/share/nodejs:$dir/upstream/package/node_modules" exec "$dir/node/bin/node" "$dir/root/usr/share/nodejs/npm/bin/npm-cli.js" "\$@"
EOF
chmod +x bin/npm
# Package scripts call node by name; JHarness puts npm's folder on the tool's PATH.
ln -sf "$dir/node/bin/node" bin/node
echo "npm: $(bin/npm --version) (Debian's), node: $("$dir/node/bin/node" --version)"
if [ "${2:-}" = --setup ]; then
    exit 0
fi

cd "$repo"
PATH="$dir/bin:$PATH" mvn -B -ntp -pl jharness-process -am test -Dsurefire.failIfNoSpecifiedTests=false \
    -Dtest='BuildToolsTest#npm*,ProxyNetworkTest,ProxyBridgeTest'
