// Static checks of the page; there is no browser here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (name) => fileURLToPath(new URL(`../public/${name}`, import.meta.url));
const html = readFileSync(path("index.html"), "utf8");
const css = readFileSync(path("style.css"), "utf8");
const js = readFileSync(path("app.js"), "utf8");

const tags = (name) => html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];

test("the only script is the module /app.js, and it is empty inline", () => {
  assert.equal(tags("script").length, 1);
  assert.match(html, /<script type="module" src="\/app\.js"><\/script>/);
});

test("the stylesheet /style.css is linked", () => {
  assert.deepEqual(tags("link"), ['<link rel="stylesheet" href="/style.css">']);
});

test("no inline styles or event handlers", () => {
  assert.equal(tags("style").length, 0);
  for (const tag of html.match(/<[a-z][^>]*>/gi)) {
    assert.doesNotMatch(tag, /\sstyle\s*=/i, tag);
    assert.doesNotMatch(tag, /\son[a-z]+\s*=/i, tag);
  }
});

test("nothing is loaded from other sites", () => {
  for (const source of [html, css, js]) {
    assert.doesNotMatch(source, /(https?|wss?|data):/i);
    assert.doesNotMatch(source, /["'(]\/\/[a-z]/i);
  }
  assert.doesNotMatch(css, /@import|url\(/i);
});

test("app.js puts no markup or style attributes into the page", () => {
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  assert.doesNotMatch(js, /setAttribute\(\s*["'](style|on)|cssText/);
  assert.match(js, /style\.setProperty\(/);
});

test("every id that app.js looks up is in index.html", () => {
  const ids = [...js.matchAll(/\$\("#([\w-]+)"\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), id);
});

test("app.js parses", () => {
  const result = spawnSync(process.execPath, ["--check", path("app.js")], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
