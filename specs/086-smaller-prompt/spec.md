# Spec 086 — A smaller system prompt

Status: Done · Phase: After v0.1 · Created: 2026-12-04

## Summary

The system prompt grows with every spec: 32,150 characters before this one, about 14,500 tokens as Claude counts them (each eval task's first request wrote that much to the prompt cache). `api.d.ts` is two thirds of it. Every session sends it, and a local model reads all of it before the first word. This spec keeps the rarely used parts out of the prompt and gives them on demand: the type definitions only a few calls use (saving agents, commands and functions; `readBytes`; `emit`; the MCP and tools results), and the guide to the user's commands. A new `api.help(name)` returns a method or type in full.

## Roadmap items

- A smaller system prompt: rarely used types and the user's guide behind `api.help` (D-119)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Sessions with a local model start faster, and every request costs fewer tokens | Suggested, accepted by the user, 2026-12-04 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A type in `api.d.ts` whose doc comment starts with `@help` is left out of the system prompt, which names those types once before `declare const api`. Every method stays in the prompt with its doc comment. The prompt is under 25,000 characters. |
| AC-02 | `api.help(name)` (or `{name}`) returns a method or type in a `ts` block: its doc comment and declaration, then every type it uses, and the types those use. `api.` and `()` around the name are ignored. `api.help("jharness")` returns the guide to the user's commands and options. An unknown name fails with an error that says what it takes. It's a read that every mode allows, and every agent may call it, like `readContext`. |
| AC-03 | The guide leaves the system prompt; "# JHarness itself" says to read `api.help("jharness")` when the user asks how to do something in JHarness. |
| AC-04 | `docs/api.md` shows `help` and the types as written, without the tag. The contract tests, the native metadata and the custom-agent tool lists include `help`. |
| AC-05 | Measured: the live eval (Sonnet 5.5, 6 tasks) passes as before with fewer input tokens; live probes show the model using `api.help` for a help-only type and for a JHarness command. |
| AC-06 | Tests cover AC-01 to AC-04; the full build passes on Linux and macOS; docs: extensions guide, api reference, D-119, Q130, a note on D-096, roadmap. |

## Out of scope

- **Shortening method descriptions.** They are short already, and the common ones are what the model uses most.
- **Moving the examples.** They teach the block format, which small models need most.
- **Returning objects instead of JSON strings.** A later spec (roadmap).

## Dependencies and assumptions

- D-005, D-007, D-096.

## Open questions

None. The user accepted the recommended changes on 2026-12-04. Moving the guide reverses part of D-096 (the user's choice in spec 063); the PR says so, and keeping it is a one-line change.
