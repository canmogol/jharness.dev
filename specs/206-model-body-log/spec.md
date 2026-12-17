# Spec 206 — Logging model-call bodies

Status: Draft · Phase: After v0.1 · Created: 2026-12-17

## Summary

The session log records each model call's provider, model, status, time, tokens and cost (`model.request`, `model.response`, `model.completed`), never what was sent or what came back. Debugging prompt caching, compaction, a local server's odd reply or a cost that doesn't match the bill needs the request and the response themselves. The egress proxy can't show them, since it tunnels HTTPS without decrypting it (D-025), but JHarness builds every model request itself. With a profile's `"logBodies": true`, or `--log-model-bodies` for one run, each model request and its raw response go to a body log next to the session log, readable only by the user, with secret headers removed. Off by default.

## Roadmap items

- Logging model-call bodies: a profile's `logBodies` or `--log-model-bodies` writes each model request and its raw streamed response, secret headers removed, to `<session>.bodies.jsonl` (mode 0600) beside the session log; size caps; `jharness log --bodies` shows them beside their events; off by default (D-235, spec 206)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When a reply, a cache miss or a cost looks wrong, I can read the exact request JHarness sent and the exact response it got | User, 2026-12-17 (asked for the proxy's full HTTP logs) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A model profile takes `"logBodies": true` (default false; any other value is a config error naming the profile). `jharness --log-model-bodies` (and `-p` runs) turns it on for every profile for that run. A project's settings can't turn it on: only the user's own settings or the flag (the log can hold the user's files, so an untrusted repository mustn't start it). |
| AC-02 | When on, every HTTP exchange a model provider makes is written: chat requests (the main agent, subagents, compaction, a reviewer that calls a model server), and the provider's own lookups (Anthropic's model list, a local server's context window). Each request is one line, written before it is sent; its response is one line, written when the response ends, fails or is cancelled. |
| AC-03 | The file is `<session>.bodies.jsonl` in the session log's folder, created with mode 0600, appended to and resumed with the session like the log. A request line has `id`, `time`, `agent`, `profile`, `attempt`, `method`, `url`, `headers` and `body` (the JSON as sent, as a JSON value). A response line has `id`, `time`, `status`, `headers`, `durationMs`, `stream` (the raw bytes as received, SSE lines included, as text) and `end` (`complete`, `error` with the reason, or `cancelled`). |
| AC-04 | Headers are logged with the values of `x-api-key`, `authorization`, `proxy-authorization`, `cookie`, `set-cookie` and any name containing `key`, `token` or `secret` replaced by `[redacted]`; the profile's key value is also replaced wherever it appears in a body or a stream. No setting turns this off. |
| AC-05 | Caps: a request body or a response stream over 8 MiB is cut, the line saying so (`truncated: true` and the full size); the file stops at 256 MiB with one line `▸ the model body log reached 256 MiB; later bodies aren't logged`. A write failure doesn't stop the session; it says so once, as the session log does. |
| AC-06 | `model.request` and `model.response` carry `bodyId` when a body was logged. `session.started` carries `bodyLog` (the path) when logging is on, and the terminal and browser view show one dim line at start: `▸ model request and response bodies are logged to …`. `/model` shows `bodies logged` for a profile with it on. |
| AC-07 | `jharness log SESSION --bodies` prints each logged request and response under its `model.request` or `model.response` event, the body pretty-printed and the stream as its text, control characters escaped as the log viewer does. `jharness log` lists a session's body log and its size. |
| AC-08 | The agent can't read the body log: it is under `~/.jharness`, which the file policy already denies; a test proves `api.readFile` and every process sandbox refuse it. The body log is never sent anywhere, and no event or crash report quotes it. |
| AC-09 | Tests: config and flag (including a project's settings refused); a replayed Anthropic and OpenAI-compatible exchange logged exactly, with keys redacted in headers, body and stream; a retry logged as two attempts; a cancelled and a failed stream; both caps; the file mode; `jharness log --bodies`; the agent refused. |
| AC-10 | The user guide's model section and its troubleshooting table explain the setting, where the file is, what it can contain (your prompts, files the agent read, the model's replies) and that it should be deleted after debugging. D-235 records this spec's choices. |

## Out of scope

- Decrypting HTTPS at the proxy, or logging bodies of builds, MCP servers or other tools (D-025 stands).
- Logging bodies when the setting is off, or sampling.
- Turning on body logging from a project's settings or by the agent.
- Exporting to HAR or another format.
- `api.http`'s bodies, which `http.logBodies` already covers.

## Dependencies and assumptions

- D-025 (the proxy tunnels HTTPS), the session log (spec 002), `jharness log` (spec 009), session paths (spec 031), D-084 (usage events).
- Model providers' requests go through one client path in `jharness-llm`, so a single hook sees every exchange.

## Open questions

| ID | Question | Recommendation |
| --- | --- | --- |
| Q-1 | Turn it on per profile and with a flag, or only with a flag? | Both: the flag for one run, the profile setting when debugging one local server over several sessions. |
| Q-2 | Log the response as the raw stream, or as the assembled reply? | The raw stream: it is what came back, SSE events and usage blocks included, which is what cache and cost debugging needs. |
| Q-3 | Spec order? | After spec 205. |
