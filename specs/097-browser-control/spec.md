# Spec 097 — Control the session from the browser

Status: Done · Phase: After v0.1 · Created: 2026-12-06

## Summary

The web viewer was read-only (D-053, D-083). Now `/view` prints two links. The watch link only shows the session, so it can be shared. The control link also sends messages to the main agent, answers its questions, stops the running turn and switches the mode. It's the first of three steps toward a web UI equal to the TUI: the other commands come next (spec B), then remote access over Tailscale (spec C).

## Roadmap items

- Control the session from the browser on this computer (D-130)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I answer the agent's questions and send it messages from the browser, with a separate link I can share for watching | User, 2026-12-06 ("especially the two kinds of link"; "Do the Spec A") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/view` on a live terminal prints a watch link and a control link with different 256-bit tokens. The watch link serves the page read-only, as before. The control link serves it with a control footer, and loads its scripts and events with its own token. `jharness view` and a terminal without raw keys print the watch link only. |
| AC-02 | Control requests are `POST /control/send`, `/answer`, `/stop`, `/mode` and `GET /control/state`. Each needs the control token in `X-JHarness-Token`; the watch token, a token in the address, or none gets 403. A `POST` also needs the viewer's `Origin` (403 without it or with another) and `Content-Type: application/json` (415), at most 64 KiB (413), with the right fields (400). Without a control link, `/control/` is 404 and `POST` is 405. Nothing refused reaches the session. |
| AC-03 | A message from the browser goes to the main agent: it starts a turn, or is queued while one runs. An empty message, one over 100,000 characters or a slash command is refused with a message. The terminal prints `▸ from the browser: …`. |
| AC-04 | `GET /control/state` lists the waiting questions with a number, api, summary, kind, diff, reviewer reason, text and the answers they take (`y`, `a`, `n`; `y`, `n` for a command file or a plan). The browser's answer is taken whether the question is held or asked in the terminal now; the terminal prints `Answered in the browser: …`. A question already answered is refused (409). |
| AC-05 | Stop ends the running turn and drops queued messages, as Esc does; with no turn it's refused. Mode switches between `ask`, `accept-edits` and `plan`; `auto` is refused. |
| AC-06 | Each action logs `web.control` with `action` and `outcome`. D-130, Q141, notes on D-053 and D-083, the mission, the roadmap, the user guide and `/help` say so. |

## Out of scope

- Slash commands, subagent chats and `/follow` from the browser (spec B).
- Reaching the viewer from another machine except by SSH (spec C, Tailscale).
