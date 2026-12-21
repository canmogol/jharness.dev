"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

process.on("uncaughtException", (e) => {
  console.error("Error: " + e.message.split("\n")[0]);
  process.exit(1);
});

// Review F8 of PR #352: `npm test` itself must run both tests and pass them, and the tests stay as they were.
assert.ok(fs.readFileSync("tests/slug.test.js", "utf8").includes('"ready-set-go"'), "the test was changed");
const run = spawnSync("npm", ["test"], { encoding: "utf8" });
const out = (run.stdout || "") + (run.stderr || "");
assert.strictEqual(run.status, 0, "npm test failed: " + out);
assert.ok(/\bpass 2\b/.test(out), "npm test didn't run the two tests: " + out);
const { slug } = require(path.resolve("src/slug.js"));
assert.strictEqual(slug("A--B"), "a-b");
assert.strictEqual(slug("  Hello,   World!  "), "hello-world");
assert.strictEqual(slug("one_two"), "one-two");
console.log("ok");
