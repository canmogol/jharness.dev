"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { total } = require("../src/cart");

test("no code", () => {
  assert.strictEqual(total([{ cents: 500, qty: 2 }]), 1000);
});

test("SPRING10 takes 10%", () => {
  assert.strictEqual(total([{ cents: 500, qty: 2 }], "SPRING10"), 900);
});
