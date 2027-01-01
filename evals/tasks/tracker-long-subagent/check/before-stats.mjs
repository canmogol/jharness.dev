import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, isDate, todayLocal, weekStart } from '../src/dates.js';
import { currentStreak, habitStats, longestStreak } from '../src/stats.js';

const range = (start, count) => Array.from({ length: count }, (_, i) => addDays(start, i));

test('isDate accepts only real days of the exact form', () => {
  for (const good of ['2028-02-29', '2000-02-29', '1900-01-01', '9999-12-31', '2027-04-30']) {
    assert.equal(isDate(good), true, good);
  }
  for (const bad of ['2027-02-29', '1900-02-29', '2100-02-29', '2027-04-31', '2027-13-01', '2027-00-10',
    '2027-01-00', '1899-12-31', '2027-1-01', ' 2027-01-01', '2027-01-01\n', '10000-01-01', '', null, 20270101]) {
    assert.equal(isDate(bad), false, String(bad));
  }
});

test('addDays crosses months, leap days and years', () => {
  assert.equal(addDays('2027-01-31', 1), '2027-02-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-01-01', -1), '2026-12-31');
  assert.equal(addDays('2027-01-01', 365), '2028-01-01');
  assert.equal(addDays('2027-03-28', 0), '2027-03-28');
});

test('weekStart is the Monday, also for a Sunday', () => {
  assert.equal(weekStart('2027-01-04'), '2027-01-04');
  assert.equal(weekStart('2027-01-10'), '2027-01-04');
  assert.equal(weekStart('2027-01-11'), '2027-01-11');
  assert.equal(weekStart('2027-01-01'), '2026-12-28');
});

test('todayLocal uses the local calendar date', () => {
  assert.equal(todayLocal(new Date(2027, 0, 1, 0, 0)), '2027-01-01');
  assert.equal(todayLocal(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  assert.equal(isDate(todayLocal()), true);
});

test('currentStreak ends today or yesterday', () => {
  const today = '2027-01-01';
  assert.equal(currentStreak([], today), 0);
  assert.equal(currentStreak(['2027-01-01', '2026-12-31', '2026-12-30'], today), 3);
  assert.equal(currentStreak(['2026-12-30', '2026-12-31'], today), 2);
  assert.equal(currentStreak(['2026-12-30'], today), 0);
  assert.equal(currentStreak(['2027-01-01', '2027-01-01', '2027-01-02'], today), 1);
  assert.equal(currentStreak(['2027-01-02'], today), 0);
});

test('longestStreak finds the longest run up to today', () => {
  assert.equal(longestStreak([], '2027-01-01'), 0);
  const done = ['2028-03-01', '2028-02-28', '2028-02-29', '2028-02-29', '2028-01-01', '2028-01-02'];
  assert.equal(longestStreak(done, '2028-12-31'), 3);
  assert.equal(longestStreak(done, '2028-02-28'), 2);
});

test('habitStats matches the contract example for a new habit', () => {
  assert.deepEqual(habitStats({ done: [], goal: 5 }, '2027-01-01'), {
    currentStreak: 0,
    longestStreak: 0,
    week: { done: 0, goal: 5, percent: 0 },
    last30: { done: 0, expected: 21, percent: 0 },
  });
});

test('the week runs from Monday to today', () => {
  const done = ['2027-01-03', '2027-01-04', '2027-01-10', '2027-01-11'];
  assert.deepEqual(habitStats({ done, goal: 3 }, '2027-01-10').week, { done: 2, goal: 3, percent: 67 });
  assert.deepEqual(habitStats({ done, goal: 3 }, '2027-01-11').week, { done: 1, goal: 3, percent: 33 });
});

test('last30 covers 30 days and uses the unrounded expectation', () => {
  const today = '2027-01-15';
  const done = [addDays(today, -30), ...range(addDays(today, -29), 12), addDays(today, 1)];
  // 12 / (5 * 30 / 7) = 56 %
  assert.deepEqual(habitStats({ done, goal: 5 }, today).last30, { done: 12, expected: 21, percent: 56 });
  // 2 / (1 * 30 / 7) = 46.7 %, while the rounded expectation of 4 would give 50 %
  assert.deepEqual(habitStats({ done: [today, '2027-01-01'], goal: 1 }, today).last30,
    { done: 2, expected: 4, percent: 47 });
});

test('percentages are capped at 100', () => {
  const stats = habitStats({ done: range('2027-01-01', 31), goal: 1 }, '2027-01-31');
  assert.equal(stats.week.percent, 100);
  assert.equal(stats.last30.percent, 100);
  assert.equal(stats.last30.done, 30);
  assert.equal(stats.longestStreak, 31);
});
