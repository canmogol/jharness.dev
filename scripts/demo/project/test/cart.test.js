import { test } from "node:test";
import assert from "node:assert/strict";
import { total } from "../cart.js";

test("an empty cart costs nothing", () => {
  assert.equal(total([]), 0);
});

test("each item counts as many times as its quantity", () => {
  assert.equal(total([{ price: 250, qty: 2 }, { price: 100, qty: 3 }]), 800);
});
