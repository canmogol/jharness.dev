# Plan 239 — The egress proxy's 502 always arrives

Spec: `spec.md` · Status: In progress · Created: 2026-12-26

## Approach

- Tests first, run red: the client reads the answer to its end and then sends the rest of its body. A connection that was closed can't take it, so the tests fail each time without the fix.
- One place reads the rest, for every answer of the proxy's own, so an answer added later can't forget it.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | The same rules and connections; only the end of an answered connection changes | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Unchanged; what is read after an answer is dropped | Yes |
| VIII Events | The same events, one for each failure | Yes |
| IX Native first | Plain JDK | Yes |
| X Tested | Each answer has a test that failed first, but for the two that read the rest already | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| `EgressProxy.Body` | The client's stream and the number of bytes still to come, counted down as they are read. `copyTo` relays the body, `drain` reads what is left after an answer |
| `answered`, `connect`, `plain` | Say whether the proxy answered itself; `handle` then drains, once, after the server's socket is closed |
| A server that closes without an answer | Goes the way of the other failures, so it is logged and answered in one place |
| Unknown lengths | A chunked body, a length the proxy refuses, a head it can't read, and what follows a `CONNECT`: read until the client closes or a limit is reached |

## What can go wrong

| Case | Answer |
| --- | --- |
| The drain waits for bytes that were relayed already | It counts what was read, not what was declared; a test fails when more is asked for |
| The client waits for the answer's end while the proxy waits for the client | The output is ended before the first read |
| Clients hold connections open | The limits are the same 2 seconds and 16 MiB for every connection to the proxy itself. The relay behind its Unix socket has no time limit, as before: its pair of sockets stays until the client closes or sends again |
| A `CONNECT` client that never closes | Holds its connection 2 seconds longer than before; one that closes on the answer, as `Connection: close` asks, isn't waited for |
| The proxy closes during a drain | The client's socket is among those `close` cuts; the read ends |
| A client that stalled for 30 seconds gets 2 more | Only to read, after its answer |

## Checks

- [x] The cause shown with the JDK's `HttpClient`, 500 requests to a closed port for each size of body: before, 1 failed at 60 KB and 8 at 1 MB, 8 of those 9 with "header parser received no bytes"; after, none
- [x] `SessionChaosTest.refusedConnection` repeated under load (6 JVMs at a time next to 12 busy loops on 8 cores): before, 17 of 1,800 runs lost the answer, 15 of them with "header parser received no bytes"; after, 0 of 1,800
- [x] Full verify and the static checks on Linux: 3,049 tests. `LspConnectionTest.errorsTimeoutsAndTheEnd` failed in the first run and passed in the second; it is a fault of its own fake ("Write end dead", a piped stream whose writing thread had ended), not of this change

## Risks

| Risk | Response |
| --- | --- |
| A client treats the early end of the answer in another way | It is what a 407 and a denied plain request did before |
