# Spec 167 — Hooks from prose rules

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

Rules written in instruction files (`AGENTS.md`, `JHARNESS.md`, `~/.jharness/JHARNESS.md`) are advice the model may forget; hooks (spec 034) are enforced by the host on every call of every agent, but written by hand. `/hook-from-rule` joins them: it lists the files' imperative rules, the model drafts a hook for the one picked together with calls it must block and allow, the host runs the hook against those calls in the hook sandbox, shows the results and the path, and saves the file only after the user's yes. A rule a program can't check gets a plain answer. Hooks stay start-only (D-211), so it says to restart.

## Roadmap items

- `/hook-from-rule`: a rule from the instruction files becomes a hook the model drafts, the host tests against its cases in the hook sandbox and saves after the user's yes; project hooks only when trusted (D-203, spec 167)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a user with "never edit package-lock.json" in AGENTS.md, I turn it into a hook without writing JavaScript, and see it block and allow the right calls before it exists | User, 2026-12-14 |
| — | As a user, I'm told plainly when a rule (style, taste) can't be a hook, and nothing is written | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Command | `/hook-from-rule [N\|TEXT] [--project]`. Without a rule: the rules, numbered, with their file. `N` picks one, `TEXT` is any rule. `--project` saves to `.jharness/hooks/`, else `~/.jharness/hooks/`. `/help`, Tab (the numbers, `--project`), README and the agent guide name it |
| Rules | From the instruction files in the system prompt and `~/.jharness/JHARNESS.md`: list items and sentences with never, always, must, don't, do not, or starting with only, avoid, no; code blocks, tables, headings and HTML comments skipped; emphasis dropped; a rule found twice listed once; at most 40, each cut at 300 characters. Folder files (spec 165) are not scanned |
| The turn | One normal main-agent turn with a dedicated prompt starting `[/hook-from-rule]`, on the worker as a turn runs, so the prompt stays live and messages queue; refused while another main turn runs. The reply: a `hook` block (`js` would run) and a `json` block `{name, cases}`, each case `{expect: "block"\|"allow", call: {api, kind?, summary?, detail}}`, at least one of each, at most 20; or only `{"cannot": "why"}` |
| The test | The file loads as `HookRunner` loads one (the same probe, in a fresh `subagent`-profile isolate, the hook limits) and must define `preTool`; each case calls `preTool` with the same input and code as a real call. The hook's own `api` calls are refused. A throw fails the case; a sandbox limit fails it and skips the rest |
| Showing | `Hook NAME: P of N cases passed in the hook sandbox.`, a ✓ or ✗ line per case with what the hook did, and `It would be saved to PATH (your hooks, for every project)` or `(this project's hooks)`. A failing case, a broken reply or a file that doesn't load: `Not saved: …. Nothing was written` |
| Question | Only when every case passed: a `CONFIG` question (`saveHook`) that shows the whole file and takes y or n, held and answered like any main-agent question (it takes the prompt when you talk to main; the browser can answer it) |
| Saving | After a yes only: `~/.jharness/hooks/NAME.js` (0600) or `.jharness/hooks/NAME.js` (0644); a name already taken gets `-2` (up to `-99`); folders made when missing, never through a link; the user's folder not writable by others; the file created new, never replaced. Then `Saved PATH. Hooks load only at start, so restart jharness to use it.` |
| Trust | `--project` in an untrusted project is refused before the model is asked, and the save checks again |
| Events | `hook.proposed`, `hook.tested`, `hook.saved`, `hook.declined` (`by`: `user`, `model`, `reply`, `tests`, `trust`, `error`), host-stamped; the browser view shows each as a step line; `jharness log` shows their main fields |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/hook-from-rule` lists the imperative rules of the loaded instruction files and `~/.jharness/JHARNESS.md`, numbered with their file, skipping code blocks, tables, headings and comments; `N` picks rule N, a number out of range says how many there are; with none found it says so and how to give one. |
| AC-02 | A rule sends one normal turn with the dedicated prompt; the reply's `hook` and `json` blocks are read, and a reply without them, with a bad name, or without a case of each kind is named as the problem; `{"cannot": …}` prints `This rule can't become a hook: …. Nothing was written.` |
| AC-03 | The host runs the hook against the cases in a hook sandbox before anything is saved: passing, failing, throwing and limit-hitting hooks are reported per case; the hook's `api` calls are refused; the user sees the source, the results and the path. |
| AC-04 | Nothing is written without a yes to the `saveHook` question; a no writes nothing; a yes writes the file new (never over one) and says to restart; the saved hook loads at the next start and blocks the call. The prompt stays live while the turn runs. |
| AC-05 | An untrusted project can't receive a project hook: refused before the turn and at the save; a trusted one gets `.jharness/hooks/NAME.js`; a linked hooks folder isn't written through. |
| AC-06 | `hook.proposed`, `hook.tested`, `hook.saved` and `hook.declined` are published, host-stamped; the browser view shows them as step lines. |
| AC-07 | `docs/extensions.md` ("Hooks from rules"), the user guide, `/help`, Tab, the README and the agent guide describe it; `scripts/tui-tmux-check.py --only hook-from-rule` checks it with a recorded reply at 80x24, 120x40 and 50x16, and `docs/manual-checks.md` has the row. |

## Out of scope

- Rules for `postTool` and `stop` hooks: the cases are calls to block or allow.
- Editing or replacing an existing hook; loading the new hook mid-session (D-211).
- Scanning folder instruction files (spec 165) and `-p` runs.

## Dependencies and assumptions

- No new dependency. The hook format, sandbox and loader are spec 034's; the question is spec 069's `CONFIG` kind.
