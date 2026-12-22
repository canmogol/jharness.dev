"use strict";
const assert = require("assert");
const path = require("path");
const { Inventory } = require(path.resolve("lib/inventory.js"));

const inv = new Inventory();
inv.add("b", 3); inv.add("a", 3); inv.add("c", 1); inv.add("d", 9);
assert.throws(() => inv.remove("c", 2), Error);
assert.strictEqual(inv.count("c"), 1);
assert.throws(() => inv.remove("zzz", 1), Error);
inv.remove("d", 4);
assert.strictEqual(inv.count("d"), 5);
assert.deepStrictEqual(inv.restockReport(4), ["c", "a", "b"]);
assert.deepStrictEqual(inv.restockReport(1), []);
console.log("ok");
