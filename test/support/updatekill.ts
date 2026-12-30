// Changes an install folder and is killed right before one of its steps (spec 218): bun updatekill.ts FOLDER place|back STEP [no-links|of-another]
import { InstallFolder } from "../../src/cli/updatefolder.ts";
import { change, ofAnother } from "./installfolder.ts";

const [path = "", what = "", at = "", how] = process.argv.slice(2);
let n = 0;
if (how === "of-another") ofAnother(path);
using f = InstallFolder.open(path, step => {
  if (n++ === Number(at)) process.kill(process.pid, "SIGKILL");
  if (how === "no-links" && step.startsWith("link ")) throw new Error("no links here");
});
f.mend();
change(f, what);
