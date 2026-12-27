# Spec 241 — Agent code runs on Linux without systemd

Status: In progress · Phase: Bun · Created: 2026-12-27

## Summary

On a Linux machine without the program `systemd-run`, no agent code runs at all, even where bubblewrap works. It should run without the hard memory limit, and JHarness should say so, as it does where `systemd-run` is there but the user has no session (D-302).

| Case | Now | After |
| --- | --- | --- |
| `systemd-run` isn't installed, or can't be started | Every step fails: the engine's process can't be started | The step runs; the notice says once that there is no hard memory limit |
| `systemd-run` is there, no user session | The first try fails, the next goes without; the notice is given | Unchanged |

## Roadmap items

- JHarness works in containers (first part: no systemd needed)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When my Linux has no systemd, as in many containers, JHarness still works, and I know what is missing | D-302, user, 2026-12-27 |

## Design

JHarness looks for `systemd-run` in the same folders it starts it from (`/usr/bin`, `/bin`) before it uses it. Where it is missing, the engine starts under bubblewrap alone, with the host's own watch on memory, as the existing way without a session does.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Without a `systemd-run` that can be started, the first run of agent code succeeds |
| AC-02 | The notice about the missing hard memory limit is given, once |
| AC-03 | With `systemd-run` and a user session the engine has its memory and task limits from the system, as before |

## Out of scope

- Containers where bubblewrap can't start.
