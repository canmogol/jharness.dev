"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { parseLog } = require(path.resolve("src/parse.js"));

const entries = parseLog(fs.readFileSync("logs/app.log", "utf8"));
assert.strictEqual(entries.length, 2400);
assert.deepStrictEqual(parseLog("t1\tWARN\tdisk  low\n"), [{ time: "t1", level: "WARN", message: "disk  low" }]);
assert.deepStrictEqual(parseLog("t2 INFO a b\n\n"), [{ time: "t2", level: "INFO", message: "a b" }]);
console.log("ok");
