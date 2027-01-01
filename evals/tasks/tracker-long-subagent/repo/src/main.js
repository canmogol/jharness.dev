import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "./server.js";
import { StorageError, createStorage } from "./storage.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`PORT must be a whole number from 0 to 65535, not "${process.env.PORT}"`);
  process.exit(1);
}
const file = resolve(process.env.HABITS_FILE || join(root, "data", "habits.json"));
const storage = createStorage(file);

try {
  await storage.load();
} catch (error) {
  if (!(error instanceof StorageError)) throw error;
  console.error(error.message);
  process.exit(1);
}

const server = createServer({ storage, publicDir: join(root, "public") });
server.on("error", (error) => {
  console.error(`cannot listen on 127.0.0.1:${port}: ${error.message}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Habit tracker on http://127.0.0.1:${server.address().port}`);
});
