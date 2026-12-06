# Spec 096 — More dev servers, on a port the agent can choose

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

Spec 093 let an operation serve one fixed port, and only Maven's `spring-boot:run` did. Now `"serves"` may also name an integer field: its `min` and `max` are the ports allowed, and the args pass the chosen port to the server. The agent picks another port when the default is taken. The shipped definitions gain Gradle's `bootRun` and `quarkusDev`, Maven's `quarkus:dev`, and npm's `dev` and `start`.

| Operation | Port | How the server gets it |
| --- | --- | --- |
| Maven `spring-boot:run` | 8080–8099 | `-Dspring-boot.run.arguments=--server.port=PORT` |
| Maven `quarkus:dev` | 8080–8099 | `-Dquarkus.http.port=PORT` |
| Gradle `bootRun` | 8080–8099 | `--args=--server.port=PORT` |
| Gradle `quarkusDev` | 8080–8099 | `-Dquarkus.http.port=PORT` |
| npm `dev` | 5173–5199 | `npm run dev -- --port PORT` (Vite, Next.js, Angular) |
| npm `start` | 3000 | the app's own (fixed) |

## Roadmap items

- More dev servers, on a port the agent can choose (D-129)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent starts my Gradle, Quarkus or Vite app and I open it, even when another server already has the usual port | User, 2026-12-06 ("Go ahead and do it", after the suggestion) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `"serves"` takes a port, as before, or the name of an integer field of the definition. The field's `min` and `max` must be within 1024–65535, it needs a `default` or `required`, and the operation's args must use it; otherwise the definition is refused with a message naming the problem. Only the user's own definitions may set it. `api.tools()` shows such an operation as `{"field", "from", "to", "default"}` under `serves`. |
| AC-02 | The shipped Maven, Gradle and npm definitions have the operations in the table, with the ports and arguments shown. |
| AC-03 | A background run serves the field's value, or its default; a value outside the range is refused before the question. The question, `process.started`, the process JSON and the TUI show that port, as in spec 093. |
| AC-04 | `api.d.ts` tells the agent to pick another port in the range when the default is taken; D-129, Q140, a note on D-126, the roadmap, the user guide, `docs/extensions.md` and `docs/api.md` say so. |

## Out of scope

- Finding a free port by itself: the agent picks one, and a port in use is an error naming it (D-126).
- A range for `npm start`: apps choose their port in different ways (`PORT`, `-p`, code).
