"use strict";
const assert = require("assert");
const path = require("path");
const { discounted } = require(path.resolve("src/discount.js"));
const { total } = require(path.resolve("src/cart.js"));

assert.strictEqual(discounted(1000, "VIP25"), 750);
assert.strictEqual(discounted(999, "SPRING10"), 899);
assert.strictEqual(discounted(1000, "NOPE"), 1000);
assert.strictEqual(total([{ cents: 250, qty: 4 }, { cents: 100, qty: 1 }], "VIP25"), 825);
console.log("ok");
