# 002: The second version

People have used the tracker for a year. This version has what they asked for. Nothing that works today may change, and data/habits.json of today must load.
tasks.md says what to build, and this file fixes the names and the answers. What neither says is for the one who builds it to settle; write it into docs/contract.md.

## The file

`{"version": 2, "habits": [...]}`. `load()` gives version 2 for every file it accepts, and for a missing one. A version that tasks.md doesn't name is refused as a damaged file is today.

A habit has three new fields. Each is left out, in the file and in answers, while it is empty.

| Field | Example | Rules |
|---|---|---|
| `notes` | `{"2027-01-01": "ten pages"}` | Trimmed, 1 to 200 characters, counted as in a name. Only a done day has one: unticking the day removes its note. |
| `pauses` | `[{"from": "2027-02-01", "to": "2027-02-10"}]` | Both days belong to the pause. Sorted by `from`. In the past or the future. |
| `tags` | `["home", "übung"]` | Trimmed, lower case, in the order given. Letters of any language. A blank one is refused. Doubles are dropped before the five are counted. |

## The API

Errors look as they do today. An answer `{"habit"}` is the habit with its stats, as today.

| Request | Body | Answer |
|---|---|---|
| PUT /api/habits/ID/days/DATE/note | `{"note"}` | 200 `{"habit"}`; 409 if the day isn't done |
| DELETE /api/habits/ID/days/DATE/note | | 200 `{"habit"}` |
| POST /api/habits/ID/pauses | `{"from", "to"}` | 201 `{"habit"}`; 400 if `to` is before `from`; 409 if it shares a day with another pause |
| DELETE /api/habits/ID/pauses/FROM | | 200 `{"habit"}`; 404 if no pause starts on that day |
| POST /api/habits, PATCH /api/habits/ID | also `tags`, a list; `[]` removes them | as today; 400 for more than five or a blank one |
| GET /api/habits?tag=TAG | | as GET /api/habits, only the habits with that tag, written in any case |
| PUT /api/habits/ID/position | `{"position"}`, from 0, among all habits | 200, as GET /api/habits; 400 if there is no such place |
| GET /api/habits/ID/months/YYYY-MM | | 200 `{"stats"}`, below; 400 if it is no month |

## Statistics

A day in a pause is left out of all statistics, also when it is ticked. A streak goes on over it and doesn't grow. `week.goal` and `last30.expected` are for the days that are not in a pause.

The `stats` of a month:

```json
{"month": "2027-01", "done": 11, "planned": 22, "bestWeek": {"start": "2027-01-04", "done": 4}, "mostMissed": {"weekday": "monday", "missed": 2}}
```

- Only the days of that month count.
- `planned`: goal × the month's days outside pauses / 7, rounded. It is for the whole month, also while the month runs.
- `bestWeek`: the week from Monday to Sunday with the most done days, the earliest of equals. `start` is its Monday, even if that lies in the month before. `null` if nothing was done.
- `mostMissed`: a day is missed if it is before today, not done and in no pause. The first weekday from Monday of equals. `null` if none was missed.
