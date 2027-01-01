# Spec 133 — Browser view follows the conversation

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

The TUI scrolls with the model's reply; the browser view doesn't. It scrolled only when a new line was appended, so a reply streaming into its existing block stayed below the fold until the next step, and a reply that ended the turn was never brought into view. The page now stays pinned to the newest content while the reader is at the bottom, whatever changes its height, and stops following when the reader scrolls up. A **Jump to latest** button brings the reader back and resumes following.

## Roadmap items

- Browser view: follows the conversation as it streams while the reader is at the bottom; scrolling up stops it, Jump to latest resumes it (D-168, spec 133)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Watching or controlling a session in the browser, I see the reply as it streams, as in the terminal, and I can scroll back without being pulled down | User, 2026-12-10 ("The TUI scrolls with the model's response just fine, but the Web UI either waits and then jumps to the latest once the model's response is done. Or it doesn't go to the latest message at all and stays on the previous messages. The Web UI should follow the messages just like the TUI.") |

## Cause

| Symptom | Cause in `app.js` |
| --- | --- |
| Jumps only once the reply is done | `add()` scrolled when a node was appended; `model.delta` grows the existing reply through `setReply`, which renders Markdown in a later frame and never scrolled |
| Stays on the previous messages | A reply that ends the turn has no node after it, so nothing scrolled; and the scroll listener set `atBottom` off when the page grew between `add()`'s scroll and its scroll event, so the page stopped following for good |
| A tall diff or block below the fold | `add()` scrolled before the Markdown or diff was laid out |

## Behaviour

| Reader | Result |
| --- | --- |
| At the bottom (or within 40 px, coming down) | Follows: every change in the page's height (a streamed chunk, a Markdown re-render, a diff, thinking, the message box, a window resize) keeps the newest content in view |
| Scrolls up (wheel, touch, PageUp, ArrowUp, Home, Shift+Space, the scroll bar) | Stops following; the page stays where the reader put it while content arrives |
| Scrolled up when new content arrives | **Jump to latest** shows above the message box (above the window's bottom on a watch link) |
| Presses Jump to latest (click, or Tab and Enter or Space), presses End, or scrolls back to the bottom | Follows again; the button hides |
| Types in the message box or a field | The keys are the field's; following doesn't change |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | While following, the page stays at the bottom with the newest line in view as a reply streams, not only when it ends; one `ResizeObserver` on the conversation's column pins it after layout and before paint. |
| AC-02 | Scrolling up by wheel, touch, keys or the scroll bar stops following; the page then doesn't move while content arrives. |
| AC-03 | The page's own scrolls and content that grows never count as the reader scrolling up. |
| AC-04 | Coming back to the bottom, End, or Jump to latest resumes following. |
| AC-05 | Pinning scrolls instantly (`behavior: "auto"`), at most once a frame. |
| AC-06 | Jump to latest is a `<button>`, hidden until new content arrives out of view, reachable with Tab, styled from the theme's roles like the other controls, in every theme. |
| AC-07 | The same on the watch and control links, in a narrow window (860 px or less, the menu over the page) and a wide one with the resizable menu. The CSP doesn't change: no inline style or script, no `setAttribute`, no new dependency. |
| AC-08 | A replay line may give `deltaMs` (0 to 1000): the wait before each streamed line after the first, so a check can watch a reply arrive; a cancel ends the wait. Without it, replay is unchanged. |
| AC-09 | `ViewerFollowTest` and `ReplayProviderTest` cover AC-01 to AC-08 statically; `viewer-check.mjs` checks a live streamed reply in Chromium, Firefox and WebKit: following while it streams, a wheel and PageUp stopping it, the jump button and End resuming it. The user guide, manual checks, D-168, Q179 and the roadmap say so. |

## Who scrolled (mended 2026-12-31)

The page took its own moves for the reader's, or the reader's for its own, in several moments. They had one root: scroll events arrive later than the scroll, and say neither who scrolled nor from where. Instead of a rule for each moment there are now five states and the rules below. Being taken back while one reads is the worst that can happen; not being followed is mild, as the button shows. So where it is unknown who scrolled, the page doesn't follow.

| State | Meaning |
| --- | --- |
| `following` | The page stays at its end |
| `lastY` | The page's last known place. It is noted at once at each scroll of the page's own, and where the browser put a page that got shorter |
| `up` | What is known of the reader's way up. **no**; **asked:** a sign upwards came, but the page hasn't been seen higher since; **went:** it was seen higher, with a sign or without. A sign downwards and following again make it *no* |
| `pulled` | The page was pulled beyond its end, as Safari allows, and isn't at rest there yet |
| `tall` | The window's last known height |

| Who, and what | Then |
| --- | --- |
| **The page itself:** its height changes while it follows | It goes to its end, before the frame is painted. The observer tells of one element once a frame, so AC-05 needs nothing more |
| **The reader for sure:** a wheel, however far it goes sideways too, a key, or a finger that moved more than 8 px, upwards | Following stops at once and for good, whether the page moves or not: a scroll of the page's own may have undone the reader's before the page heard of it |
| The same downwards, with the end in sight; End; Jump to latest | Follows |
| The same where something else takes it: something around the target that still scrolls that way, such as a long message; the menu, the plugins and Settings, which keep it also with nothing to scroll; a field with its own use for the key; a wheel that goes sideways only, or with Shift; two fingers that change the size | Nothing. In the three panels the page doesn't move either, and whatever scrolls inside them, such as a process's output, keeps the wheel |
| A press on the page's scroll bar, with `up` *asked* | It counts as *went*: what comes is the reader's move, and the end is followed |
| **Unknown:** the page is a pixel or more higher than its last place | Following stops, except right at the end, where the browser puts a page that got shorter, and while it is `pulled` |
| Unknown: it is lower, by the reader or as lines came above | With `up` *no* it follows from 40 px before the end on, with *went* at the end only, with *asked* never: some browsers tell of a wheel first and scroll a frame or more later |
| Less than a pixel from its last place, such as the late event of a scroll of its own | Nothing. Steps under a pixel add up |
| A window that got taller has the end in sight | Follows, but not with `up` *asked*. A window that only got wider makes the page shorter and changes nothing |

| ID | Criterion |
| --- | --- |
| AC-10 | A way up by key, wheel, finger or scroll bar holds whatever its steps are, down to half a pixel on a screen with two for each of the page's, and also when nothing moves. Nothing takes the reader back |
| AC-11 | Coming back to the end by key, wheel, finger or scroll bar is followed again, also when a finger turns without leaving the screen |
| AC-12 | After Jump to latest and End the newest line is in view at each frame, also when each brings one |
| AC-13 | A page that gets shorter, a message box that grows and a window of another size don't end following; a sign that isn't for the page doesn't either, nor a tap that slips |
| AC-14 | `viewer-check.mjs --only follow` makes these moments happen in each run, in all three browsers |

What remains:

- A scroll bar gives no sign before it moves, so a drag of a few pixels in the very frame that brings a line is undone once; the next move of the mouse holds.
- A wheel that turns once may be lost, when a scroll of the page's own falls in the same moment. The page stops following but stays where it is: it can't tell whether the browser has yet to scroll, and would move the reader twice.
- A sign upwards that never moved the page, and then the scroll bar down to the end: where the bar lies over the page, as on macOS, the browser tells of no press, and the page isn't followed again by that alone. A wheel or key down there, End or the button bring it back.
- With Shift only WebKit on Linux moves the page up; the wheel gives no sign then, as elsewhere nothing moves, and the page stops following once it is seen higher.
- A wheel over the menu, the plugins or Settings that goes sideways more than twice as far as up or down is left alone, as it may be a trackpad's way back to the page before. In Firefox the page behind moves by its small part up or down.
- A page that got shorter while it wasn't followed isn't followed again by that alone.
- That a page comes back from beyond its end is known from reading the code alone; no browser under test can pull a page so.

## Out of scope

- Smooth scrolling while following (instant keeps up with fast streams and doesn't fight the reader).
- A count of unseen messages on the button.
- Keeping the reading position across a reload.
- The TUI, which already follows.

## Dependencies and assumptions

- The browser view's layout and menu (spec 115, D-150), the resizable menu (spec 130, D-164), the themes (spec 121).
- `ResizeObserver` in every supported browser (Chromium, Firefox, WebKit and Safari have it since 2020).

## Open questions

None.
