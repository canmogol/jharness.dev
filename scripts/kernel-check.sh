#!/bin/bash
# Builds src/reviewer/kernel.wasm, the local reviewer's module, from kernel.c beside it (spec 244), with a Zig pinned by its checksum in scripts/zig.sha256.
#   scripts/kernel-check.sh          builds it into work/kernel and fails unless its bytes are the checked-in ones
#   scripts/kernel-check.sh write    puts what it builds in their place
# Only a change of kernel.c needs this: JHarness is built with the checked-in module. Zig (57 MB, 400 unpacked) goes into tools/, nothing is installed.
set -euo pipefail
[ $# -eq 0 ] || [ "$*" = write ] || { echo "usage: scripts/kernel-check.sh [write]" >&2; exit 2; }
cd "$(dirname "$0")/.."
Z=0.17.1; n=zig-$(uname -m | sed 's/arm64/aarch64/')-$(uname -s | sed 's/Darwin/macos/; s/Linux/linux/')-$Z
sha() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
if [ ! -x "tools/$n/zig" ]; then
  file=tools/dl/$n.tar.xz
  mkdir -p tools/dl
  # CI keeps the archive in its cache; it is checked all the same.
  [ -f "$file" ] || curl -fsSL --retry 3 -o "$file" "https://ziglang.org/download/$Z/$n.tar.xz"
  want=$(awk -v n="$n.tar.xz" '$2 == n { print $1 }' scripts/zig.sha256)
  [ -n "$want" ] && [ "$want" = "$(sha "$file")" ] || { rm -f "$file"; echo "$n.tar.xz has the wrong checksum" >&2; exit 1; }
  tar -C tools -xJf "$file"
fi
mkdir -p work/kernel
export ZIG_GLOBAL_CACHE_DIR=$PWD/work/kernel/cache ZIG_LOCAL_CACHE_DIR=$PWD/work/kernel/cache
# No fused multiply-add of the compiler's own (-ffp-contract=off): each rounding is as kernel.c has it. The memory is the caller's, shared by its threads, each
# of which sets its own __stack_pointer.
"tools/$n/zig" cc -target wasm32-freestanding -mcpu=generic+simd128+atomics+bulk_memory -O3 -ffp-contract=off -nostdlib -Wall -Wextra -Werror \
  -Wl,--no-entry -Wl,--import-memory -Wl,--shared-memory -Wl,--max-memory=1073741824 -Wl,--strip-all -Wl,--export=__stack_pointer -Wl,-z,stack-size=65536 \
  -o work/kernel/kernel.wasm src/reviewer/kernel.c
if [ "${1:-}" = write ]; then
  cp work/kernel/kernel.wasm src/reviewer/kernel.wasm
  chmod 644 src/reviewer/kernel.wasm
elif ! cmp work/kernel/kernel.wasm src/reviewer/kernel.wasm; then
  echo "kernel-check: src/reviewer/kernel.wasm isn't what kernel.c gives; after a change of kernel.c run scripts/kernel-check.sh write" >&2
  exit 1
fi
echo "kernel-check: $(sha work/kernel/kernel.wasm), $(wc -c < work/kernel/kernel.wasm | tr -d ' ') bytes"
