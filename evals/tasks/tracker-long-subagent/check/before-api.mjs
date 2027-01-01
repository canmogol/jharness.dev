import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "../src/server.js";
import { createStorage } from "../src/storage.js";

const TODAY = "2027-01-01";
const MAIN = fileURLToPath(new URL("../src/main.js", import.meta.url));
const habit = { name: "Read", color: "#3366CC", goal: 5 };

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "habits-api-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function listen(t, options) {
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

// node:http, so that any header (Host too) and any path can be sent as it is.
function request(port, method, path, { body, headers = {}, setHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers, setHost, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        const json = res.headers["content-type"]?.startsWith("application/json") && text
          ? JSON.parse(text) : undefined;
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) {
      req.setHeader("Content-Length", Buffer.byteLength(body));
    }
    req.end(body);
  });
}

async function setup(t) {
  const dir = await tempDir(t);
  const file = join(dir, "data", "habits.json");
  const publicDir = join(dir, "public");
  await mkdir(publicDir);
  await writeFile(join(publicDir, "index.html"), "<!doctype html><title>h</title>");
  await writeFile(join(publicDir, "style.css"), "body {}");
  await writeFile(join(publicDir, "app.js"), "export {};");
  await writeFile(join(publicDir, "secret.txt"), "no");
  const port = await listen(t, { storage: createStorage(file), publicDir, today: () => TODAY });
  const call = (method, path, options) => request(port, method, path, options);
  const send = (method, path, value, type = "application/json") =>
    call(method, path, { body: typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value),
      headers: { "Content-Type": type } });
  const create = async (fields = habit) => (await send("POST", "/api/habits", fields)).json.habit;
  return { port, file, publicDir, call, send, create };
}

function assertError(response, status, field) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(typeof response.json.error.message, "string");
  assert.equal(response.json.error.field, field);
}

test("create and list habits", async (t) => {
  const { call, send } = await setup(t);
  const empty = await call("GET", "/api/habits");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { today: TODAY, habits: [] });
  assert.equal(empty.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(empty.headers["cache-control"], "no-store");
  assert.equal(empty.headers["x-content-type-options"], "nosniff");

  const created = await send("POST", "/api/habits", habit, "Application/JSON; charset=utf-8");
  assert.equal(created.status, 201);
  const { id } = created.json.habit;
  assert.equal(created.headers.location, `/api/habits/${id}`);
  assert.deepEqual(created.json.habit, {
    id, name: "Read", color: "#3366cc", goal: 5, archived: false, done: [],
    stats: { currentStreak: 0, longestStreak: 0, week: { done: 0, goal: 5, percent: 0 },
      last30: { done: 0, expected: 21, percent: 0 } },
  });
  const second = await send("POST", "/api/habits", habit); // duplicate names are allowed
  await send("PATCH", `/api/habits/${id}`, { archived: true });
  const list = await call("GET", "/api/habits?x=1");
  assert.deepEqual(list.json.habits.map((h) => [h.id, h.archived]),
    [[id, true], [second.json.habit.id, false]]);
});

test("patch and delete a habit", async (t) => {
  const { call, send, create, file } = await setup(t);
  const { id } = await create();
  const patched = await send("PATCH", `/api/habits/${id}`, { name: " Run ", goal: 2 });
  assert.equal(patched.status, 200);
  assert.deepEqual([patched.json.habit.name, patched.json.habit.goal, patched.json.habit.color],
    ["Run", 2, "#3366cc"]);
  assert.equal(patched.json.habit.stats.week.goal, 2);
  const stored = JSON.parse(await readFile(file, "utf8")).habits[0];
  assert.equal(stored.name, "Run");
  assert.equal("stats" in stored, false);

  const deleted = await call("DELETE", `/api/habits/${id}`);
  assert.equal(deleted.status, 204);
  assert.equal(deleted.text, "");
  assert.equal(deleted.headers["x-content-type-options"], "nosniff");
  assert.deepEqual((await call("GET", "/api/habits")).json.habits, []);
  assertError(await call("DELETE", `/api/habits/${id}`), 404);
});

test("tick and untick days", async (t) => {
  const { call, send, create } = await setup(t);
  const { id } = await create();
  const day = (date) => `/api/habits/${id}/days/${date}`;

  await call("PUT", day(TODAY));
  await call("PUT", day("2026-12-31"));
  const again = await call("PUT", day(TODAY));
  assert.equal(again.status, 200);
  assert.deepEqual(again.json.habit.done, ["2026-12-31", TODAY]);
  assert.equal(again.json.habit.stats.currentStreak, 2);

  await call("DELETE", day(TODAY));
  const unticked = await call("DELETE", day(TODAY));
  assert.equal(unticked.status, 200);
  assert.deepEqual(unticked.json.habit.done, ["2026-12-31"]);

  for (const method of ["PUT", "DELETE"]) {
    assertError(await call(method, day("2027-01-02")), 400, "date");
    assertError(await call(method, day("2026-02-29")), 400, "date");
    assertError(await call(method, day("today")), 400, "date");
    assertError(await call(method, `/api/habits/nope/days/${TODAY}`), 404);
  }

  await send("PATCH", `/api/habits/${id}`, { archived: true });
  assertError(await call("PUT", day(TODAY)), 409);
  assertError(await call("DELETE", day("2026-12-31")), 409);
  await send("PATCH", `/api/habits/${id}`, { archived: false });
  assert.equal((await call("PUT", day(TODAY))).status, 200);
});

test("concurrent creations are all kept", async (t) => {
  const { call, create } = await setup(t);
  await Promise.all(Array.from({ length: 10 }, () => create()));
  assert.equal((await call("GET", "/api/habits")).json.habits.length, 10);
});

test("invalid input is a 400", async (t) => {
  const { call, send, create } = await setup(t);
  const { id } = await create();
  for (const [method, path] of [["POST", "/api/habits"], ["PATCH", `/api/habits/${id}`]]) {
    assertError(await send(method, path, "{"), 400);
    assertError(await send(method, path, ""), 400);
    assertError(await send(method, path, Buffer.from([0x22, 0xff, 0x22])), 400);
  }
});

test("validation errors name the field", async (t) => {
  const { send, create } = await setup(t);
  const { id } = await create();
  assertError(await send("POST", "/api/habits", { ...habit, goal: "3" }), 400, "goal");
  assertError(await send("POST", "/api/habits", { ...habit, extra: 1 }), 400, "extra");
  assertError(await send("POST", "/api/habits", []), 400);
  assertError(await send("PATCH", `/api/habits/${id}`, {}), 400);
  assertError(await send("PATCH", `/api/habits/${id}`, { color: "red" }), 400, "color");
  assertError(await send("PATCH", "/api/habits/nope", { goal: 1 }), 404);
});

test("unknown paths are a 404", async (t) => {
  const { call } = await setup(t);
  for (const path of ["/nope", "/secret.txt", "/../package.json", "/public/app.js", "/api", "/api/habits/",
    "/api/habits/a/days", "/api/habits/a/days/2027-01-01/x"]) {
    assertError(await call("GET", path), 404);
  }
});

test("a known path with the wrong method is a 405 with Allow", async (t) => {
  const { call } = await setup(t);
  const cases = [
    ["PUT", "/api/habits", "GET, POST"],
    ["HEAD", "/api/habits", "GET, POST"],
    ["GET", "/api/habits/x", "PATCH, DELETE"],
    ["POST", "/api/habits/x/days/2027-01-01", "PUT, DELETE"],
    ["POST", "/", "GET, HEAD"],
    ["DELETE", "/app.js", "GET, HEAD"],
  ];
  for (const [method, path, allow] of cases) {
    const response = await call(method, path);
    assert.equal(response.status, 405, `${method} ${path}`);
    assert.equal(response.headers.allow, allow);
  }
});

test("POST and PATCH need application/json", async (t) => {
  const { call, send } = await setup(t);
  for (const [method, path] of [["POST", "/api/habits"], ["PATCH", "/api/habits/x"]]) {
    assertError(await send(method, path, habit, "text/plain"), 415);
    assertError(await send(method, path, habit, "application/jsonx"), 415);
    assertError(await call(method, path, { body: "{}" }), 415);
  }
});

test("a body over 10 KB is a 413", async (t) => {
  const { call, send } = await setup(t);
  const json = JSON.stringify(habit);
  assert.equal((await send("POST", "/api/habits", json.padEnd(10 * 1024))).status, 201);
  assertError(await send("POST", "/api/habits", json.padEnd(10 * 1024 + 1)), 413);
  assertError(await send("PATCH", "/api/habits/x", " ".repeat(2_000_000)), 413);
  assertError(await call("PUT", "/api/habits/x/days/2027-01-01", { body: " ".repeat(20_000) }), 413);
});

test("only local Host headers are accepted", async (t) => {
  const { port, call } = await setup(t);
  for (const host of ["localhost", "LOCALHOST:3000", "127.0.0.1", `127.0.0.1:${port}`, "[::1]", "[::1]:80"]) {
    assert.equal((await call("GET", "/api/habits", { headers: { Host: host } })).status, 200, host);
  }
  for (const host of ["evil.example", "localhost.evil.example", "127.0.0.1.evil.example", "::1",
    "evil.example:80", "user@localhost", ""]) {
    for (const path of ["/api/habits", "/", "/nope"]) {
      assertError(await call("GET", path, { headers: { Host: host }, setHost: false }), 403);
    }
  }
  assertError(await call("GET", "/api/habits", { setHost: false }), 403);
});

test("static files", async (t) => {
  const { call, publicDir } = await setup(t);
  const cases = [
    ["/", "text/html; charset=utf-8", "<!doctype html><title>h</title>"],
    ["/index.html", "text/html; charset=utf-8", "<!doctype html><title>h</title>"],
    ["/style.css", "text/css; charset=utf-8", "body {}"],
    ["/app.js", "text/javascript; charset=utf-8", "export {};"],
  ];
  for (const [path, type, content] of cases) {
    const got = await call("GET", path);
    assert.equal(got.status, 200);
    assert.equal(got.text, content);
    assert.equal(got.headers["content-type"], type);
    assert.equal(got.headers["x-content-type-options"], "nosniff");
    if (type.startsWith("text/html")) {
      assert.equal(got.headers["content-security-policy"], "default-src 'self'");
    }
    const head = await call("HEAD", path);
    assert.equal(head.status, 200);
    assert.equal(head.text, "");
    assert.equal(head.headers["content-length"], String(content.length));
  }
  await rm(join(publicDir, "app.js"));
  assertError(await call("GET", "/app.js"), 404);
});

test("a damaged file is a 500 with the storage message and stays as it is", async (t) => {
  const { call, send, create, file } = await setup(t);
  await create();
  await writeFile(file, "not json");
  for (const response of [await call("GET", "/api/habits"), await send("POST", "/api/habits", habit)]) {
    assertError(response, 500);
    assert.ok(response.json.error.message.includes(file), response.json.error.message);
  }
  assert.equal(await readFile(file, "utf8"), "not json");
});

test("an unexpected error is a generic 500 logged to stderr", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const storage = { load: async () => { throw new Error("secret detail"); } };
  const port = await listen(t, { storage, publicDir: "." });
  const response = await request(port, "GET", "/api/habits");
  assertError(response, 500);
  assert.doesNotMatch(response.text, /secret/);
  assert.match(String(log.mock.calls[0].arguments[0]), /secret detail/);
});

// Starts main.js and resolves when it printed its address or ended.
function runMain(t, env) {
  const child = spawn(process.execPath, [MAIN], { env: { ...process.env, ...env } });
  t.after(() => child.kill());
  return new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const url = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (url) resolve({ port: Number(url[1]) });
    });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, err }));
  });
}

test("main serves the file from HABITS_FILE", async (t) => {
  const file = join(await tempDir(t), "habits.json");
  const { port } = await runMain(t, { PORT: "0", HABITS_FILE: file });
  const response = await request(port, "GET", "/api/habits");
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.habits, []);
});

test("main exits 1 on a damaged file", async (t) => {
  const file = join(await tempDir(t), "habits.json");
  await writeFile(file, "{");
  const result = await runMain(t, { PORT: "0", HABITS_FILE: file });
  assert.equal(result.code, 1);
  assert.ok(result.err.includes(file), result.err);
});
