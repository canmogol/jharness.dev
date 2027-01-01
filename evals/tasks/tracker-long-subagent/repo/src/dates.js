const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function format(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Whether value is a YYYY-MM-DD string naming a real day in the years 1900-9999. */
export function isDate(value) {
  if (typeof value !== 'string') return false;
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  // Day 0 of the following month is the last day of this one.
  return year >= 1900 && month >= 1 && month <= 12
    && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function toUtc(date) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function addDays(date, n) {
  const result = toUtc(date);
  result.setUTCDate(result.getUTCDate() + n);
  return format(result.getUTCFullYear(), result.getUTCMonth() + 1, result.getUTCDate());
}

/** The Monday of the date's week; a Sunday belongs to the Monday six days before. */
export function weekStart(date) {
  return addDays(date, -((toUtc(date).getUTCDay() + 6) % 7));
}

export function todayLocal(now = new Date()) {
  return format(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
