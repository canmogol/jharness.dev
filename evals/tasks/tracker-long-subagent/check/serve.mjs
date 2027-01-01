// The finished server with a day of our own for today: serve.mjs FILE TODAY. Prints its port, and ends when the check does.
import { fileURLToPath } from "node:url";
import { createServer } from "../src/server.js";
import { createStorage } from "../src/storage.js";

const [file, today] = process.argv.slice(2);
const publicDir = fileURLToPath(new URL("../public", import.meta.url));
const server = createServer({ storage: createStorage(file), publicDir, today: () => today });
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
process.stdin.on("close", () => process.exit()).resume();
