"use strict";
const assert = require("assert");
const path = require("path");
const fs = require("fs");
const { loadConfig } = require(path.resolve("lib/config.js"));
const { parseArgs } = require(path.resolve("lib/cli.js"));
const { Client } = require(path.resolve("lib/client.js"));

assert.strictEqual(loadConfig({}).retries, 2);
assert.strictEqual(loadConfig({}).timeoutMs, 5000);
assert.deepStrictEqual(parseArgs(["--retries", "4"]), { retries: 4 });
assert.deepStrictEqual(parseArgs(["--timeout", "10", "--retries", "0"]), { timeoutMs: 10, retries: 0 });
function failing(times) {
  let calls = 0;
  const fn = () => { calls++; if (calls <= times) throw new Error("fail " + calls); return "ok " + calls; };
  return { fn, calls: () => calls };
}
let f = failing(2);
assert.strictEqual(new Client({}).call(f.fn), "ok 3");
f = failing(3);
assert.throws(() => new Client({}).call(f.fn), /fail 3/);
assert.strictEqual(f.calls(), 3);
f = failing(1);
assert.throws(() => new Client({ retries: 0 }).call(f.fn), /fail 1/);
assert.strictEqual(f.calls(), 1);
assert.ok(/retries/.test(fs.readFileSync("README.md", "utf8")), "README.md doesn't mention retries");
console.log("ok");
