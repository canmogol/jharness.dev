# Habits

A small habit tracker in plain JavaScript (ES modules). It needs Node 22 or later and no packages.

## Run

```sh
npm start
```

Then open http://127.0.0.1:3000. The server listens on this computer only and has no login.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HABITS_FILE` | `data/habits.json` in the project | Where the habits are stored |

## The page

Add a habit with a name, a color and a weekly goal of 1 to 7 days. Tick or untick any of the last 14 days, edit,
archive, restore or delete a habit. Deleting removes its history for good. The theme button cycles between the
system setting, light and dark. The page needs a browser that supports CSS `light-dark()` (2024 or later).

## Statistics

- **Current streak:** done days in a row up to today. If today isn't ticked yet, the streak up to yesterday counts.
- **Longest streak:** the longest such run so far.
- **This week:** done days from Monday to today, against the goal (at most 100%).
- **Last 30 days:** done days including today, against `goal × 30 / 7` (at most 100%; the count shown is rounded).

"Today" is the server's local date.

## Data

The file is written to a temporary file first and then renamed. If it is damaged, the server doesn't start (or the
API answers 500) with a message saying what is wrong; the file is never overwritten. Fix or move it.
Run only one server per file: two would overwrite each other's changes.

## API

JSON under `/api`; see [docs/contract.md](docs/contract.md) for all fields, status codes and examples.

| Request | Body |
|---|---|
| `GET /api/habits` | |
| `POST /api/habits` | `{"name", "color", "goal"}` |
| `PATCH /api/habits/ID` | any of `name`, `color`, `goal`, `archived` |
| `DELETE /api/habits/ID` | |
| `PUT /api/habits/ID/days/YYYY-MM-DD` | |
| `DELETE /api/habits/ID/days/YYYY-MM-DD` | |

```sh
curl -X POST http://127.0.0.1:3000/api/habits \
  -H 'Content-Type: application/json' -d '{"name":"Read","color":"#3366cc","goal":5}'
```

## Tests

```sh
npm test
```

The page is only checked statically (`test/page.test.js`); nothing runs it in a browser.

## Layout

| Path | Content |
|---|---|
| `src/dates.js`, `src/stats.js` | Calendar days and statistics |
| `src/storage.js` | The JSON file |
| `src/validate.js`, `src/server.js`, `src/main.js` | Input checks, HTTP server, start |
| `public/` | The page |
| `test/` | Tests |
