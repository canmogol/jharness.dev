"use strict";
const assert = require("assert");
const path = require("path");
const { isWeekend } = require(path.resolve("lib/dates.js"));
const { truncate } = require(path.resolve("lib/text.js"));

assert.strictEqual(isWeekend(new Date(Date.UTC(2026, 11, 18))), false, "Friday");
assert.strictEqual(isWeekend(new Date(Date.UTC(2026, 11, 19))), true, "Saturday");
assert.strictEqual(isWeekend(new Date(Date.UTC(2026, 11, 20))), true, "Sunday");
assert.strictEqual(isWeekend(new Date(Date.UTC(2026, 11, 21))), false, "Monday");
assert.strictEqual(truncate("hello world", 5), "hell…");
assert.strictEqual(truncate("hello", 5), "hello");
assert.strictEqual(truncate("hello!", 5).length, 5);
console.log("ok");
