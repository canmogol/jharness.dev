import assert from "node:assert/strict";
import { test } from "node:test";
import { ValidationError, validateDay, validateNewHabit, validatePatch } from "../src/validate.js";

const good = { name: "Read", color: "#3366cc", goal: 5 };

function rejects(run, field, message) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof ValidationError, String(error));
    assert.equal(error.field, field);
    if (message) assert.match(error.message, message);
    return true;
  });
}

test("a new habit is trimmed and its color lower-cased", () => {
  assert.deepEqual(validateNewHabit({ name: "  Read \n", color: "#33AAcc", goal: 1 }),
    { name: "Read", color: "#33aacc", goal: 1 });
  assert.equal(validateNewHabit({ ...good, name: "x".repeat(60), goal: 7 }).name.length, 60);
});

test("the body must be a plain object", () => {
  for (const body of [undefined, null, 3, "x", true, [], new Date(), new Map()]) {
    rejects(() => validateNewHabit(body), undefined, /object/);
    rejects(() => validatePatch(body), undefined, /object/);
  }
});

test("unknown fields are rejected", () => {
  rejects(() => validateNewHabit({ ...good, archived: false }), "archived", /unknown/);
  rejects(() => validateNewHabit({ ...good, id: "1" }), "id");
  rejects(() => validatePatch({ done: [] }), "done");
  rejects(() => validatePatch(JSON.parse('{"__proto__": 1}')), "__proto__");
  rejects(() => validatePatch({ constructor: 1 }), "constructor");
});

test("every field of a new habit is required", () => {
  for (const field of Object.keys(good)) {
    const body = { ...good };
    delete body[field];
    rejects(() => validateNewHabit(body), field);
  }
});

test("bad values are rejected without coercion", () => {
  const bad = {
    name: ["", "   ", "x".repeat(61), "a\nb", "a\u0000b", "a\u007fb", "a\u0085b", 5, null, ["a"]],
    color: ["red", "#fff", "#12345g", "3366cc", " #3366cc", "#3366cc0", 1, null],
    goal: [0, 8, 1.5, "3", null, true, NaN],
  };
  for (const [field, values] of Object.entries(bad)) {
    for (const value of values) {
      rejects(() => validateNewHabit({ ...good, [field]: value }), field);
      rejects(() => validatePatch({ [field]: value }), field);
    }
  }
  rejects(() => validateNewHabit({ ...good, goal: "3" }), "goal", /^goal must be a whole number from 1 to 7$/);
});

test("a patch holds only what was sent", () => {
  assert.deepEqual(validatePatch({ archived: true }), { archived: true });
  assert.deepEqual(validatePatch({ name: " A ", color: "#ABCDEF" }), { name: "A", color: "#abcdef" });
  assert.deepEqual(validatePatch({ goal: 2, archived: false }), { goal: 2, archived: false });
  rejects(() => validatePatch({}), undefined, /at least one/);
  for (const value of ["true", 0, null]) rejects(() => validatePatch({ archived: value }), "archived");
});

test("a day must be real and not after today", () => {
  assert.equal(validateDay("2027-01-01", "2027-01-01"), "2027-01-01");
  assert.equal(validateDay("2026-12-31", "2027-01-01"), "2026-12-31");
  assert.equal(validateDay("2028-02-29", "2028-03-01"), "2028-02-29");
  for (const date of ["2027-01-02", "2027-02-29", "2027-1-1", "yesterday", "", undefined, 20270101]) {
    rejects(() => validateDay(date, "2027-01-01"), "date");
  }
});
