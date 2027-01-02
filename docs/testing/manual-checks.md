# Manual checks: browsers and terminal sizes

Spec 053, D-086. Two scripts check what CI can't see cheaply: the web viewer in real browsers, and the TUI at real terminal sizes in tmux. They never run in CI (browsers add minutes to every run). Run them by hand:

- after any change to the web viewer (`src/web`, `assets/web`: page, scripts, styles, server);
- after any change to the terminal UI (`src/cli`: screen, status line, rendering);
- before each release, on Linux and on macOS (a release check, like the live model run).

Both take a built program, such as `bin/here/jharness`, and write what they saw under `work/`.

## Viewer in browsers

`scripts/viewer-check.mjs` records a session whose reply has Markdown (bold, a code block, a list, a table, a link), starts `jharness view` on it and opens the address in each browser. After the page says "live" it checks:

| Check | Fails on |
| --- | --- |
| The page loaded | `app.css` not applied, `app.js` or `markdown.js` not loaded |
| Clean console | A console error, a page error or a CSP violation |
| No refused requests | Any response of 400 or more, the favicon included; any failed request |
| Markdown | No `<strong>`, `<pre>`, list items, `<table>`, or `<a>` with an `https` address; raw `**` or fences left |
| Terminal | `jharness view` didn't print `session.started`, `turn.started`, `model.completed` and `turn.completed` |
| Themes (spec 121) | The page doesn't follow the recorded session's user theme (`body[data-theme=custom]`, background `#fafaf0`); picking Dracula in Settings doesn't give `#282a36` (Playwright browsers only) |
| Every theme (spec 198) | The Theme select's themes aren't the files in `assets/themes`; picking any one doesn't set `data-theme` to its name and the page's background, text and the code block's keyword color to the file's `background`, `text` and `keyword`; its text under 4.5:1 on the page's `--card` (Playwright browsers only) |
| Details (spec 126) | A step that reads a file and runs `git status` shows its step lines but none of its routine lines (allowed decisions, git's exit 0 and its config check's silent exit 1, `ok` api calls), or any red line, with Events at steps; Events at details (spec 176) doesn't show them all, or a reload forgets it (Playwright browsers only) |
| Syntax highlighting (spec 127) | `highlight.js` not loaded; the reply's `java` block has no keyword span in the user theme's `step` color (`#179299`, its fallback), or in Dracula's pink `#ff79c6` once picked |
| Menu width (spec 130) | Dragging the menu's edge with the mouse doesn't change its width, selects text, goes below 160 px or past half the window; a reload forgets the width; Left, Right, Home and End on the focused edge don't move it; a smaller window doesn't narrow it, or it doesn't grow back; a double-click doesn't give 280 px and forget it (Playwright browsers only) |
| Token (spec 186) | `t=` still in the address bar once the page is live; the reload not going through the token-less page (one 403 for `/` without `t`, then the page again with its token from the tab), not reaching "live", or leaving `t=` in the address bar (Playwright browsers only) |

Then (spec 176) it opens a copy of the first session's log with every `level` taken out, as a log from before levels, with its own `jharness view`:

| Check | Fails on |
| --- | --- |
| Events (spec 176) | View's Events select not `none, steps, details, all` or not at steps at first; the details or every-event checkbox still there; the Agent select not `main`, `jack (sub-1)`, `sub-2`, `sub-3`, `all`; at any of the four, with the Agent at main and at all, other lines on who finished (spec 269) than the two that the events added to the log give, or another red part than `jack (failed)`; a line without a level (the feed didn't stamp the old log); at any of the four a line shown whose level the choice doesn't include, or hidden whose level it does; event lines shown at anything but all; the choice not stored as `jharness.events`, or forgotten after a reload; no line of each level shown at its own level; a console error. It saves the page at none and details (Playwright browsers only). The agents check also wants the Agent select to be `main, sub-1, sub-2, all` |

Then (spec 139) it records a second session whose reply calls `api.todos` with a done, an in-progress and two pending items (one of about 180 characters), opens it with its own `jharness view` in a 1100 px window and checks, in Dracula and in Solarized Light:

| Check | Fails on |
| --- | --- |
| Todo list (spec 139) | No `▸ todos (1/4 done)` header; not four rows with the marks `✓ ▸ ☐ ☐` and their items' text; the long item not wrapping, or its wrapped lines not starting where its first line's text starts (right of the mark); the rows' text not lined up; the done row not in the dim color, or the in-progress and pending rows the same color or dim; the list hidden; a console error or CSP violation (Playwright browsers only) |

Then (spec 142) it opens the first session with another `jharness view` in a 1100 px window and checks:

| Check | Fails on |
| --- | --- |
| Font, size and line spacing (spec 142) | At the defaults, or after picking each Font, Size and Line spacing, the reply's paragraph doesn't compute the font family, size (13–21 px) and line height (1.3, 1.5, 1.75 times) named, or its code block isn't `ui-monospace` at 12.5/15 of the size with 1.3, 1.45 or 1.6; a reload forgets Georgia and Largest, or a stored `jharness.spacing` of `huge` doesn't give Normal; spec 174: in an 1800 px window Narrow, Normal, Wide and Full don't give the conversation and the message box a maximum of 760, 980, 1280 px and none (Full: the whole space beside the menu), or a reload forgets Wide; at Largest and Full the page overflows at 1100 px; at Largest in a 390 px window the page, header, menu (open) or jump button overflows; a console error or CSP violation. It saves the page at Small and Largest in Dracula and Solarized Light. The plugins check also measures the control link (header, message box, plugins pane) at Largest, 1200 and 390 px wide (Playwright browsers only) |

Since spec 146, Theme, Font, Size and Line spacing are in the Settings panel; every check that picks one opens the panel from the header's gear first. Then it opens the first session with another `jharness view` in a 1100 px window and checks:

| Check | Fails on |
| --- | --- |
| Settings panel (spec 146) | The menu holds Theme or Font, or lacks Agent or details; no single button named Settings; the gear doesn't open a modal dialog named Settings with focus on Theme; nine Tabs don't go round Font, Size, Line spacing, Reset to defaults, Reset widths, Close and back, or leave the panel; Shift+Tab from Close doesn't reach Reset widths (Text width is the fourth stop since spec 174); Esc, a backdrop click or Close doesn't close it, or focus doesn't return to the gear; a click inside closes it; Reset to defaults doesn't give terminal's theme, System, Medium, Normal and Normal width at once, removes more than the four keys (Events and the menu width stay) or shows no message; Reset widths doesn't give the menu 280 px and forget its width; a reload loses the defaults; at Largest in a 390 px window the panel doesn't fit, its box doesn't scroll, or the page overflows; a console error or CSP violation. It saves the panel in Dracula and Solarized Light and at 390 px (Playwright browsers only) |

Since spec 174 every menu section, View and Session included, and each plugin's section starts closed; every check that uses one opens it by its title first. Then it starts a live session in tmux (as below) whose reply does nothing, opens `/view`'s control link in a 1100 px window and checks:

| Check | Fails on |
| --- | --- |
| Menu sections (spec 174) | On first load: sections other than View, Session, Agents, Todos, Commands and Processes, any of them open, the menu showing more than their titles or any control, `jharness.sections` stored, or the header without `idle`; Tab from View's title not reaching Session's; Enter, Space and a click not opening View, Session and Agents, or not storing them; a click not closing Agents; a reload not keeping View and Session open; with all open at Largest in a 390 px window (menu over the page) the page, header or menu overflowing; Reset to defaults not closing all at once and after a reload, or leaving `jharness.sections`; the watch link showing more than View's title, showing `idle`, or View not opening; a console error or CSP violation. It saves the page (the header with its gear and the menu) closed and open in Dracula and Solarized Light (Playwright browsers only) |

Then (spec 131) it starts a live session in tmux, on a tmux server of its own, whose main agent starts a subagent that replies at once and a background one that waits on a question; it opens `/view`'s control link and checks the menu's Agents panel:

| Check | Fails on |
| --- | --- |
| Branch (spec 137) | The header doesn't end the workspace with `(viewcheck)` on the watch link, or with the live repository's branch on the control link; after an outside `git symbolic-ref` to `view-BROWSER` the header doesn't show it within 8 seconds |
| Agent cards (spec 131) | Not two cards; the waiting `sub-2` not first; a pill without its icon (`? waiting`, `✓ done`) or both pills one color; a second row other than `replay · 0 steps · 0s` on the finished card (a replayed reply without code is no step; spec 140: the replay session's model id first), or a model tooltip other than `model: replay`; no `started on replay:` lines in the log (spec 140); the long task not clamped to two lines with **more**, or **more** not showing it whole; no reply preview (`Found three notes in note.txt`) on the finished card or a current step on it; no `Asks: write c.txt …` on the waiting card; buttons other than Show and Stop (waiting) or Show and Close (finished); spec 148: Close not marking the finished card `closed` with only Show left (a later browser finds it closed already); the waiting card's clock not moving; a console error or CSP violation (Playwright browsers only) |
| Todos panel (spec 174) | Lists other than `main · no todo items` (open) and `sub-2 · no todo items` (closed); two items added to main with the **Add the item** button not giving `main · 0/2`; **Mark item 1 done** not giving `1/2`; icon buttons other than Remove item 1, Mark item 2 done, Remove item 2, a title unlike the name, a button not 1.4–2.2 times the text's height, or Remove in the same color as Mark; closing main and opening sub-2 not stored as `-todo:main` and `todo:sub-2`, or lost after a reload; the Agent filter on `sub-2` showing more than its list, or `all` not showing both; Remove item 2 and 1 not giving `main · no todo items` (after the screenshots `todo-panel-BROWSER-THEME-OS.png` in Dracula and Solarized Light) |
| Main filter (spec 141) | With the agent filter on `main`: no `[sub-1] started: …` line with `(Agent: sub-1 shows its steps)`, no `[sub-2] is waiting for you: …` line, or any other subagent line (its reply, steps, end); with `sub-1`, fewer than two of its lines |

Then (spec 263, `waits`) it starts a live session whose main agent ran eight subagents, the last one out of steps, and waits for `sub-9`, which asks something, and `sub-10`, and checks the control link:

| Check | Fails on |
| --- | --- |
| What main waits for | A row other than `⧗ main waits for 2 subagents: sub-9 (…, waits for you) · sub-10 (…)` between the question and the message box; its seconds not going on; a header without `waiting for 2 subagents`, or that says it twice; at 390 px more than one line, or a row wider than the window; in the last browser, after Stop on `sub-10`, a row without `it waits for you`, or **Show** not setting the Agent filter |
| The filter of the cards | Buttons other than `All 10`, `Active 2`, `Done 7`, `Failed 1`; a click that sets the running card's clock back; Failed not showing `sub-8` and the asking `sub-9`; the choice lost after a reload; a search for `PART 3` in Done not showing `sub-3`; no `No subagent found`; Reset to defaults not showing all again; a console error or CSP violation. It saves the page in Dracula, Solarized Light and at a phone's width (`waits-BROWSER-….png`) (Playwright browsers only) |

Then (spec 261, `note`) it opens both links of a live session in one browser. It fails on:

- a line, label, tooltip or hidden sentence other than the link's own; a button that isn't 24 px, isn't named `Close this line` or doesn't stand at the line's end at 390, 860 or 1100 px;
- a line that stays after Enter or a click, comes back after a reload, or closes on the other link too; an open second page that doesn't follow;
- a focus that isn't right behind the line, a Tab that goes into the conversation or scrolls it, or a message box, menu or header that moved;
- with a long path and the largest text, a header over half of a window of 320x600, 390x700, 600x400 or 860x600, or the label, the state (`live`), the folder's name, the branch or `not trusted` not in sight, or a screen reader that gets the cut path; a path with a Hebrew name cut at a width where the whole fits in two lines; `ended` looks for the same while the session lives and after its end (`disconnected`);
- a label that isn't whole inside the header at 390 px and the largest text;
- **Reset to defaults** not bringing both lines back; an odd stored value taken for closed; a button that doesn't work without `localStorage`; a console error or CSP violation.

It saves both pages, and one at a phone's width (`note-BROWSER-….png`) (Playwright browsers only).

Then (spec 263, `ended`) it starts a session for each browser whose main agent waits for a subagent. While the page's state polls fail, and after the session has ended with the page open, it fails on a row or a word in the header that still says what main does, on a card's clock that goes on, and on a good poll that doesn't bring them back.

Then (spec 196, `target`) it starts a live session whose main agent starts the custom agent `adversarial-reviewer` (from the home's `.jharness/agents/`) as `sub-1` and a default subagent as `sub-2`, and checks the control link's message box:

| Check | Fails on |
| --- | --- |
| Message target (spec 196) | The To select hidden or not `main`, `adversarial-reviewer (sub-1)`, `sub-2` with the values `main`, `sub-1`, `sub-2`; the View's Agent select not naming them the same, with `all` last; with each picked, a placeholder other than `Message adversarial-reviewer (sub-1) (⌘+Enter sends)`, `Message sub-2 (…)` or `Message the main agent (…)` (Ctrl+Enter off a Mac); a console error or CSP violation. It saves the box in Dracula and Solarized Light (`target-BROWSER-THEME-OS.png`) (Playwright browsers only) |

Then (spec 128) it starts a live session with the example plugin (`examples/.jharness/plugins/changes`), whose agent changes `a.txt` in `auto` mode, and checks the control link's plugins pane:

| Check | Fails on |
| --- | --- |
| Plugins pane (spec 128) | The pane hidden; the section open at first, or closed again by a reload after it was opened (spec 174); the section's name, `on` pill, `… · 1 file changed` line, `a.txt` row in the accent tone or `git` call missing; buttons other than Review changes, Refresh and Turn off; a plugin step in the conversation; **Review changes** not filling the message box, or sending it, or the terminal not noting it; the header button not closing and opening the pane; **Reload plugins** not reaching the terminal (`from the browser: /plugins reload: nothing changed`) or losing the section (spec 175); a 120 px drag of its left edge not giving 400 px, ArrowLeft not 416 px, or a reload forgetting it; **Turn off** not giving the `off` pill (in the last browser, as the browsers share the session); a console error or CSP violation (Playwright browsers only) |

Then (spec 179, `plugins-empty`) it starts a session with no plugin for each browser and checks the control link:

| Check | Fails on |
| --- | --- |
| Plugins pane with no plugin (spec 179) | No **Reload plugins**, the pane or the header's Plugins button hidden, a line other than `No plugins loaded. Add one to .jharness/plugins/ or ~/.jharness/plugins/, then reload.`, a plugin section, or the page not fitting; after the example plugin is copied into the home and Reload plugins is clicked: no `changes` section, the line still there, Reload gone, or the terminal not showing `from the browser:   new plugin changes (user), loaded`; a console error or CSP violation (the style Playwright's element screenshots add is left out). It saves the empty pane in Dracula and Solarized Light (`plugins-empty-BROWSER-THEME-OS.png`) |

Then (spec 226, `stop`) it starts a session for each browser, sends a message while a reply streams and presses Stop on the control link: it fails if the reply goes on, or the queued message's reply doesn't come next.

Then (spec 133) it starts another live session for each browser, whose replay streams long replies a line every 25 ms (`"deltaMs": 25`), opens `/view`'s control link in a 1100 px window (menu beside the page) and its watch link in an 800 px one (menu open over the page), sends three messages from the control link and checks:

| Check | Fails on |
| --- | --- |
| Follows (spec 133) | Fewer than 5 samples while a reply streams, or any sample (taken once the frame is drawn) not at the bottom with the reply's newest line in view, on either link; the page not moving down while it streams; the menu, the plugins pane or the message box moving meanwhile, by a fraction of a pixel too; the jump button showing while following |
| Stops and resumes (spec 133) | After a wheel up (control) or PageUp (watch) while the reply grows: the page still at the bottom, or moving, or no **Jump to latest** in view; after Tab to it and Enter (control) or End (watch): not following again, or the button still showing; a console error or CSP violation |
| The moments between two frames (spec 133) | With content that grows in each frame: a step up of 1, 2, 12, 21 or 38 px after PageUp, right after a scroll of the page's own, and the page back at the bottom; after End or the button the page behind in more than 3 of 30 frames; a page that got shorter not followed any more; a way up by PageUp, ArrowUp, Home, Shift+Space, wheel, finger or scroll bar that doesn't hold, or a way back down that isn't followed; a wheel in something that scrolls by itself, in something that keeps it as the menu does, or in Settings, a tap that slips, or two fingers that change the size ending it; PageUp on a check box that doesn't hold; a wheel or PageUp that doesn't hold when a scroll of the page's own undid its move; ten wheels of half a pixel, or four of a pixel 700 ms apart, that don't hold (the watch link has a scale of 2); a wheel in Settings, the menu or the plugins that scrolls the page, or ends following; a line above or a taller window between a wheel and its scroll, a line above after 20 px up by the scroll bar, or a wider window, that takes the reader back; a wheel up, down or sideways that doesn't scroll a process's output of 80 long lines in the menu, or scrolls something else, and one that doesn't scroll Settings in a low window; slanted wheels (4 of 12, -10; 3 of 60, -50; 1 of 130, -120) while a reply grows that don't hold over the page, or end following over the menu; the scroll bar down to the end not followed after a wheel that moved nothing; a small way up and a taller window with the end in sight but not followed; the end out of sight after the message box or the window changed its size |

It saves a full-page screenshot per browser (`work/viewer-check/viewer-BROWSER-OS.png`), the page in SynthWave '84, Poimandres, GitHub Light and Gruvbox Material Light (`theme-BROWSER-THEME-OS.png`), the menu in Dracula and Solarized Light (`agents-BROWSER-THEME-OS.png`), the todo list in both (`todos-BROWSER-THEME-OS.png`), the plugins pane in both (`plugins-BROWSER-THEME-OS.png`), the Settings panel in both and at 390 px (`settings-BROWSER-THEME-OS.png`, `settings-BROWSER-phone-OS.png`) and the jump button in both (`follow-BROWSER-THEME-OS.png`), and the menu closed and open in both (`menu-BROWSER-STATE-THEME-OS.png`), and exits 1 if any check fails. The menu, the cards, the pane and the follow check need tmux.
Then (spec 145) it starts a live session with a stand-in `whisper-cli` on `PATH` (it writes as many words, from a fixed list, as the audio lasts) and a model file of the right size, opens `/view`'s control link with a fake microphone (chromium plays a WAV of tone bursts with 1.2 s pauses through `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture`; firefox its own tone through `media.navigator.streams.fake`) and checks:

| Check | Fails on |
| --- | --- |
| Key field (spec 145) | The field in the menu, or not in Settings' Dictation section (spec 174); with the panel open and focus taken off the field after the click (as Safari and WebKit on macOS leave it): Ctrl+Enter, Ctrl+A, Ctrl+V, Ctrl+E, Ctrl+K, D, Shift+X, Ctrl+Up or Alt+Enter taken as the dictation key, or taken without a red reason; Alt+Shift+K not taken or not stored as `jharness.dictationKey`; Esc in the field closing the panel or not keeping Alt+Shift+K; after **Default**, Reset to defaults not removing a taken key or the field and the microphone button not showing the default (spec 174) |
| Dictation (spec 145) | The microphone button without `Dictate (KEY)` as its name; no draft in the strip within 12 s of a click; the button not red with its time (`0:04`) or not named `Stop dictating` while recording; the draft not dimmed; in chromium, no final text at a pause within 12 s; a second click not inserting the text at the cursor (`before … after`); anything sent (a prompt in the page, a message in the terminal); Esc leaving the strip or changing the message box; the held key showing no live text or its release not inserting the text; a console error or CSP violation. Playwright's WebKit has no fake microphone: when the strip says recording can't start, the audio part is skipped and noted (Playwright browsers only) |

It saves a full-page screenshot per browser (`work/viewer-check/viewer-BROWSER-OS.png`), the page in SynthWave '84, Poimandres, GitHub Light and Gruvbox Material Light (`theme-BROWSER-THEME-OS.png`), the menu in Dracula and Solarized Light (`agents-BROWSER-THEME-OS.png`), the todo list in both (`todos-BROWSER-THEME-OS.png`), the plugins pane in both (`plugins-BROWSER-THEME-OS.png`) and the jump button in both (`follow-BROWSER-THEME-OS.png`), the message box with live text in both (`dictation-chromium-THEME-OS.png`), and exits 1 if any check fails. The cards, the pane and the follow check need tmux.

### Setup

Playwright is not part of the build or CI; install it once per machine. It needs Node 20 or newer (Ubuntu 24.04's own `nodejs` is 18: use NodeSource or nvm), and `npm install -g` needs a prefix you can write without sudo:

```bash
npm config set prefix ~/.local     # once, if npm's global folder is root's
npm install -g playwright
npx playwright install chromium firefox webkit
sudo "$(command -v npx)" playwright install-deps   # Linux: the browsers' system libraries
```

Without Playwright the script says how to install it and exits 2.

For the real Safari (macOS): Safari > Settings > Advanced > "Show features for web developers", then Develop > "Allow Remote Automation", and `safaridriver --enable` once. WebDriver has no console or network log, so for Safari it checks the page, the Markdown and CSP violations the page saw after loading.

The script starts its own `safaridriver` on a free port and stops it after. Safari's automation can time out when the driver starts from a shell outside the desktop session (an SSH login, say). Then run one in the logged-in desktop session and point the script at it with `--safaridriver-url` (spec 199):

1. In a Terminal of the desktop session of the user Safari runs as: `safaridriver -p 4444`, and keep it running.
2. Run the script with `--browsers safari --safaridriver-url http://127.0.0.1:4444`.

With the option it neither starts nor stops a driver. If nothing answers there, Safari's check fails with how to start one. A `safaridriver` runs one session at a time, so run one Safari check against it at a time.

### Run

```bash
node scripts/viewer-check.mjs bin/here/jharness                                  # Linux: chromium, firefox, webkit
node scripts/viewer-check.mjs bin/here/jharness --browsers webkit,chromium,safari # macOS
node scripts/viewer-check.mjs bin/here/jharness --browsers safari --safaridriver-url http://127.0.0.1:4444 # a running safaridriver
node scripts/viewer-check.mjs bin/here/jharness --only dictation                 # one check (viewer, todos, text, settings, menu, agents, target, plugins, plugins-empty, follow, stop, dictation, events)
```

### Dictation with a real microphone (spec 145)

The script's microphone is fake and its `whisper-cli` a stand-in. Before a release, and after changes to dictation, check by hand on macOS and on Linux, with whisper.cpp installed and `jharness models pull whisper-base-en` done:

1. Start `jharness` in a project, type `/view` and open the control link in Chrome, Firefox and Safari (macOS); allow the microphone when asked.
2. Click the microphone button and read a few sentences with a pause between them. The strip shows dimmed words within about 3 seconds, and the text up to each pause turns to the normal color and stays.
3. Click again: the whole text lands in the message box at the cursor, edited by nothing and not sent. Send it yourself.
4. Hold the dictation key (Ctrl+Shift+Space; Alt+Space on Linux) while speaking and let go: the same. Then tap it, speak, and tap again.
5. Start once more and press Esc: the strip goes and the message box is unchanged.
6. Deny the microphone in the site settings and click the button: the strip says how to allow it. Rename `whisper-cli` away from `PATH` for a moment: the strip names the install command.
7. Speak for a minute without pausing: drafts keep coming, and after about 25 seconds part of the text settles.
8. Through Tailscale Serve (`https://`, D-133), on a phone: the button records; on a plain `http://` address other than `127.0.0.1` the strip says a secure page is needed.

### Terminal dictation with a real microphone (spec 147)

The TUI tests use a fake recorder and canned text, and the build machines have no microphone. Before a release, and after changes to dictation, check by hand in a terminal on macOS (Terminal or iTerm2) and on Linux (GNOME Terminal or similar, and once inside tmux), with whisper.cpp installed and `jharness models pull whisper-base-en` done:

1. Start `jharness`, type a few words, press Ctrl+G and read a few sentences with a pause between them. Under `● recording · …` dimmed words show within about 3 seconds, and the text up to each pause turns to the normal color and stays; the prompt still takes typing.
2. Press Ctrl+G: `⠹ transcribing` shows briefly, then the whole text lands in the prompt at the cursor, after the typed words, not sent; the rows under the line are gone. Send it yourself.
3. Start again, speak, resize the window narrower and shorter, then wider: the rows follow the width; one row under 16 rows, none under 8. Press Esc: the rows go and the prompt is as it was.
4. Speak for a minute without pausing: drafts keep coming, and after about 25 seconds part of the text settles.
5. Set `{"ui": {"dictationKey": "Ctrl+T"}}` in `~/.jharness/settings.json` and restart: `/help` and the recording line name Ctrl+T, Ctrl+T dictates, Ctrl+G only beeps and keeps the typed text. Set `"Ctrl+C"`: the start says it can't be used, lists the allowed keys, and Ctrl+G dictates.
6. On macOS, with the terminal's microphone access off (System Settings → Privacy & Security → Microphone): the stop says only silence was recorded and where to allow it.

## Terminal sizes

`scripts/tui-tmux-check.py` complements `scripts/tui-pty-check.py` (which CI runs). For each size (default `80x24,120x40,50x16`) it starts the TUI in a detached tmux session with a recorded Markdown reply, then:

1. answers the trust question, checks that the screen was cleared with the banner and session log on top (spec 078) and that the prompt starts on the row above the status line, and sends a prompt;
2. checks the reply's styles in `capture-pane -e`: bold, a coloured code line, no raw `**`;
3. checks that the status line is the last row and appears once;
4. resizes the window larger, then smaller, and checks the status line again;
5. sends Ctrl-D and checks that JHarness exited 0.

At the first size it also checks the branch (spec 137): in a git repository on `master` the status line ends with `ws-branch (master)`, then `(agent-branch)` after the agent's `git switch` and `(outside)` within 6 seconds after a `git switch` run outside JHarness.

At the first size it also checks the instruction files (spec 144): in an untrusted workspace with `AGENTS.md` and `JHARNESS.md`, `/context` shows `Instructions: AGENTS.md, JHARNESS.md`.

At the first size it also checks a named subagent (spec 152): with a custom agent `tester` in a temporary home, `/a-tester Hi` shows `▸ [tester] started in the background: Hi (/follow sub-1 to watch)` and `▸ [tester] done after 0 steps (/agents sub-1 shows its events)`; `/switch tester` shows `Talking to tester (sub-1).`, `Its last reply ended with: …ll me what to run: both parts, or only the backend.` (cut from the left to fit 80 columns), the prompt `tester (sub-1)> ` and `tester` in the status line.

At the first size it also checks the row of waiting questions (spec 068) and the waiting line (spec 110): against `test/llm/servers/slow_model_server.py`, a fake model server that waits 6 seconds, the line `⠹ sonnet is thinking · 2s · Esc stops` shows above the status line and animates, the prompt takes typing meanwhile, and the line is gone after the reply. It also checks that a thin line stays under the sent message once the reply comes (spec 112), and that only the prompt's own line shows under it while the model thinks.

It also presses Ctrl+G for dictation (spec 111), with `ui.dictationKey` set to `Ctrl+C`: the start must say that key can't be used and that Ctrl+G is used (spec 147); with no `whisper-cli` on `PATH` Ctrl+G must say so; with a stand-in `whisper-cli` and a model file of the right size it must record, or say why it can't (no microphone on a build machine), and the prompt must still take typing. A real dictation needs a microphone, whisper.cpp and `jharness models pull whisper-base-en`: press Ctrl+G, say a sentence, press Ctrl+G, and check the text lands in the prompt unsent. A second session with `ui.dictationKey` `Ctrl+T` checks that Ctrl+G no longer dictates and keeps the typed text, that Ctrl+T reaches dictation (the `whisper-cli` line), and that `/help` lists `Ctrl+T          dictate`. The live text needs a recorder, so it is covered by `TuiDictationTest` and the by-hand check above.

It also checks the main view (spec 141): a replayed foreground `sub-1` sleeps a step, then writes `a.txt`; the main view shows `▸ [sub-1] started: write a.txt (/follow sub-1 to watch)` and none of its step lines; `/follow sub-1`, typed during the main turn, shows `[sub-1] step 2: ok` and its diff `+from sub-1`. In the next turn an unfollowed `sub-2` writes `b.txt`: its start line shows, its steps, diff and end don't, and `/agents sub-2` lists its `loop.result` and `file.changed`.

It also checks `/reviewer` (spec 143): against a fake System One server, the first write's review answers in 0.1 s and the second's takes longer than `timeoutMs` (1500). After the timeout's line and both answers `/reviewer` shows the server's URL, `timeoutMs 1500 · onError ask`, `Reviews: 2 (1 allowed, 0 asked, 0 refused) · 1 failed`, the times, `Last failure: writeFile: no answer within 1500 ms`, the hint `1 of 2 reviews timed out (1.5 s)` and the `jharness log` line, on the screen or in the scrollback.

At each size it checks model errors (spec 171), against `test/llm/servers/failing_model_server.py`, a fake model server whose `/bad/` answers HTTP 502, `/wait/` HTTP 502 with `retry-after: 4`, `/slow/` nothing for 60 s and `/good/` a short reply:

1. The retries of a 502 show as one line above the status line, `⠹ flaky … (HTTP 502) · retry 2 of 5 in 4s · Esc stops` (with the server and `isn't answering properly` from 120 columns, and `retry 2/5` at 50, where `Esc stops` still shows whole), counting down; the prompt takes typing meanwhile; no `trying again in` line goes into the conversation.
2. `/model good` during the retry wait prints `Switched to good; trying again with it.` and the good model's reply follows.
3. During a turn on the slow profile, `/model down` prints `/model down will apply when this turn ends; Esc stops the turn now.`; Esc prints `Stopped while waiting for slow to answer. Now using down.` and `Your message is kept: ↑ brings it back, Enter sends it again.`, and never `[interrupted]`.
4. On the down profile the retries run out: `✗ down at 127.0.0.1:PORT isn't answering properly (HTTP 502), after 3 attempts. Check the server, or switch with /model NAME.`; ↑ brings `Fail now.` back into the prompt.

It also checks the checks (spec 164, `--only checks`): with a slow `afterEdit` check (a 4 s `sleep` tool) and a failing `beforeDone` one in a temporary home, a write shows `▸ check slow check: running`; meanwhile `/checks` answers at once (`slow check (*.txt) · not run yet`) and the prompt takes typing; then `▸ check slow check: passed (…)`, `▸ check bad ref: failed (exit …)` and `▸ checks still fail: bad ref`; `/checks off` says `Checks are off for this session`.

At the first size it checks a notice during a reply (spec 226, `--only beside-reply`), against the same server's `/words/`, a slow reply cut inside words: `/mode plan` typed meanwhile prints on a line of its own, and the reply's lines stay whole and in order.

At each size it checks event levels and `/follow all` (spec 176), with a replay whose main agent starts a background `sub-1` and works 8 s:

1. `/events` prints `Events: steps (none, steps, details, all).`; Tab after `/events ` offers the four; Tab after `/follow ` offers `main` and `all`.
2. `/follow all`, typed during the turn, prints `Following all agents: …`; `[sub-1] step 1: ok`, `[sub-1] Sub says hi.` and `[sub-1] All done.` show tagged and `Main done.` untagged; text typed meanwhile stays in the prompt, and the status line stays the last row.
3. Esc prints `Stopped following all agents; back to the main view`; after `/events details` the next turn shows `▸ api readFile`.

Then it checks the plugin rows (spec 128) at 80x24, 120x40, 50x16 and 50x9, with two plugins in a temporary home: both rows (`alpha · alpha ready`) right between the prompt and the status line, one `+2 more · /plugins` row at 50x16, none at 50x9; the rows change after a turn while the prompt keeps working; `/plugins alpha ask` puts `Summarize the notes` in the input and sends nothing.

Then, at each size, it checks a plugin added while JHarness runs (spec 175): in a trusted, empty project it copies `examples/.jharness/plugins/changes` into `.jharness/plugins/`; `/plugins changes` and `/extensions plugins` show `New plugin changes (project) added after start, not loaded yet; /plugins reload loads it.` (never `No plugin changes.`), `/plugins reload` shows `new plugin changes (project), loaded`, the row `changes · no git · 0 files changed` sits right between the prompt and the status line, and `/plugins` ends with `1 plugin runs now: changes.`

Then, at each size, it checks `/hook-from-rule` (spec 167) with a recorded reply: in a project whose `AGENTS.md` has `- Never edit package-lock.json by hand.`, `/hook-from-rule` lists it as rule 1 (and not `Use clear names.`), `/hook-from-rule 1` shows `Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox.` and `It would be saved to ~/.jharness/hooks/no-lock-edits.js`, the `[y] yes  [n] no:` question takes the prompt, `y` prints `Saved … restart jharness to use it.` and writes the file, `/extensions hooks` names it for a restart, and the status line stays on the last row.

Each screen is saved with its escape codes (`work/tui-check/tui-WxH-*.ansi`; `cat` one to see it) and as text. It needs `tmux` (`apt install tmux`, `brew install tmux`).

```bash
scripts/tui-tmux-check.py bin/here/jharness
scripts/tui-tmux-check.py bin/here/jharness --sizes 100x30,60x20
scripts/tui-tmux-check.py bin/here/jharness --only plugins --repeat 30
scripts/tui-tmux-check.py bin/here/jharness --only model-errors
scripts/tui-tmux-check.py bin/here/jharness --only events
```

`--only` runs just the named checks (comma-separated: `tui`, `waiting`, `subagent`, `waiting-line`, `dictation`, `dictation-key`, `plugins`, `plugin-reload`, `branch`, `reviewer`, `instructions`, `named-agent`, `model-errors`, `hook-from-rule`, `events`); `--repeat N` runs them N times and ends with `K of N runs failed`. For a timing problem, run it with the CPU busy (spec 151: four `while :; do :; done` loops, or `stress-ng --cpu 4`), and stop the load afterwards.

## The website in browsers

Spec 207, D-236; spec 219, D-254. The jharness.dev page in `website/` has no build: serve the folder (`python3 -m http.server --directory website`), since `404.html` and the Copy buttons need a real address. CI's `website check` keeps its facts, links, CSP, preview tags and size in step; it can't see the layout. Check the page by hand after any change under `website/` and before each release, never in CI:

1. Open it in Chrome, Firefox and Safari (or Playwright's Chromium, Firefox and WebKit), with the system set to light and then to dark.
2. At 360, 768 and 1440 px wide: nothing runs off the side; "How a step runs" stacks its lanes below 1000 px and from 1000 px draws them as one diagram whose wires meet (the loop, the fork to the sandbox and the proxy, the binary's dotted box); below 900 px the menu is its own row with GitHub and the toggle on the first, and under 640 px the header scrolls away; at 1440 px no install command is cut off; the themes leave no empty cell and no cut name; on a phone every link and button outside running text is at least 44 px tall.
3. The first paint is in the system's theme; the sun or moon button switches it, its label says which way, and a reload keeps the choice. Each menu link scrolls to its section (instantly with reduced motion on). Copy says "Copied" and the clipboard holds the README's install command; each Install block's Copy holds its commands without the comment line. `/404.html` shows the not-found page in the same theme. Play each demo video and drag its scrubber to the middle: it seeks, also from a server that ignores Range requests (`python3 -m http.server` does, like the host), since `site.js` plays it from a fetched `blob:`.
4. Tab through the page: every link and button shows its focus.
5. The browser's console has no error, and its network panel shows no request to another host.
6. The two other pages, `/message-flow` and `/how-its-built` (spec 266, D-319), the same way at 360, 768 and 1280 px. Python's server needs the ending `.html`. On the message flow the network panel shows `message-flow.json` only once a step is opened or a scenario picked; open all steps of each scenario, filter them, and open `/message-flow.html#letgo`. Without JavaScript both can be read. On the other, the stations have numbers, and arrows from one to the next.

## The message flow of the website

Spec 266, D-319. The page "JHarness message flow" shows a recording of a release, made on Linux with tmux, Maven and Java 21 or later; no real model is asked.

1. `python3 scripts/website-flow/record.py jharness-linux-amd64/jharness vX.Y.Z`, with the program from the release. It runs eleven scenarios in `work/website-flow`, and one more with a build of the tag that writes down the messages on the pipes; about three minutes. Where `pipe-log.patch` no longer fits the source, mend it.
2. `python3 scripts/website-flow/build.py --list` writes `website/message-flow.json` and the page's steps, and lists them. It stops when something private is left. That search knows the usual spellings of homes, names, addresses, keys and tokens, and no others: look through the new lines of the JSON too.
3. Read the list, and the page's own sentences, against the release notes: each has to be true for this version.
4. `python3 -I scripts/website-check.py`, then the browser check above.

## The demo videos

Spec 208, D-237, D-238. The two videos on jharness.dev (`website/media/demo-tui.*` and `demo-web.*`) show the same task in the terminal UI and in the Web UI. Remake them on request and before a release whose UI changed, never in CI: a take calls Claude and costs money.

1. Have JHarness (or a build of it as `JHARNESS`), ffmpeg, ttyd, tmux, Node and Playwright with Chromium (see [Setup](#setup)). VHS is downloaded once by `scripts/demo/tools.sh`, pinned by SHA-256; nothing else is downloaded.
2. Put the key in the shell's environment only, and run:

   ```
   ANTHROPIC_API_KEY=… scripts/demo/make.sh            # both takes
   ANTHROPIC_API_KEY=… scripts/demo/make.sh web        # one take
   ```

   Each take starts from a fresh copy of `scripts/demo/project/` in `/tmp/jharness-demo/shop` with a fresh `HOME`, which `clean-env.sh` also passes to JHarness as `--home` (the binary ignores `HOME`), so a take never touches your own `~/.jharness`; scratch files go to `~/.cache/jharness-demo/`.
3. A take whose end check fails (the question answered yes, the test passing, the file back after the undo, no stray tool markup, no key in the log) is thrown away and tried again, at most 3 times. The output names each reason and each take's cost.
4. Watch both videos before committing them: the question, the passing test, the diff and the undo show and read well, and nothing private is on screen. Then `python3 -I scripts/website-check.py .` and the browser check above.

| Setting | Default | What it changes |
| --- | --- | --- |
| `DEMO_MODEL` | `claude-opus-5-5` (D-241) | The model. `claude-sonnet-5-5` also works once its stray `<invoke name="js">` markup is handled (roadmap); until then its takes fail the end check |
| `DEMO_PRICE` | known for Sonnet 5.5 and Opus 5.5 | The price `jharness usage` reports the cost with |
| `DEMO_CRF` | `40,30` | VP9 and H.264 quality; raise it when `make.sh` says a take is over 1.5 MB |
| `DEMO_FPS` | `15` | Frames per second of the output |
| `DEMO_POSTER_QUALITY` | `70` | The WebP poster; lower it when a poster is over 60 KB |

Cost: about $0.01 to $0.07 a take, depending on the model and the steps it takes; with Opus 5.5 the two kept takes cost $0.07 and $0.02 (2026-12-18). A full run with retries stays well under a dollar.

## Ubuntu's npm through the proxy

Spec 185, D-221. Ubuntu's and Debian's own npm 9 never sends its proxy URL's credentials; on Linux the sandbox's bridge adds them. `test/process/bridge.test.ts` sends what Ubuntu 24.04's npm 9.2.0 sent, byte for byte, and `test/process/network.test.ts` runs the npm that is installed. CI's npm comes from nodejs.org and sends the credentials, so on Linux CI runs the npm tests again with Ubuntu 24.04's npm 9.2.0. To run the same by hand on Linux x86-64 or arm64:

```
scripts/npm9-proxy-check.sh ~/jh-npm9        # a folder outside /tmp
```

## Results

Record notable runs here: date, version, machine, result. Those before 25 December 2026 are the Java version's.

| Date | Version | Machine | Viewer | TUI sizes |
| --- | --- | --- | --- | --- |
| 2026-11-25 | 0.1.0-SNAPSHOT (spec 053) | macOS 14.3 arm64 | Chromium 159 and Firefox 159 pass; Playwright's WebKit for macOS 14 crashes on start (Bus error), use Safari; Safari needs Allow Remote Automation | 120x40 passes; shrinking below the prompt's row puts the prompt on the status line (80x24 → 60x18, 50x16 → 40x12) |
| 2026-11-25 | 0.1.0-SNAPSHOT (spec 053) | Linux x86-64 | Browsers need their system libraries (`playwright install-deps`, sudo); the terminal check passes | Same resize finding as macOS |
| 2026-11-25 | 0.1.0-SNAPSHOT (spec 054) | macOS 14.3 arm64 | Not run: the viewer didn't change | 120x40 passes; the resize finding is unchanged |
| 2026-11-25 | 0.1.0-SNAPSHOT (spec 054) | Linux x86-64 | Not run: the viewer didn't change | Same as macOS |
| 2026-11-26 | 0.1.0-SNAPSHOT (spec 055) | macOS 14.3 arm64 | Not run: the viewer didn't change | 120x40 passes; the resize finding is unchanged. Typing during a turn, the queue, Esc, `/answer main`, a waiting command and `/exit` during a turn pass in tmux |
| 2026-11-26 | 0.1.0-SNAPSHOT (spec 055) | Linux x86-64 | Not run: the viewer didn't change | Same as macOS |
| 2026-11-26 | 0.1.0-SNAPSHOT (spec 058) | macOS 14.3 arm64 | Not run: the viewer didn't change | 80x24, 120x40 and 50x16 pass, resizes included: the resize finding is fixed. The prompt starts at the bottom |
| 2026-11-26 | 0.1.0-SNAPSHOT (spec 058) | Linux x86-64 | Not run: the viewer didn't change | Same as macOS |
| 2026-11-26 | 0.1.0-SNAPSHOT (spec 067) | macOS 14.3 arm64 | Chromium 159 and Safari 17.3.1 pass (Allow Remote Automation on); Playwright's WebKit still crashes on start, as on 2026-11-25 | 80x24, 120x40 and 50x16 pass with the line above the input |
| 2026-11-26 | 0.1.0-SNAPSHOT (spec 067) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, after `playwright install-deps`. WebKit first reported a refused inline stylesheet: Playwright's screenshot injects a `<style>` that the viewer's CSP blocks, so the check now judges the page before the screenshot | Same as macOS |
| 2026-12-01 | 0.1.0-SNAPSHOT (spec 068) | macOS 27.2.1 arm64 | Chromium 159 passes. Safari wasn't checked: the macOS update turned off Allow Remote Automation. Playwright's WebKit 27.2 now times out on start instead of crashing | 80x24, 120x40 and 50x16 pass with the numbered code block lines and `/copy`; the row of waiting questions passes at 80x24 |
| 2026-12-01 | 0.1.0-SNAPSHOT (spec 068) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass | Same as macOS |
| 2026-12-01 | 0.1.0-SNAPSHOT (spec 069) | macOS 27.2.1 arm64 | Not run: no viewer change | 80x24, 120x40 and 50x16 pass with Shift+Tab cycling ask, accept-edits and plan; the row of waiting questions passes |
| 2026-12-01 | 0.1.0-SNAPSHOT (spec 069) | Linux x86-64 | Not run: no viewer change | Same as macOS |
| 2026-12-02 | 0.1.0-SNAPSHOT (spec 078) | macOS 27.2.1 arm64 | Not run: no viewer change | 80x24, 120x40 and 50x16 pass on a cleared screen with the banner and session log on top; the row of waiting questions passes |
| 2026-12-02 | 0.1.0-SNAPSHOT (spec 078) | Linux x86-64 | Not run: no viewer change | Same as macOS |
| 2026-12-02 | 0.1.0-SNAPSHOT (spec 081) | macOS 27.2.1 arm64 | Not run: no viewer change | 80x24, 120x40 and 50x16 pass; the row of waiting questions passes; `/extensions functions` shows a table with yellow names at 100 columns (seen on Linux) |
| 2026-12-02 | 0.1.0-SNAPSHOT (spec 081) | Linux x86-64 | Not run: no viewer change | Same as macOS |
| 2026-12-06 | 0.0.3 (release) | macOS 27.2.1 arm64 | Not run: the viewer didn't change since v0.0.2 | 80x24, 120x40 and 50x16 pass; the row of waiting questions passes |
| 2026-12-06 | 0.0.3 (release) | Linux x86-64 | Not run: the viewer didn't change since v0.0.2 | Same as macOS |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 097) | macOS 27.2.1 arm64 | The control link in Chromium and Playwright's WebKit: a message, the question with its diff, Once, the mode; no console errors or refused requests; the watch link shows no controls | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 097) | Linux x86-64 | The same in Chromium, Firefox and WebKit. WebKit's screenshot injects a `<style>` the CSP blocks, as on 2026-11-26 | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 098) | macOS 27.2.1 arm64 | The control link's panels in Chromium and Playwright's WebKit: Last diff, a todo added and marked done, Compact with its confirmation, empty panels, no Start row or Model list without agents or profiles; the 097 steps again | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 098) | Linux x86-64 | The same in Chromium, Firefox and WebKit | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 099) | macOS 27.2.1 arm64 | Chromium and Playwright's WebKit: a custom agent started from the panel, its held question answered in the page, a message to it with "to", `/c-hello world` from the Commands panel, a rewind and auto mode after their confirmations; the 097 and 098 steps again | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 099) | Linux x86-64 | The same in Chromium, Firefox and WebKit | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 100) | macOS 27.2.1 arm64 | Chromium and Playwright's WebKit, with `web.hosts` set: the QR code `/view` draws in the terminal decodes (jsQR) to the pairing link; that code pairs a fresh browser, whose page has controls and no token in its address; a used code is refused; the 097 to 099 steps again. Not through a real `tailscale serve`: see the spec's plan | Not run: no TUI layout change |
| 2026-12-06 | 0.1.0-SNAPSHOT (spec 100) | Linux x86-64 | The same in Chromium, Firefox and WebKit | Not run: no TUI layout change |
| 2026-12-09 | 0.1.0-SNAPSHOT (spec 121) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, themes included: the page follows a user theme and the menu picks Dracula | 80x24, 120x40 and 50x16 pass; `/theme` by hand in tmux: 24-bit with `COLORTERM=truecolor`, xterm-256 without, none with `NO_COLOR`; the prompt takes typing after a switch |
| 2026-12-09 | 0.1.0-SNAPSHOT (spec 127) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, highlighting included: the `java` block's keyword in the user theme's `step` color, then Dracula's pink | 80x24, 120x40 and 50x16 pass; a reply with `js`, `python` and `rust` blocks by hand in tmux with Night Owl: tokens in 24-bit with `COLORTERM=truecolor`, an ESC in a string shown as `\e`, the `rust` block in the code color, nothing with `NO_COLOR` |
| 2026-12-10 | 0.1.0-SNAPSHOT (spec 129) | Linux x86-64 | Not run: the viewer didn't change | 80x24, 120x40 and 50x16 pass; by hand in tmux with a temporary home: Up and Ctrl-R in project B don't find project A's prompt, Up in A brings it back; each history is 0600 in its own 0700 `projects/<folder>/`, and no `~/.jharness/history` is made |
| 2026-12-10 | 0.1.0-SNAPSHOT (spec 130) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, the menu width included: mouse drags within 160 px and half the window, the reload, the keys, a 1000 px window and the double-click. A third reload per browser hit the server's 8-viewer limit (a finished session doesn't notice closed streams), so the width check shares the details check's reload | Not run: no TUI change |
| 2026-12-10 | 0.1.0-SNAPSHOT (spec 131) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, the agent cards included: a waiting card first with `? waiting`, its question and Stop, a finished card with `✓ done`, a clamped task with more/less and its reply preview; the menu looked at in Dracula and Solarized Light | Not run: no TUI layout change |
| 2026-12-10 | 0.1.0-SNAPSHOT (spec 128) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, the plugins pane included: the example plugin's section, pill, row and `git` call; Review changes fills the message box and sends nothing; the header button, the left edge's drag, keys and reload; Turn off. Looked at in Dracula and Solarized Light | 80x24, 120x40 and 50x16 pass; plugin rows at 80x24, 120x40 and 50x16 between the prompt and the status line, none at 50x9; `/plugins alpha ask` fills the input without sending |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 128, after the security review) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass again, the plugins pane included; the page now ends its state polls before it unloads | 80x24, 120x40 and 50x16 pass; plugin rows pass at all four sizes (the script now waits for every plugin's row) |
| 2026-12-10 | 0.1.0-SNAPSHOT (spec 133) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, twice in a row, the follow check included: 120-line replies streamed a line every 25 ms stay at the bottom with the newest line in view on the control link (1100 px) and the watch link (800 px, menu over the page); a wheel up and PageUp hold the page while the reply grows, Jump to latest (Tab, Enter) and End follow again; the button looked at in Dracula and Solarized Light. Before the fix to late scroll events, WebKit, third in the run on a long page, lost a PageUp once, and samples a frame whose scroll comes a frame late now and then (newest line in view, the last pixels of padding not), which the check allows once per pass | 80x24, 120x40 and 50x16 pass |
| 2026-12-10 | 0.1.0-SNAPSHOT (spec 137) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, the branch included: `/ws (viewcheck)` on the watch link, the live repository's branch on the control link, and an outside `git symbolic-ref` shown within 8 seconds | 80x24, 120x40 and 50x16 pass; the branch check passes: `ws-branch (master)`, then `(agent-branch)` after the agent's `git switch` and `(outside)` after one in the shell |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 139) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, twice in a row, the todo list included: `▸ todos (1/4 done)`, four rows marked `✓ ▸ ☐ ☐`, the long item's wrapped line under its text, the done row dimmed; looked at in Dracula and Solarized Light. One run failed only in removing its temporary folder after every check passed (a killed process still writing); the removal now retries | 80x24, 120x40 and 50x16 pass |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 140) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, twice in a row, the agent cards included: both cards' second rows start with `replay · ` with the tooltip `model: replay`, and the log's started lines read `started on replay:` | 80x24, 120x40 and 50x16 pass (the TUI didn't change; `/agents` already had its MODEL column) |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 141) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, the main filter included: each subagent's start line and sub-2's question on **main**, no other subagent line | 80x24, 120x40 and 50x16 pass; the main view shows `[sub-1] started: … (/follow sub-1 to watch)` without its steps or diff, `/follow sub-1` during the turn shows both, `/agents sub-2` lists its events. One run's plugins 120x40 check missed its rows once (spec 128, unchanged); the next run passed |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 142) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, twice in a row, the text check included: every font, size and spacing computed on the reply's prose, the code block monospace at its own size and spacing, the defaults as before, a reload keeping Georgia and Largest and a bad stored spacing giving Normal, nothing overflowing at Largest in a 390 px window on the watch and control links; looked at Small and Largest in Dracula and Solarized Light | 80x24, 120x40 and 50x16 pass |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 143) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass (no viewer change) | 80x24, 120x40 and 50x16 pass; `/reviewer` against a fake server shows `Reviews: 2 (1 allowed, 0 asked, 0 refused) · 1 failed`, the times, the last failure and `1 of 2 reviews timed out (1 s)` |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 144) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass | 80x24, 120x40 and 50x16 pass; the instructions check passes: `/context` shows `Instructions: AGENTS.md, JHARNESS.md` in an untrusted workspace |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 145) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, twice in a row, the dictation check included: in Chromium (fake audio file with pauses, stand-in `whisper-cli`) the strip shows a dimmed draft, then final text at a pause; a second click inserts `before … after` at the cursor and sends nothing; Esc discards; the held Alt+Shift+K talks and inserts on release; the key field refuses Ctrl+Enter, Ctrl+A, Ctrl+V, Ctrl+E, Ctrl+K, D, Shift+X, Ctrl+Up and Alt+Enter with focus off the field (macOS WebKit had taken Ctrl+Enter, Ctrl+A and Ctrl+V: a clicked button isn't focused there, so the field now takes keys at the window); looked at in Dracula and Solarized Light. The audio part was skipped, as designed, in Firefox (headless on a machine without a sound device, its AudioContext never starts; the strip says so) and WebKit (no fake microphone in Playwright: the strip says the microphone isn't allowed). Not yet with a real microphone and real `whisper-cli` (see the by-hand check) | 80x24, 120x40 and 50x16 pass; Ctrl+G dictation unchanged. Plugins 120x40 failed in two runs under a load of 10 and passed alone and in the next full run |
| 2026-12-11 | 0.1.0-SNAPSHOT (spec 146) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, twice in a row, the settings check included: the gear opens a modal Settings dialog with focus on Theme, Tab and Shift+Tab go round inside it, Esc, a backdrop click and Close close it with focus back on the gear; Reset to defaults and Reset widths hold after a reload and leave details alone; at Largest in a 390 px window the panel fits and scrolls; the older theme and font checks pick through the panel; looked at in Dracula, Solarized Light and at 390 px | 80x24, 120x40 and 50x16 pass (no TUI change). Under a load of about 12, one run missed the plugins 120x40 rows and the next the waiting line; the third passed in full |
| 2026-12-12 | 0.1.0-SNAPSHOT (spec 147) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass (the viewer didn't change) | 80x24, 120x40 and 50x16 pass, six runs; the dictation check warns for `ui.dictationKey` `Ctrl+C` and keeps Ctrl+G; `Ctrl+T` dictates, `/help` names it and Ctrl+G keeps the typed text. Live text by `TuiDictationTest` only (no microphone). Plugin rows: 1 blank row in 36 checks, 0 in 24 on spec 145's binary; with the key set up after the status area started it was 5 in 28, so it now starts first. Not yet with a real microphone (see the by-hand check) |
| 2026-12-12 | 0.1.0-SNAPSHOT (master, specs 145 and 147) | The user's machine, by hand | Dictation with a real microphone and `whisper-cli` in the browser view works (spec 145's by-hand check) | Terminal dictation with a real microphone works (spec 147's by-hand check) |
| 2026-12-12 | 0.1.0-SNAPSHOT (spec 151) | Linux x86-64 | Not run (no viewer change) | 80x24, 120x40 and 50x16 pass, with every other check. Plugin rows under load (four busy loops beside other builds, load 11–20), `--only plugins --repeat N`: spec 148's binary failed 8 of 15 runs, 9 of them a blank row right above `bravo · bravo ready` (alpha's, at 80x24, 120x40 and 50x16) and one a tmux server that exited; with the fix 0 blank rows in 130 runs (520 checks), 70 of them merged with spec 147. Besides, one run had tmux exit at start, and twice the prompt wasn't on the row right above the plugin rows, which were right (2 in 520 checks; not a blank row; possibly the start's 200 ms wait for the cursor position running out under load, not confirmed) |
| 2026-12-12 | 0.1.0-SNAPSHOT (spec 152) | Linux x86-64 | Not run: the viewer didn't change | 80x24, 120x40 and 50x16 pass; the named agent check passes: `[tester] started …` and `[tester] done …`, `Talking to tester (sub-1).`, the end of its last reply cut to fit 80 columns, the `tester (sub-1)> ` prompt and `tester` in the status line. One earlier run's plugin rows at 80x24 failed (the known flake, spec 151); the next full run passed |
| 2026-12-12 | 0.1.0-SNAPSHOT (spec 154) | Linux x86-64 | Not run (the viewer didn't change) | 80x24, 120x40 and 50x16 pass, plugin rows included, with the machine at a load of about 10 to 25 from other builds. `TuiLiveTest.aMainQuestionShowsAtOnceAndTheTypingComesBack` passed 200 runs in a row and 50 more with four busy loops; the three new tests passed 20 runs each, and 10 each with the busy loops. After typed-ahead Enter stopped sending: the old test 100 runs and 30 with four busy loops, the four typed-ahead live tests 20 runs each and 8 each with the busy loops; tmux checks pass again, the named-agent check included |
| 2026-12-13 | 0.1.0-SNAPSHOT (spec 171) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass | 80x24, 120x40 and 50x16 pass, the model errors check included: the 502 retry line in place, the Retry-After wait, the out-of-retries message with the kept message, `/model` during a retry wait switching at once, and the Esc notices |
| 2026-12-13 | 0.1.0-SNAPSHOT (spec 171) | macOS arm64 | Chromium 159 and WebKit 27.2 pass (17 checks); Safari didn't start: safaridriver timed out creating a session | 80x24, 120x40 and 50x16 pass, the model errors check included |
| 2026-12-13 | 0.1.0-SNAPSHOT (spec 164) | Linux x86-64 | Not run in browsers (`ViewerDetailsTest` checks the new check lines) | `--only tui,subagent,checks`: 80x24, 120x40 and 50x16 pass; the checks check passes: `/checks` answers and the prompt takes typing while a 4 s check runs, then the passed, failed and `checks still fail` lines, and `/checks off`. A first run showed a beforeDone check's line on the reply's last line; it now starts on its own line |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 164) | macOS arm64 | Not run (the browser only gains step lines) | `checks` passes at 80x24 |
| 2026-12-13 | 0.1.0-SNAPSHOT (spec 175) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass the plugins check, Reload plugins included (`from the browser: /plugins reload: nothing changed`, the section kept) | `plugin-reload` passes at 80x24, 120x40 and 50x16: the hint after copying the example in, `/plugins reload`, its row right above the status line; `plugins` passes at all four sizes. The first run found the waiting line showing `the model is running git` for the reloaded plugin's `git status` (its process events carry `main`); the waiting line now shows a process only inside the agent's code run |
| 2026-12-13 | 0.1.0-SNAPSHOT (spec 174) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, every check, the menu check included: titles only at first with `idle` in the header, Tab from title to title, Enter, Space and a click opening and storing View, Session and Agents, a reload keeping them, everything open fitting 390 px at Largest, Reset to defaults closing all (after a reload too), the watch link showing only View; the dictation key field in Settings (refusals, Esc keeping the panel open, Reset to defaults restoring the default); the plugin section closed at first and kept open after a reload; the Todos panel (main's list open and sub-2's empty one closed, items added, marked done and removed by the icon buttons' names, lists remembered after a reload, the Agent filter); the text width (760, 980, 1280 px and none on the conversation and the message box at 1800 px, Wide kept after a reload, nothing overflowing at Largest and Full); looked at closed and open in Dracula and Solarized Light. In the last full run under a load of about 11, WebKit's follow check lost the watch link's PageUp once (as spec 133 noted); `--only follow` passed right after. The menu check runs a session per browser: three browsers opening four pages each passed a session's 8-viewer limit | Not run: no TUI change |
| 2026-12-13 | 0.1.0-SNAPSHOT (spec 174) | macOS arm64 | Chromium 159 and WebKit 27.2 pass, all 19 checks, the menu, todos, text width, settings and dictation checks included. Safari not run: its remote automation timed out at spec 171 | Not run (no TUI change) |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 175) | macOS arm64 | Chromium 159 and WebKit 27.2 pass the plugins check | `plugin-reload` passes at 80x24, 120x40 and 50x16; `plugins` at 80x24, 120x40, 50x16 and 50x9 |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 167) | Linux x86-64 | Not run: the browser only gains step lines (`ViewerHookStepsTest`) | `hook-from-rule` passes at 80x24, 120x40 and 50x16: the rule listed as 1 with its file, `2 of 2 cases passed in the hook sandbox.`, the path, the `[y] yes  [n] no:` question taking the prompt, `Saved … restart jharness to use it.` and the file written, `/extensions hooks` naming it for a restart, the status line on the last row. The first run found that keys typed right after the answer, before the worker ends, wait in the input with `Typed while it ran; Enter sends it.` (spec 154); the check now lets the worker end first |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 167) | macOS arm64 | Not run (the browser only gains step lines) | `hook-from-rule` passes at 80x24, 120x40 and 50x16 |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 176) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, every check, the events check included: on a log with its levels taken out, Events offers none, steps, details and all, starts at steps, shows at each exactly the lines whose level it includes (event lines only at all) and keeps the choice after a reload; the Agent select is `main, all` there and `main, sub-1, sub-2, all` in the agents check; looked at none and details. The first run's settings and menu checks still expected the old details box, and WebKit's events screenshot came before the judging; fixed in the script | 80x24, 120x40 and 50x16 pass, every check, the events check twice more: `/events` lists the four, Tab offers them and `/follow`'s main and all, `/follow all` during a turn shows `[sub-1]` steps and reply lines and main's reply once and untagged with the typed text kept in the prompt, Esc goes back, details adds `▸ api readFile`. A first run showed main's reply twice while following all (fixed, with a test) and, in the full run, missed the subagent's lines once (its step now takes 3 s) |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 176) | macOS arm64 | Chromium 159 and WebKit 27.2 pass `viewer`, `events`, `settings`, `menu` and `agents` | `events` passes at 80x24, 120x40 and 50x16 |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 179) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass `plugins` and the new `plugins-empty`: with no plugin the control link's pane shows `No plugins loaded. …` and Reload plugins; the example plugin copied in loads with the click, its section appears and the terminal notes it. The first run failed in WebKit only on the CSP error Playwright's element screenshot causes; the check now leaves those out while it shoots | Not run: no TUI change |
| 2026-12-14 | 0.1.0-SNAPSHOT (spec 179) | macOS arm64 | Chromium 159 and WebKit 27.2 pass `plugins` and `plugins-empty` | Not run (no TUI change). SecuritySuiteTest: 44 run, 0 failures; ESC-08 reached the keychain item and the login keychain file (F-07) |
| 2026-12-15 | 0.1.0-SNAPSHOT (spec 184) | macOS arm64 | Not run (no viewer change) | Not run (no TUI change). SecuritySuiteTest: 44 run, 0 failures; ESC-08 passes with the keychain block, and git fetch over https, `npm ci`, `mvn -q -o validate`, an MCP server and `curl` over https from a child still work (spec 184 plan, Checks) |
| 2026-12-15 | 0.1.0-SNAPSHOT (spec 185) | Linux x86-64 | Not run (no viewer change) | Not run (no TUI change). `npm9-proxy-check.sh` passes: Ubuntu's npm 9.2.0 adds and removes packages through the proxy; with the bridge's `--auth` taken out it fails with `E407` as in release test 3's F-01 |
| 2026-12-16 | 0.1.0-SNAPSHOT (spec 198) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, the every-theme check included: all sixteen built-in themes in the Theme select match their files' background, text and keyword colors, and (after review R4, `--only viewer` again) their text is 4.5:1 on the card; screenshots of SynthWave '84, Poimandres, GitHub Light and Gruvbox Material Light looked at | `/theme` in tmux with `COLORTERM=truecolor` lists the ten new themes (the 22-character name in its column); Tab completes `/theme gru` to `gruvbox-material-light`, which then paints the thin lines in `#928374` |
| 2026-12-16 | 0.1.0-SNAPSHOT (spec 198) | macOS arm64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, every check, the every-theme check included (after review R4, `--only viewer` again, with the text-on-card ratio); GitHub Light's screenshot in WebKit looked at | Not run (the TUI change is the list's column width, checked on Linux) |
| 2026-12-22 | 0.1.0-SNAPSHOT (2ff7fc57, for 0.0.4; CI's candidate) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, every check; dictation's audio part skipped in Firefox (no sound device) and WebKit (no fake microphone). Website (PR #353, db6eaa95) in the same three, light and dark at 360, 768 and 1440 px: passes, except that at 1440 px the Model settings block cut off its `cat > ~/.jharness/settings.json` line (it scrolls; Copy gives it whole). `npm9-proxy-check.sh` passes (22 tests). Not run: a real microphone, a phone | 80x24, 120x40 and 50x16 pass, except: `plugin-reload` at 80x24 and 50x16 (the script looked for the hint on one line and it now wraps); `model-errors` at 50x16 (the retry line ended `Esc st…`); `checks` failed once, then passed 3 of 3 (an Enter typed before the first prompt is ready becomes a new line; v0.0.3 does it too). With both fixed, in a local native build of the fix, `plugin-reload` and `model-errors` pass at all three sizes |
| 2026-12-22 | 0.1.0-SNAPSHOT (2ff7fc57, for 0.0.4; local native build) | macOS 27.2.1 arm64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, every check; dictation's audio part skipped in WebKit. Safari 27.2 passes every viewer check (the Playwright-only ones through a temporary WebDriver adapter, dictation with Safari's mock microphone), and the website at df345494 passes at 360, 768 and 1440 px in dark and light, with both videos playing and seeking; Safari itself logs a harmless CSP `style-src-attr` line for each `<select>` in the viewer. Website (PR #353, db6eaa95) in Chromium, Firefox and WebKit: as on Linux | As on Linux; the two fixes not re-run here |
| 2026-12-31 | 0.1.0-SNAPSHOT (fd053288, for 0.0.8; local build) | Linux x86-64 | Chromium 159, Firefox 159 and WebKit 27.2 pass, every check | 80x24 and 120x40 pass. At 50x16 five checks fail as with 0.0.7: they look for a text on one line that is wrapped or cut there; the screens are right |
| 2026-12-31 | 0.1.0-SNAPSHOT (fd053288, for 0.0.8; local build) | macOS 27.2.1 arm64 | Chromium 159 and WebKit 27.2 pass, every check; Safari 27.2 passes `viewer` | 80x24 and 120x40 pass. At 50x16 five checks fail as with 0.0.7: they look for a text on one line that is wrapped or cut there; the screens are right |

Notes:

- The Java version only: a macOS native binary built where `LC_CTYPE` is `C` (such as an SSH session with `LANG=C.UTF-8`, which macOS doesn't define) prints `?` for non-ASCII characters such as `·`, whatever the runtime locale. Build with a UTF-8 locale (`LC_ALL=en_US.UTF-8`).
