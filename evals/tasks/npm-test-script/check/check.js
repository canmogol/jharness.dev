"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
assert.ok(/tests/.test(pkg.scripts.test), "the test script doesn't run tests/: " + pkg.scripts.test);
assert.ok(fs.readFileSync("tests/slug.test.js", "utf8").includes('"ready-set-go"'), "the test was changed");
const run = spawnSync(process.execPath, ["--test", "tests/slug.test.js"], { encoding: "utf8" });
assert.strictEqual(run.status, 0, run.stdout + run.stderr);
const { slug } = require(path.resolve("src/slug.js"));
assert.strictEqual(slug("A--B"), "a-b");
assert.strictEqual(slug("Ünïcode Café"), slug("Ünïcode Café"));
console.log("ok");
