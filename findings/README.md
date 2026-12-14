# Release test findings

One file per release candidate, `vX.Y.Z.md`, written by the tester of [docs/testing/release-test.md](../docs/testing/release-test.md)
on a branch. Findings stay in these files; nobody files them as issues.

## A findings file

```markdown
# Findings: vX.Y.Z

Candidate: CI run RUN_ID, commit SHA · Tester: a separate agent session (or a person) · Model: none | local | provider

| Machine | OS | Arch | Ran |
| --- | --- | --- | --- |
| Linux container | Ubuntu 24.04 | x86-64 | 2026-12-07 14:00 |

## Summary

| ID | Title | Severity | Machine | Status |
| --- | --- | --- | --- | --- |
| F-01 | ... | high | Linux container | new |

## F-01 — Short title

- **Severity:** high | medium | low
- **Machine:** which, with the OS version
- **Steps:**
  1. ...
- **Expected:** what the user guide or the release notes say should happen.
- **Actual:** what happened, with the exact message.
- **Evidence:** the command's output or a session log excerpt (`jharness log`), trimmed. No keys, no paths from the
  developer's machine.
- **Status:** new | confirmed (PR #N) | docs (PR #N) | not a bug (why) | later (roadmap item)
```

## Severity

| Severity | Meaning |
| --- | --- |
| high | Install or first run fails, data is lost, a safety rule is broken (the sandbox, the deny list, the proxy, a question that should have been asked), or a main feature doesn't work |
| medium | A feature works wrongly or confusingly and there is a way around it |
| low | Wording, layout, a missing hint |

The tester sets `new`; the developer sets the rest (docs/testing/release-test.md, section 4).
