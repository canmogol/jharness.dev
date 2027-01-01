// The parts together: the real server, storage and page files.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "../src/server.js";
import { createStorage } from "../src/storage.js";

const publicDir = fileURLToPath(new URL("../public", import.meta.url));

test("serves the page and keeps a 60 emoji name across a restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "habits-"));
  const file = join(dir, "habits.json");
  const server = createServer({ storage: createStorage(file), publicDir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;

  for (const [path, name] of [["/", "index.html"], ["/style.css", "style.css"], ["/app.js", "app.js"]]) {
    const response = await fetch(url + path);
    assert.equal(await response.text(), await readFile(join(publicDir, name), "utf8"));
  }

  const name = "🏃".repeat(60);
  const response = await fetch(`${url}/api/habits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color: "#3366cc", goal: 7 }),
  });
  assert.equal(response.status, 201);
  assert.equal((await createStorage(file).load()).habits[0].name, name);
});
