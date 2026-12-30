// Lays an archive out as a release that a key of its own signed: bun releasefolder.ts FOLDER VERSION ARCHIVE. FOLDER gets what follows /releases/ in GitHub's
// addresses, and keys.txt (spec 218).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sha256, signed, signer } from "./signedrelease.ts";

const [folder = "", version = "", archive = ""] = process.argv.slice(2), by = signer(), packed = readFileSync(archive), name = basename(archive);
const text = JSON.stringify({ name: "jharness", version, channel: "stable", published: new Date().toISOString(), files: { [name]: { sha256: sha256(packed), bytes: packed.length } } }, null, 1) + "\n";
for (const at of ["latest/download", `download/v${version}`].map(p => join(folder, p))) {
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "release.json"), text);
  writeFileSync(join(at, "release.json.sig"), signed(text, by));
}
copyFileSync(archive, join(folder, `download/v${version}`, name));
writeFileSync(join(folder, "keys.txt"), by.line);
