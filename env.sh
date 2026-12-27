# Source this from bash: the project's own Bun (scripts/setup.sh fetches it), with its caches inside this folder.
JH_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export JH_ROOT BUN_INSTALL=$JH_ROOT/tools/bun
PATH=$JH_ROOT/tools/bun-$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/x64/; s/arm64/aarch64/'):$PATH
export PATH
