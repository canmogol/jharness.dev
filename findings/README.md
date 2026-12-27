# Findings

Reports from outside the normal review of a pull request, each finding with what became of it. Findings stay in these
files; nobody files them as issues.

| File | From |
| --- | --- |
| `vX.Y.Z.md`, `vX.Y.Z-SNAPSHOT-N.md`, `vX.Y.Z-preview.N.md` | The release test of [docs/testing/release-test.md](../docs/testing/release-test.md), one per candidate |
| `analysis-YYYY-MM-DD.md` | An external analysis of the code (a tool or a person), one per report; see [An analysis file](#an-analysis-file) |

## A release test file

The header names the model the tester used (spec 214, D-252): before a tag it is a real model, such as
`Model: anthropic claude-sonnet-5-5`; a round with `Model: none` can't clear a tag.

```markdown
# Findings: vX.Y.Z

Candidate: CI run RUN_ID, commit SHA · Tester: a separate agent session (or a person) · Model: PROVIDER MODEL-ID (none only in a dry run)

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

## An analysis file

Every claim is checked against the code before it gets a verdict; a claim is never acted on as written.

```markdown
# Analysis: YYYY-MM-DD

Source: what ran it (a tool, a person) · Commit: SHA · Checked by: who checked each claim

| ID | Claim | Verdict | Outcome |
| --- | --- | --- | --- |
| A-01 | What the report says, in one line | confirmed / partly / wrong: what the code shows | spec NNN / no action (why) / a rule (where) |
```

Suggestions in the report (tests to add, changes to make) get their own table with the same columns. A suggestion
taken up names the spec that does it.
