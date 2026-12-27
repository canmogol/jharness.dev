#!/usr/bin/env bash
# Writes assets/charsets.zst from the JDK's own tables: compare/host/charsets.sh. Needs a JDK 25.
set -euo pipefail
cd "$(dirname "$0")/../.."
out=work/charsets; mkdir -p "$out"
java compare/host/Charsets.java "$out"
bun -e '
  const [names, tables] = await Promise.all(["names", "tables"].map(f => Bun.file(`${process.argv[1]}/${f}`).bytes()));
  // The low halves of all characters, then the high ones: that is half the size.
  const half = n => tables.filter((_, i) => i % 2 === n);
  await Bun.write("assets/charsets.zst", Bun.zstdCompressSync(Buffer.concat([names, Buffer.from("\n"), half(0), half(1)]), { level: 22 }));
' "$out"
ls -l assets/charsets.zst
