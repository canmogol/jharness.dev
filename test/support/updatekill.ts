// Changes an install folder and is killed right before one of its steps (spec 218): bun updatekill.ts FOLDER place|back STEP [no-links]
import { InstallFolder } from "../../src/cli/updatefolder.ts";
import { change } from "./installfolder.ts";

const [path = "", what = "", at = "", noLinks] = process.argv.slice(2);
let n = 0;
using f = InstallFolder.open(path, step => {
  if (n++ === Number(at)) process.kill(process.pid, "SIGKILL");
  if (noLinks !== undefined && step.startsWith("link ")) throw new Error("no links here");
});
f.mend();
change(f, what);
