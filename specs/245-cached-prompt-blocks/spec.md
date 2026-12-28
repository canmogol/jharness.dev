# Spec 245 — The system prompt in cached blocks

Status: Draft · Phase: Bun · Created: 2026-12-27

## Summary

A Claude request sends the system prompt as one text block with one cache mark. Anthropic's cache finds an entry only by the exact text up to a mark, so one difference anywhere makes the whole prompt miss. Within one conversation that never happens. Between two it always does: a subagent's prompt is the main agent's plus a note at its end, and a new session's differs in its workspace.

Measured in the live eval of 0.0.7 (run 52160942098, Opus 5.6 and Sonnet 5.6; the tasks run one after the other):

| First request of | Prompt | Read from the cache |
| --- | --- | --- |
| The main agent, seconds after another session | about 13,000 tokens | 0 |
| Its first subagent | about 13,100 | 0 |
| Its second subagent | about 13,100 | about 12,960 |

This spec sends the prompt as up to four blocks, from what never changes to what changes most, with a mark after each of the first three.

| Block | Holds, in this order | Characters | The same for |
| --- | --- | --- | --- |
| 1 JHarness | Opening line, How you act, The api, Examples, JHarness itself, The project | 25,323 | Every agent, project and session of one JHarness version |
| 2 Tools | Tools, MCP servers | 3,502 | The agents of one session, and other sessions with the same tools |
| 3 Project | Instruction files, the user's `JHARNESS.md`, Workspace | 270 | The agents of one session |
| 4 Agent | Your functions, skills, a custom agent's part, the note for subagents | 593 | One kind of agent, until a function or a skill changes |

The characters are those of the first subagent in a small Maven project; the main agent's block 4 has 335.

## Example

A subagent's first request; `…` stands for text left out here.

```json
{
  "model": "claude-opus-5-6",
  "max_tokens": 8192,
  "stream": true,
  "system": [
    { "type": "text", "text": "You are JHarness, …\n\n# How you act\n…\n\n# The project\n…", "cache_control": { "type": "ephemeral" } },
    { "type": "text", "text": "\n# Tools\n…", "cache_control": { "type": "ephemeral" } },
    { "type": "text", "text": "\n# Project instructions (AGENTS.md)\n…\n\n# Workspace\n…", "cache_control": { "type": "ephemeral" } },
    { "type": "text", "text": "\n# Your functions\n…\n\n# You are a subagent\n…" }
  ],
  "messages": [
    { "role": "user", "content": [{ "type": "text", "text": "Run the Maven tests …", "cache_control": { "type": "ephemeral" } }] }
  ]
}
```

The main agent's request has the same first three blocks, and a fourth without the note.

## Why four blocks

The shape first approved had three: JHarness, the project with the functions and skills, the agent. The live eval of 2026-12-28 showed that Anthropic's cache doesn't find a system prompt's **last** block again in a request where another block follows it. The main agent's prompt ended with block 2 and a subagent's went on after it, so a session's first subagent read block 1 alone. Its documentation doesn't say so. Therefore no block that agents share may be the last one: what follows the workspace moved into the last block, and the tools got a block of their own, which also serves the next session. The text and its order are the same in both shapes.

Measured on 2026-12-28, the share of a first request's prompt that came from the cache:

| First request of | 0.0.7 | Three blocks | Four blocks | Wanted (AC-08) |
| --- | --- | --- | --- | --- |
| A session soon after another | 0 % | 75 % | 97 % (Sonnet 5.6) | 80 % |
| A session's first subagent | 0 % | 74 % | 98 % (Opus 5.6 and Sonnet 5.6) | 95 % |

With three blocks both models solved 24 of 24 tasks (AC-09). With four, whose text is the same, only the two subagent tasks ran again: three runs, all solved; Opus's second was left out by the run's $1 cap.

## Roadmap items

- The system prompt in blocks that the prompt cache keeps apart

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-2.8 | As a developer, I want long sessions to keep working when context fills up, so big tasks can finish. | `user-stories.md` |
| — | Subagents and new sessions don't pay again for a prompt that Anthropic has just processed | The user, 2026-12-27 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The system prompt is a list of up to four blocks with the content and order of the table above. Every section has the text it has today; only the order of the sections changes. |
| AC-02 | Block 1 is the same, byte for byte, for the main agent, a subagent and a custom agent, in two projects with different files, tools, instruction files, functions and trust. |
| AC-03 | Blocks 1 to 3 of a subagent are the main agent's, byte for byte, while neither the tools nor the instruction files have changed since the main agent's prompt was built and both use the same instruction list. None of the three is the last block of either. |
| AC-04 | With the cache on, an `anthropic` request marks blocks 1 to 3 and the last message, and nothing else. All marks have the profile's `promptCacheTtl`. A request never has more than 4 marks. |
| AC-05 | With `"promptCache": false` nothing is marked, and the system prompt is one text, as today. A one-off request, such as a compaction summary, is byte for byte what it is today. |
| AC-06 | An `openai-compatible` request has one `system` message: the blocks joined, byte for byte the text a Claude model gets. |
| AC-07 | The token estimate, the compaction threshold, `/context` and `--log-model-bodies` count and show the whole prompt. `/model` with another instruction list and `/extensions reload` still rebuild it, and the "built again" line shows only when its text changed. |
| AC-08 | In a live eval the first subagent of a session reads at least 95 % of its prompt's tokens from the cache, and a session that starts within 5 minutes of another reads at least 80 %. The figures go into the pull request. |
| AC-09 | In that live eval Opus 5.6 and Sonnet 5.6 solve as many tasks as in the 0.0.7 release's (24 of 24 each); a task lost is looked into before the merge. |
| AC-10 | The user guide's "Prompt cache" says what is shared between agents and sessions, and D-312 is recorded. |

## Out of scope

- **Message threads** (Anthropic's beta that keeps the conversation on the server): the user comes back to them later.
- **Sending only a changed section** as a `system` message in the middle of the conversation, after `/extensions reload`: rare, and a spec of its own if wanted.
- **A shorter prompt.** Nothing is cut or reworded.
- **Cache settings for `openai-compatible` servers.** They cache by themselves; the new order may help those that go by the beginning of the text.

## Dependencies and assumptions

- D-007, D-077, D-078, D-119; specs 040, 086, 144, 205. Built on 244, and merged after 0.0.7 is tagged.
- Anthropic's cache allows 4 marks, writes an entry only at a mark, and keeps one for 5 minutes after its last use (its documentation, read 2026-12-27). Entries belong to one model, so a subagent on another model shares nothing.
- Expected saving with Opus 5.6 ($5 per million tokens written, $0.20 read): about 6 cents for a session's first subagent, about 5 cents for a session soon after another. An estimate; AC-08 measures it.

## Open questions

None. The user approved the shape on 2026-12-27, and the change from three blocks to four on 2026-12-28.

Answered by the builder:

| Question | Answer |
| --- | --- |
| To which block does the empty line between two blocks belong? | To the later one: every section keeps the line break before its heading (plan, "Joining"). So every block but the first starts with a line break |
| What does an `anthropic` profile with `"promptCache": false` send? | One text, as until now: blocks gain nothing without marks, and a server that follows Anthropic's API may take only a text |
| Where does the part of a main agent started with `--agent` go? | Into block 4. Its subagents share its first three blocks like any other's |
| How is "the text it has today" checked? | `test/agent/prompt-sections.json` holds every section, written from the output of the builder before this spec. It is a golden file: a later change of a section is written there on purpose |
| How does the comparison with 0.0.6 go on? | The order of the sections is an intended difference. `compare/promptorder.ts` puts them back into 0.0.6's order before `compare/agent` and `compare/subagents` compare the texts |
