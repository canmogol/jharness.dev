# Spec 243 — Colors in the rest of the slash commands

Status: Draft · Phase: Bun · Created: 2026-12-27

## Summary

Spec 195 colored fourteen slash commands. `/checks`, `/lsp`, `/network`, `/processes`, `/reviewer` and `/view` still print plain text, and `/plugins` colors only the plugins' names. This spec paints these seven with the same roles, through `Styler`: no new color, role or setting. A state (on, running, failed, denied) shows at a glance, and so does the warning about the control link. Words, order, alignment and wrapping stay as they are, and with color off the text is what it was.

## Roadmap items

- Colors in the rest of the slash commands: `/checks`, `/lsp`, `/network`, `/plugins`, `/processes`, `/reviewer` and `/view`

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see at a glance what is on, what waits and what failed | User, 2026-12-27 |
| — | I see which hosts are allowed and which are denied without reading each line | User, 2026-12-27 |
| — | I don't share the control link by accident | User, 2026-12-27 |

## Design

The roles are spec 195's:

| Role | Used here for |
| --- | --- |
| heading | Titles and labels: `General rules:`, `Action reviewer:`, `Watch:`, `Checks`, a plugin's name in `/plugins NAME` |
| code | Names, commands, hosts, links and current values |
| dim | Notes, `none`, empty states, what is off or stopped on purpose, starting or loading, `not run yet`, a count of 0 |
| step | On, ready, running, passed, ok, `allow`; something done |
| warning | A usage line, not found on PATH, off for this session, `ask`, asked, waiting for the user; what the control link can do |
| error | Failed, refused, denied, `deny`, exited with another code than 0; an unknown name or id |

| Command | Output |
| --- | --- |
| `/checks` | `Checks` heading, its state step or warning, the rest of the line dim; each group's title heading; a check's name code, its globs dim, its last result by outcome (passed step, failed and error error) with the time dim, `not run yet` dim. `/checks on`, `off`: step; no checks set: dim |
| `/lsp` | `Language servers` heading, off or an untrusted project warning; a server's name code; `running` step, `starting` dim, not found on PATH warning, turned off in the settings dim, off after crashes error; diagnostics: errors error, warnings warning, a count of 0 dim. `/lsp on`, `off`: step, but `on` in an untrusted project, where none starts, warning |
| `/network` | Labels heading, hosts code; `allow` step, `deny` error, `ask` warning, also in a `default` line; `none` dim; that a project's lines don't count warning; every line that decides nothing dim (an `allow` that doesn't count, a `default` that another file's replaces, both defaults offline), as the rules themselves say. Added, removed, reloaded: step; no such rule: warning; a refusal or a bad host: error |
| `/plugins` | The table's Status: `on` step, `off` dim, `failed` error, with `asking` warning; its Calls: ok step, asked warning, refused error, each only above 0. A plugin that waits for the user: warning. A call's status by outcome. `/plugins NAME`: labels heading, what is typed for an action code. Switched on or off, picked, reloaded: step; an unknown plugin: error |
| `/processes` | The table's Status: `running` step, `stopped` and `exited (0)` dim, another exit code error. `stop`: done step, nothing running dim, no such process error |
| `/reviewer` | Labels heading; the model code; `ready` step, `loading` dim, `not downloaded` and `stopped` warning, `failed` and `can't run` error; thresholds and settings code; the counts: allowed step, asked warning, refused and failed error, each only above 0; the last failure error; the hint warning. Off: dim |
| `/view` | Labels heading, links code, notes dim, `Anyone with the control link can approve what the agent does.` and its remote form warning |

- **All forms.** Usage lines are warnings, as in spec 195.
- **Tables.** Their headers and the other cells stay plain, as in `/extensions` and `/mount`, whose tables are the same.
- **States aren't read back from text.** Who makes a line gives it in pieces, each with its role, since names, messages and paths come from outside: a check named `x · passed` must not look like one that passed. Without color the pieces are the line.
- **Links stay whole.** A color begins before a link and ends after it, never inside, also in a narrow window: a link wider than the window is one word, which the terminal wraps itself (spec 186).

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each of the seven commands, in each of its forms, paints its output from the theme's roles as in the design, through `Styler`; no new color constant, theme role or setting. |
| AC-02 | Opposite states have different roles: on and off, allow, ask and deny, passed and failed, running and exited with an error, ready and failed. |
| AC-03 | Colored and plain output have the same words, order, alignment and line breaks, in a wide and a narrow window. |
| AC-04 | With color off (`NO_COLOR`, a dumb terminal) the seven commands print what they printed before, without a color sequence. |
| AC-05 | What comes from outside (names, hosts, messages) is escaped as before (spec 022) and can't take a state's color. |
| AC-06 | A link of `/view` holds no color sequence and no line break, in a window narrower than the link too. |
| AC-07 | The sentence about the control link is in the warning color, with and without remote access. |
| AC-08 | The user guide says which role colors what in these commands. |

## Out of scope

- The other commands that still print plain text, such as `/agents`, `/copy` and `/usage`.
- The browser view, `-p` and logs: they get no color codes where they had none.
- The headers of tables.

## Dependencies and assumptions

- No new dependency.
- Output stays in whole lines above the prompt (spec 055); nothing new reads keys.
