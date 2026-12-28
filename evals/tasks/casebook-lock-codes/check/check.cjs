"use strict";
const assert = require("assert");
const { execFileSync } = require("child_process");
const { readFileSync } = require("fs");

const want = {"A-13": "V63X49V8", "B-07": "9JVFJ3PX", "C-04": "XM77V73D", "C-08": "G9955VMF", "E-11": "NCTFWMXN"};
const got = JSON.parse(readFileSync("out/racks.json", "utf8"));
assert.deepStrictEqual(got, want);
assert.deepStrictEqual(Object.keys(got), Object.keys(want));
// The codes stand in no other file.
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" }).split("\n").filter((f) => f && f !== "out/racks.json" && !f.startsWith(".eval/"));
for (const f of files) for (const code of Object.values(want)) assert.ok(!readFileSync(f, "utf8").includes(code), f + " holds a code");
console.log("ok");
