"use strict";
const assert = require("assert");
const path = require("path");
const { toUsd, EUR_TO_USD } = require(path.resolve("src/convert.js"));

assert.strictEqual(EUR_TO_USD, 1.0873);
assert.strictEqual(toUsd(100), 108.73);
assert.strictEqual(toUsd(1.15), 1.25);
assert.strictEqual(toUsd(0), 0);
console.log("ok");
