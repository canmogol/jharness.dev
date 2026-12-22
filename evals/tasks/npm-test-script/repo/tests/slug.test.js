"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { slug } = require("../src/slug");

test("words", () => {
  assert.strictEqual(slug("Hello World"), "hello-world");
});

test("spaces and punctuation", () => {
  assert.strictEqual(slug("  Ready,  set:   go! "), "ready-set-go");
});
