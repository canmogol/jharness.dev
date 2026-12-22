"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const r = (p) => require(path.resolve(p));

assert.ok(!fs.existsSync("lib/util.js"), "lib/util.js still exists");
const text = r("lib/text.js");
const price = r("lib/price.js");
assert.deepStrictEqual(Object.keys(text).sort(), ["slugify", "titleCase"]);
assert.deepStrictEqual(Object.keys(price).sort(), ["formatPrice", "parsePrice"]);
assert.strictEqual(text.slugify("  Hello, World! "), "hello-world");
assert.strictEqual(text.titleCase("the BIG day"), "The Big Day");
assert.strictEqual(price.parsePrice("12.30 EUR"), 1230);
for (const f of ["app.js", "report.js", "cli.js"]) {
  assert.ok(!/util/.test(fs.readFileSync(f, "utf8")), f + " still uses util");
}
assert.strictEqual(r("app.js").productLine("Red Mug", 850), "red-mug: 8.50 EUR");
assert.strictEqual(r("report.js").heading("monthly report"), "Monthly Report");
assert.strictEqual(r("report.js").total(["1.50 EUR", "2 EUR"]), "3.50 EUR");
assert.strictEqual(r("cli.js").main(["Blue Cup", "4.20 EUR"]), "blue-cup: 4.20 EUR");
console.log("ok");
