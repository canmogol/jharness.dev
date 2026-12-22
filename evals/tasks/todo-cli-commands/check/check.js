"use strict";
const assert = require("assert");
const path = require("path");
const { Store } = require(path.resolve("lib/store.js"));
const { run } = require(path.resolve("lib/cli.js"));

const s = new Store();
run(["add", "buy", "milk"], s);
run(["add", "call", "Bo"], s);
run(["add", "pay", "rent"], s);
assert.deepStrictEqual(run(["list"], s), ["1 [ ] buy milk", "2 [ ] call Bo", "3 [ ] pay rent"]);
run(["done", "2"], s);
assert.deepStrictEqual(run(["list"], s), ["1 [ ] buy milk", "2 [x] call Bo", "3 [ ] pay rent"]);
assert.deepStrictEqual(run(["list", "--done"], s), ["2 [x] call Bo"]);
assert.deepStrictEqual(run(["list", "--open"], s), ["1 [ ] buy milk", "3 [ ] pay rent"]);
assert.throws(() => run(["done", "9"], s), Error);
assert.throws(() => run(["done", "0"], s), Error);
console.log("ok");
