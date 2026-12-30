// Signs the release.json of a version with a key made for it, and makes that version the newest: bun releasefolder.ts FOLDER VERSION. FOLDER has what follows
// /releases/ in GitHub's addresses, and gets keys.txt (spec 218).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { signed, signer } from "./signedrelease.ts";

const [folder = "", version = ""] = process.argv.slice(2), by = signer(), files = join(folder, `download/v${version}`), latest = join(folder, "latest/download");
writeFileSync(join(files, "release.json.sig"), signed(readFileSync(join(files, "release.json")), by));
mkdirSync(latest, { recursive: true });
for (const f of ["release.json", "release.json.sig"]) copyFileSync(join(files, f), join(latest, f));
writeFileSync(join(folder, "keys.txt"), by.line);
