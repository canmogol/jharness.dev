# Plan 211 — The website's step flow and api list

Spec: `spec.md` · Status: Done · Created: 2026-12-20

## Approach

- Rewrite `#security`'s diagram as `.steps`: one `.lane` per lane (name, cells, edges, note), lanes 2 to 6 inside `.binary`. Below 1000 px each lane is its own small grid and `.binary` draws the dotted box; from 1000 px `.lane` and `.binary` become `display: contents` and `.steps` is one grid with named columns (`name`, `loop`, `a`, `ab`, `b`, `bc`, `c`), so the decorative pieces (`.sep`, `.binary-box`, the loop's three pieces, `.fork`, `.join`) can span lanes.
- Decide follows `PermissionEngine.decide()`: the reviewer (column `a`) runs first, "passes" leads to the permission question (column `b`), "allowed" leads down to the fork; the reviewer's "denied" is a wire over the permission box into stops (column `c`), and your "no" a short arrow into the same box. Below 1000 px each of the two has its own stops box beside it.
- A cell is a flex column: its `::before` and `::after` are the wires in and out; from 1000 px they fill the row, so wires meet across rows. Arrowheads are CSS border triangles. The decorative pieces are `aria-hidden` and hidden below 1000 px; the loop's text there says "next step: back to the model".
- The api section is hand-written from `docs/api.md`'s Methods table in the design's groups; the check compares both ways.
- Move `#install-verify` to the Install section as "Verified install.", same words.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Static files and a lint script; nothing joins the binary | Yes |
| II Host owns side effects | No product change | Yes |
| III Untrusted | No isolate change; the page describes the existing limits | Yes |
| IV No shell | No product process; the check is a CI script | Yes |
| V Proxy | No product network change; the page still loads nothing from another host | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency added | Yes |
| X Tested | The check's new rules each have a case | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `website/index.html` (`#security`, `#api`, `#models`, `#install`, the menu), `website/style.css` |
| Check | `scripts/website-check.py` (`api_methods`, `api_problems`, `MENU`), `scripts/website-check-test.py` |
| Docs | `docs/testing/README.md`, `docs/testing/manual-checks.md`, `product/roadmap.md` |

## Checks

- [x] `python3 -I scripts/website-check-test.py && python3 -I scripts/website-check.py .`
- [x] `ruff check scripts/website-check.py scripts/website-check-test.py`
- [x] `python3 -I scripts/testing-docs-check-test.py && python3 -I scripts/testing-docs-check.py .`
- [x] Playwright Chromium, served locally: 390 and 1280 px, light and dark; no sideways overflow at 360, 768, 999, 1000, 1024 and 1440 px; no console error, no outside request
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| Wires drawn with CSS can come apart when a lane's text wraps | Rows grow with their content and the wires fill each cell's height, so they stay joined; checked at 1000 px, the narrowest grid width |
| Between 640 and 999 px the lanes are stacked, not drawn as one grid | Accepted: the grid needs about 950 px; the stacked lanes read the same |
| `docs/api.md` gains a method | The check fails until the page shows it, which is the point |
