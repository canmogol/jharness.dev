// Serves the files of a folder on 127.0.0.1 and prints the port once it listens: bun folderserver.ts FOLDER (spec 218). Python's http.server asks for the name of
// its address before it listens, which can take minutes on a machine whose name service doesn't answer.
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";

const root = realpathSync(process.argv[2]!);
/** The file that an address names, or null: also when a `..` or a link leads out of the folder. */
function named(url: string): string | null {
  try {
    const at = realpathSync(join(root, decodeURIComponent(new URL(url).pathname)));
    return at.startsWith(root + "/") && statSync(at).isFile() ? at : null;
  } catch { return null; }
}
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: r => {
  const at = named(r.url);
  return at === null ? new Response(null, { status: 404 }) : new Response(Bun.file(at));
} });
console.log(server.port);
