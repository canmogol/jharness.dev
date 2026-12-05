# Spec 090 — Arguments that aren't dropped

Status: Done · Phase: After v0.1 · Created: 2026-12-05

## Summary

`api.readBytes({path: "a.bin"}, {encoding: "hex"})` returned base64: with a request object first, the shim read only that object and dropped the options after it. `api.d.ts` allows the form (`readBytes(path: string | ReadBytesRequest, options?: ReadBytesOptions)`), and the model wrote it during spec 086's probes. `readFile` did the same, and `writeFile`, `editFile` and `moveFile` dropped anything after their request object. Now options after a request object are merged into it, and the other methods throw instead of dropping an argument.

## Roadmap items

- No argument is dropped after a request object (D-123)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent's `readBytes({path}, {encoding})` reads in the encoding it asked for | Spec 086 follow-up, 2026-12-04 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `readFile` and `readBytes` with a request object and an options object merge the two. A field in both with different values, or `path` in the options, throws `NAME: "FIELD" is given twice; put it in one place`; options that aren't an object throw `NAME: the second argument must be an options object`. |
| AC-02 | `writeFile`, `editFile` and `moveFile` with a request object and any further argument throw `NAME takes its request object alone; put every field in it`, and change nothing. |
| AC-03 | Tests cover AC-01 and AC-02; the full build passes on Linux and macOS; docs: D-123, Q134, roadmap. |

## Out of scope

- **Extra arguments to one-argument methods**, such as `deleteFile(path, x)`: JavaScript drops them, as it does for any function, and none takes options.

## Dependencies and assumptions

- Spec 079 (request objects), D-005.

## Open questions

None.
