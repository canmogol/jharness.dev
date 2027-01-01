# Habit tracker: contract

Plain JavaScript, ES modules, Node 22 or later, no packages.

## Data
A date is a string `YYYY-MM-DD` naming a calendar day, years 1900-9999. Date arithmetic is done in UTC so that
daylight saving never matters. "Today" is the server's **local** calendar date.

Stored habit:
```json
{"id": "uuid", "name": "Read", "color": "#3366cc", "goal": 5, "archived": false, "done": ["2026-12-31", "2027-01-01"]}
```
- name: string, trimmed, 1-60 characters, no control characters. Duplicates are allowed.
- color: `#rrggbb`, stored lower case. goal: integer 1-7 (days per week). done: unique, sorted ascending.

File `data/habits.json`: `{"version": 1, "habits": [Habit, ...]}`.

## src/dates.js
- `isDate(value) -> boolean`: a string of exactly that form which is a real day (2028-02-29 yes, 2027-02-29 no).
- `addDays(date, n) -> date`: n may be negative.
- `weekStart(date) -> date`: the Monday of its week (a Sunday belongs to the Monday six days before).
- `todayLocal(now = new Date()) -> date`: from the local getFullYear/getMonth/getDate.

## src/stats.js
All take `done` as an array of dates (any order, duplicates count once). Dates after `today` are ignored.
- `currentStreak(done, today) -> number`: consecutive done days ending today; if today is not done, ending
  yesterday (today isn't over yet); else 0.
- `longestStreak(done, today) -> number`: longest run of consecutive done days.
- `habitStats(habit, today) -> Stats` (habit needs `done` and `goal`):
```json
{"currentStreak": 2, "longestStreak": 9,
 "week": {"done": 3, "goal": 5, "percent": 60},
 "last30": {"done": 12, "expected": 21, "percent": 56}}
```
  - week: done days from Monday of today's week to today; percent = min(100, round(done / goal * 100)).
  - last30: done days from addDays(today, -29) to today; expected = round(goal * 30 / 7);
    percent = min(100, round(done / (goal * 30 / 7) * 100)) (unrounded expectation).

## src/storage.js
- `class StorageError extends Error` (name "StorageError").
- `createStorage(filePath) -> {load, update}`
  - `load() -> Promise<{version: 1, habits: Habit[]}>`. A missing file gives `{version: 1, habits: []}`.
    A damaged file (bad JSON, wrong version, wrong shape, any invalid habit field, duplicate ids) rejects with a
    StorageError whose message names the file and what is wrong, and says to fix or move it. Never overwrite it.
  - `update(mutator) -> Promise<result>`: loads, calls `mutator(data)` (may change data in place, sync), writes,
    resolves with the mutator's return value. Calls on one storage object run one after another (no lost updates).
    If the mutator throws, nothing is written, the promise rejects with that error, and later updates still work.
- Writing: create the folder if needed, write a uniquely named temporary file in the same folder, then rename over
  the target; remove the temporary file if that fails.

## src/validate.js
- `class ValidationError extends Error` with a `field` property (string or undefined).
- `validateNewHabit(body) -> {name, color, goal}`: all three required.
- `validatePatch(body) -> {name?, color?, goal?, archived?}`: at least one; archived is a boolean.
- `validateDay(date, today) -> date`: a real date (isDate), not after today.
- Both body checks: body must be a plain object; unknown fields are rejected; no type coercion ("3" is not a goal);
  name is trimmed and color lower-cased in the result. Messages say what was expected, e.g.
  `"goal must be a whole number from 1 to 7"`.

## src/server.js and src/main.js
- `createServer({storage, publicDir, today = () => todayLocal()}) -> http.Server` (not yet listening).
- main.js: port from env PORT (default 3000), host 127.0.0.1, file from env HABITS_FILE (default data/habits.json
  in the project folder). It calls `storage.load()` first; on a StorageError it prints the message and exits 1.

## API
A habit in a response is the stored habit plus `"stats": Stats`. All API answers are JSON
(`application/json; charset=utf-8`, `Cache-Control: no-store`), except 204 with no body.

| Request | Body | Success |
|---|---|---|
| GET /api/habits | | 200 `{"today": "2027-01-01", "habits": [...]}` (archived included, in creation order) |
| POST /api/habits | `{"name","color","goal"}` | 201 `{"habit": {...}}`, header `Location: /api/habits/ID` |
| PATCH /api/habits/ID | any of `name, color, goal, archived` | 200 `{"habit": {...}}` |
| DELETE /api/habits/ID | | 204 |
| PUT /api/habits/ID/days/DATE | none | 200 `{"habit": {...}}` (idempotent) |
| DELETE /api/habits/ID/days/DATE | none | 200 `{"habit": {...}}` (idempotent) |

Errors: `{"error": {"message": "goal must be a whole number from 1 to 7", "field": "goal"}}` (field only when known).
- 400 invalid JSON, invalid input, bad or future date
- 403 Host header other than localhost, 127.0.0.1 or [::1] (any port) — against DNS rebinding
- 404 unknown habit id or path
- 405 known path, wrong method (with an `Allow` header)
- 409 ticking or unticking a day of an archived habit
- 413 body over 10 KB
- 415 POST or PATCH whose Content-Type is not application/json
- 500 StorageError (its message) or anything unexpected (generic message, details to stderr)

Example:
```
POST /api/habits  {"name": "Read", "color": "#3366CC", "goal": 5}
201 {"habit": {"id": "…", "name": "Read", "color": "#3366cc", "goal": 5, "archived": false, "done": [],
     "stats": {"currentStreak": 0, "longestStreak": 0, "week": {"done": 0, "goal": 5, "percent": 0},
               "last30": {"done": 0, "expected": 21, "percent": 0}}}}
```

## Static files
GET and HEAD only: `/` and `/index.html`, `/style.css`, `/app.js`, from publicDir, with the right Content-Type.
Nothing else is served. Every response has `X-Content-Type-Options: nosniff`; pages have
`Content-Security-Policy: default-src 'self'`.

## Page
- index.html links `/style.css` and `<script type="module" src="/app.js">`. No inline scripts, no inline event
  handlers, no `style=` attributes, nothing from other sites (CSP `default-src 'self'`). Set a habit's color with
  `element.style.setProperty`, not setAttribute("style"). No innerHTML with data; use textContent.
- List of active habits; each with the last 14 days (ending at the response's `today`, computed in UTC) as toggle
  buttons (aria-pressed, a label with habit name and date), the statistics, edit (name, color, goal), archive, delete
  (with confirm).
- A form to add a habit; an archive section (restore, delete); errors from the API shown to the user.
- Light and dark: follows prefers-color-scheme, with a button to override (kept in localStorage).
- Usable on a narrow screen and by keyboard (keep focus after re-rendering).
