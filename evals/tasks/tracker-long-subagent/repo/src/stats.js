import { addDays, weekStart } from './dates.js';

// The distinct done days up to today (YYYY-MM-DD strings compare in date order).
function daysUntil(done, today) {
  return new Set(done.filter((date) => date <= today));
}

export function currentStreak(done, today) {
  const days = daysUntil(done, today);
  // Today isn't over yet, so a streak that ends yesterday still counts.
  let date = days.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (days.has(date)) {
    streak++;
    date = addDays(date, -1);
  }
  return streak;
}

export function longestStreak(done, today) {
  let longest = 0;
  let run = 0;
  let previous;
  for (const date of [...daysUntil(done, today)].sort()) {
    run = previous !== undefined && addDays(previous, 1) === date ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = date;
  }
  return longest;
}

const percent = (done, expected) => Math.min(100, Math.round((done / expected) * 100));

export function habitStats({ done, goal }, today) {
  const days = [...daysUntil(done, today)];
  const since = (start) => days.filter((date) => date >= start).length;
  const week = since(weekStart(today));
  const last30 = since(addDays(today, -29));
  const expected = (goal * 30) / 7;
  return {
    currentStreak: currentStreak(done, today),
    longestStreak: longestStreak(done, today),
    week: { done: week, goal, percent: percent(week, goal) },
    last30: { done: last30, expected: Math.round(expected), percent: percent(last30, expected) },
  };
}
