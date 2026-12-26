# Spec 239 — The egress proxy's 502 always arrives

Status: In progress · Phase: After 0.0.5 · Created: 2026-12-26

## Summary

When the egress proxy can't reach a plain-http server, it answers 502 with the reason and closes the connection. It didn't read what the client was still sending, so the system reset the connection, and the client could lose the answer. The user then saw "header parser received no bytes" instead of "can't be reached; is the server running?".

| Case | Now | After |
| --- | --- | --- |
| The connection to a plain-http server fails | 502, closed at once | 502, its end shown at once, then what the client still sends is read and dropped |
| The server breaks off while the body is on its way | The same | The same as above, for the part of the body not read yet |
| The client's body stalled, 400 | Closed at once | The rest is read if it still comes |
| A tunnel (`CONNECT`) that fails or is denied | Closed at once | What the client sent ahead is read |
| The other 400s, and the 411 | Closed at once | The rest is read, as after a 407 or a denied plain request before |

## Roadmap items

- The egress proxy's own answers always reach the client, also while it is still sending its request (spec 239)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When my local model server isn't running, JHarness says so each time | `SessionChaosTest.refusedConnection`, failed under load |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A client that still sends its body when the connection to the server fails, or when the server breaks off inside the body, reads the whole 502 and can send the rest without an error |
| AC-02 | The same holds for the 400 after a stalled body, for a failed or denied `CONNECT` whose client sent ahead, and for every other refusal the proxy answers after reading a head |
| AC-03 | The answer and its end go out before the rest is read |
| AC-04 | Only what is left of the declared body is waited for, also when a part was relayed |
| AC-05 | The rest is read for 2 seconds and 16 MiB at most, as before; closing the proxy cuts such a connection at once |
| AC-06 | One `network.failed` for each 502, none for a client's own failure |
| AC-07 | `SessionChaosTest.refusedConnection` passes in repeated runs under load, with no retry and no longer timeout |

## Out of scope

- A server that answers before it has read the whole body and then closes: the proxy still reports a failed connection.
- A body with more than 16 MiB left, or one that takes longer than 2 seconds: the answer can still be lost, as before.
- A head over 16 KiB, which gets no answer.

## Dependencies and assumptions

- No new dependency. Keeps the rules of specs 163, 185, 193 and 202.
