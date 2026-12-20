# Spec 211 — The website's step flow and api list

Status: Done · Phase: After v0.1 · Created: 2026-12-20

## Summary

Spec 207's "How a step runs" is one row of boxes that scrolls sideways on a phone, and it doesn't show the loop, the
exits or what the model can call. This spec replaces it with the lane diagram the user approved on 2026-12-20, adds a
"What the model can call" section with the `api` methods by group, and turns the Models section's pills into one
sentence. All of it is in `website/`; spec 207's CI check grows to keep the api list in step with `docs/api.md`.

## Roadmap items

- The website's step flow and api list: "How a step runs" as six lanes (Write, Run, Call, Decide, Act, Result) with the next-step loop, the no-code exit, the denied stop and the binary's box; a "What the model can call" section kept in step with `docs/api.md` by the website check; one sentence for the models (spec 211)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | An engineer on jharness.dev sees how one step runs, where it can stop, and that the model loops until it replies without code | User, 2026-12-20 |
| — | An engineer sees what the model can call, and finds the full reference in one click | User, 2026-12-20 |

## Design

| Part | Choice |
| --- | --- |
| Step flow | The lead says reads are allowed at once and every change passes the checks. Six lanes, top to bottom, each with its icon and name: Write (model; "no code" → you see the answer), Run (GraalJS isolate), Call (api), Decide, in `PermissionEngine.decide()`'s order (reviewer → "passes" → permission; the reviewer's "denied" and your "no" both → stops; the note says the reviewer only tightens), Act (permission "allowed" to the OS sandbox and the egress proxy), Result (result); a "next step" loop from the result back to the model; a dotted box "inside the jharness binary" around Run to Result; a short note per lane |
| Drawing | HTML boxes, CSS lines and arrowheads; the lane icons are inline SVG; no image. From 1000 px one CSS grid places the lanes and draws the loop, the fork and the join; below it each lane stacks its boxes, the side boxes (you, stops, the proxy) sit to the right, and the loop is a line of text |
| Kept from 207 | The `network.rules` example and its list stay under the diagram. The "Verified install" note (`#install-verify`, its words pinned by the check) moves to the Install section; the other three notes are now the lanes' notes, links included |
| api section | `#api`, "What the model can call", in the menu as API: the 44 methods of `docs/api.md` in six groups (Files, Code and builds, Network, Agents, Plan and context, Extend itself), the sample step from the design, and a link to `docs/api.md` on GitHub |
| Models | One sentence: "Use Anthropic, or any OpenAI-compatible server such as Ollama, llama.cpp, vLLM or LM Studio. Switch with `/model`." |
| Style | Black and white in both themes, the same fonts, toggle and spacing; colour only in the theme swatches |
| Check | `website-check.py`: `api` in the menu; every `<code>` in `#api-methods` is a method of `docs/api.md`'s Methods table, each of its methods is shown once; every `api.NAME(` in a `<code>` or `<pre>` of `#api` (the sample step, the lead) is a method; `#api` links exactly `https://github.com/canmogol/jharness.dev/blob/master/docs/api.md` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | "How a step runs" shows the six lanes with their boxes, the no-code exit, the reviewer before the permission question, both stops (the reviewer's denial, your no), the allowed fork to the sandbox and the proxy, the next-step loop and the binary's box, as in the approved design. |
| AC-02 | At 390 px the lanes stack and nothing runs off the side; at 1280 px the diagram is one grid with its wires; both in light and dark, in black and white. |
| AC-03 | The api section lists every method of `docs/api.md` once, by group, with the sample step and a link to the reference; the menu links it. |
| AC-04 | `website-check.py` fails, naming the difference, when a listed name isn't a method, a method is missing or shown twice, a `<code>` or `<pre>` in `#api` calls an unknown method, the exact reference link is gone, or the menu lacks `#api`; its tests cover each case. |
| AC-05 | The Models section says the one sentence instead of the pills; the attestation words, `network.rules` example, CSP and size budget still pass the check. |
| AC-06 | `docs/testing/README.md` and `docs/testing/manual-checks.md` describe the new layout and check; the roadmap row is ticked. |

## Out of scope

- Publishing the site (D-236) and the browser checks in Firefox and Safari, which run on request (spec 207's manual check).
- Other sections of the page.

## Dependencies and assumptions

- The design canvas of 2026-12-20 is the reference for the layout and copy.
- `docs/api.md` is generated from `api.d.ts` (spec 065), so the check follows the api without another source.
- No new dependency; no decision: this is page content inside spec 207's choices (D-236).

## Open questions

- None.
