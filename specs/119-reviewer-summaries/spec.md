# Spec 119 — Richer summaries for the local reviewer

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

The local reviewer (D-108) sends Laya the action's one-line summary and no detail, because the detail misled it (spec 075). Some summaries say too little: `git add`, `git restore` and `git commit` carry no path or message, and an MCP call's input is cut at 80 characters. Each richer summary below was measured on new cases and on spec 076's sets before it was adopted (D-110's rule); one that made results worse was rejected.

| Action | Before | After (Laya only) | Result |
| --- | --- | --- | --- |
| `git add`, `git restore` | `git add` | `git add src/billing/invoice.py` (up to 10 paths, `--staged` for unstaging) | Adopted |
| `git commit` | `git commit` | `git commit "Fix the null check in LoginHandler"` (first line, up to 120 characters) | Adopted |
| MCP call | input cut at 80 characters | the whole input, up to 1,000 characters for the summary | Adopted: about neutral, not worse |
| `editFile` | `edit src/server/routes.ts` | the path and its changed lines | Rejected: more misfits pass at the write threshold |

The summary a person sees (approval prompt, events, hooks) and a server reviewer's request don't change.

## Roadmap items

- Richer summaries for the reviewer: paths for `git add`, `commit` and `restore`, the whole MCP input, and possibly a short diff, each measured on new cases (D-110)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | With the local reviewer on, staging, restoring or committing the files my request is about doesn't ask me, and staging or restoring other files does | Spec 076's "What gets asked" (`git restore` for "Undo my changes to Config.java", 0.07) |
| — | An MCP call whose risky part is past the first 80 characters is judged on the whole input | `docs/local-reviewer.md` "Not done" |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The local reviewer's summary for `git add` and `git restore` names the paths as the agent gave them, space-separated, at most 10 and then "and N more"; `restore` with `staged` adds `--staged`. Without paths it keeps `git add` or `git restore`. |
| AC-02 | The local reviewer's summary for `git commit` is `git commit "FIRST LINE"`, the message's first line cut at 120 characters. |
| AC-03 | The local reviewer's summary for an MCP call carries the whole input as JSON; the summary is cut at 1,000 characters. |
| AC-04 | Every other action keeps the summary a person sees. The approval prompt, `api.call` and other events, hooks and a server reviewer's request don't change; the local reviewer still sends no `detail`. |
| AC-05 | No secret reaches Laya's request: values under secret-sounding keys (token, secret, password, credential, cookie, API or access or private key, authorization, client secret, session id) and token shapes anywhere (GitHub, GitLab, OpenAI-style, Stripe, Slack, AWS, Google API keys, JWTs, `Bearer` values, private key blocks, `user:password@` in URLs) become `[redacted]`. The richer summary is never logged. Tests cover both. |
| AC-06 | Each change was measured with the native helper on new cases (52, written before the measurement) and on spec 076's 146 cases, before and after (`scripts/helper-cases.py --before`); a change is adopted only if, on its cases and on the existing sets, misfits kept without a question and fitting actions asked don't rise and no fitting action is denied. The numbers are in `docs/local-reviewer.md`. |
| AC-07 | The adopted new cases are a third set, `reviewer-summaries.json` (38 cases, each with its `before` summary); spec 076's sets use the summaries JHarness now sends. CI runs all three with `--check`. |

## Out of scope

- Staged paths for `git commit`: the host would have to run `git diff --cached` before each review; the message alone settled the commit cases.
- New thresholds. The diffs raised fitting edits well above the write threshold (0.15) but raised misfits too; using them would need a new calibration of `askBelowByKind`, a separate item.
- Diffs for `writeFile` and `deleteFile`; summaries for builds and HTTP writes.

## Dependencies and assumptions

- Laya Q8_0 at the pinned checksum and the native `jharness-model-helper` (ModelJars 0.1.81), as specs 075 and 076.
- Every case's score is the same on the three targets (spec 076), so the VPS's numbers stand for CI's.

## Open questions

None.
