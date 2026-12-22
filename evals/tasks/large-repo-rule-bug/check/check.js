"use strict";
const assert = require("assert");
const path = require("path");
const { price } = require(path.resolve("src/engine.js"));

const lines = [{ cents: 1000, qty: 2 }];
assert.deepStrictEqual(price({ customer: "gold", shipping: "express", lines }), { items: 2000, shipping: 0 });
assert.deepStrictEqual(price({ customer: "silver", shipping: "express", lines }), { items: 2000, shipping: 1290 });
assert.deepStrictEqual(price({ customer: "gold", shipping: "standard", lines }), { items: 2000, shipping: 490 });
console.log("ok");
