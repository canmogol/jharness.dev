# Changelog

<!-- last-commit: 2d343ab197d7ef7caf64e4c003be6e511893dba6 -->

## 2027-01-02 · Calls of git hold to what was checked

- A whole `fetch`, `pull` or `push` holds to the repository that was checked at its start, and looks at its folder and its settings once more right before git goes to the remote. A repository that lies inside yours is treated alike in every call. These are security fixes; what they close is said with the next release.
- A clone is made in `~/.jharness/clones/`, where no other process of the workspace writes, and moved into the workspace when it is complete. So the new folder appears at the end. A clone that was stopped before leaves nothing or, once its commits are there, a folder that lacks files, as the result says. Settings that your `~/.gitconfig` has for some folders only count as before, with git 2.36 or later; the guide names the rare cases in which such a clone is refused. This is a security fix, too.
- On macOS a child process can't copy a whole folder that holds what it can't read, whatever that is. Before, this was so for hidden files. A security fix as well.
- On macOS a program of the agent sees only its own session's temporary folder, not those of your other sessions in the same places. A session with a `TMPDIR` of its own is the exception that the guide names. A security fix, too.
- **Hooks that your own `~/.gitconfig` names (`hook.NAME.command`) no longer run in the agent's git.** The guide always said so, but gits from 2.54 on ran them. 2.54 itself can't switch them off. So a scan for secrets before a commit, or the upload of `git lfs`, is yours to do; the guide says how.
- When git works through many files in groups and stops on its way, the agent reads what was done already. A commit that made nothing, as something else was staged meanwhile, says why.
- Fix: after a first `pull` into an empty repository, `/diff` no longer says that no files changed.

## 2027-01-02 · Questions that show all of it

- New: `api.savePlugin`. The agent can save a plugin, or the fix of one, and the plugin starts again. You see the whole code, each event and each `api` method that the plugin would gain, and only your yes writes it, in every mode. An agent that found the fault in a plugin couldn't save the fix before.
- The questions for saved commands, agents, skills and functions show as much: every line that changes, with blank lines folded so that nothing is pushed out of sight, how many lines come and go, what an agent may do, and when saved code runs. Of a long text that is deleted you see the beginning, each file that goes, and how much more there is.
- A function that the agent saves in the project shows its diff like any other file.
- In the terminal JHarness breaks long lines of a diff itself, and each next row begins with `>`. Added lines are green also when they begin with `++`.
- A project's hook gets less of your own files: not their old text, nor what a plugin of yours may do. Your own hooks get everything.

## 2027-01-01 · Who finished, and new models without a new start

- The line that says that the main agent goes on names the subagents that finished and how each ended, in the terminal and the browser view: `▸ sub-2 (done, 14 steps) and jack (failed) finished; the main agent goes on with their replies (Esc stops it)`.
- `/extensions reload` also reads the model profiles, their prices and their keys, and says in one line what changed.

## 2027-01-01 · Very long replies

- A reply of several megabytes no longer holds JHarness up for a quarter of a second now and then, takes much less memory while it comes in, and Esc ends its reading at once. 0.0.9 isn't affected by the first.

## 2027-01-01 · Git's own lookups, fewer and quieter

- The checks that JHarness makes around one git call of the agent show as one line at its end, `▸ git add: 15 checks, 190 ms`, in place of a `git exited` line each. In the browser view it opens to the single ones; the log keeps every process.
- There are far fewer of them: an `add` starts 16 git processes and no longer 37, a `commit` 10 and no longer 27.
- Right before git writes, JHarness looks once more whether it is still the repository, with the settings, that it checked. Some older gaps are closed with that, such as a file staged between the check and the commit.

## 2027-01-01 · The browser view: following a reply, and its link line

- Fix: scrolling up while a reply comes in no longer jumps back to the newest line. It happened in Safari above all. **Jump to latest** and End follow again at once, and a page that was just opened follows by itself. 0.0.9 and earlier have the fault.
- The line that says what the control link or the watch link can do has an ×. The browser remembers it for each of the two links; **Reset to defaults** brings it back. The header says `Control link` or `Read-only` at all times.
- In narrow windows the header no longer grows with a long path; the branch and `trusted` always show.

## 2027-01-01 · See that the main agent waits

- While subagents work, a row under the input says for whom the main agent waits, for how long and on what: `⧗ main waits for sub-5 · 1m 36s · step 9 · …`. When it won't go on by itself, such as after Esc, the row says that, and what to do. The browser's control link has it above the message box.
- The browser's menu filters the agents: all, active, done, failed, and by text from ten on. `/agents active`, `/agents done` and `/agents failed` do the same in the terminal.

## 2027-01-01 · A reply ends when a second code block begins

- Only the first `js` block of a reply runs, but some models write on: more blocks, empty ones, even made-up results. JHarness ends the reply there now. What came after was paid for and misled the model later. With Claude Sonnet 5.6, a long job of one subagent got 14 and 13 of 14 tasks done for the money that did 5 and 9 before (two runs each); the 25 eval tasks are solved as before.
- A reply that is all thinking up to `maxTokens` ends the turn as `no_action` and says so. **With `-p` this is exit code 1; it was 0.** An answer that is cut off there says so too.
- A cost shows with `+` when it is at least that, and with `~` when it is about that, as a reply that JHarness ends itself has no exact count.

## 2027-01-01 · A time limit for a run

- `jharness -p --max-time 10m` ends the run shortly before the limit, with what it did and spent, and exit code 1. Evals use it, so that one slow task no longer counts at its full limit.

## 2027-01-01 · The website and the evals

- jharness.dev has two more pages: [JHarness message flow](https://jharness.dev/message-flow), every message of recorded runs, and [How JHarness is built](https://jharness.dev/how-its-built).
- A 26th eval task: one subagent does six tasks in a row, so that its conversation gets long. That is where replies ran on.
- The guide says what to do when a Mac can't ask Apple about a browser's download at its first start.

## 2027-01-01 · v0.0.9

- v0.0.9, the first signed release, is out with everything below down to v0.0.7. `docs/releases/v0.0.9.md` says what to know before upgrading and lists the known limits. From now on `jharness update` installs new releases. There is no release 0.0.8, as the next entry says.
- 0.0.7 and earlier look up a host's name before your network rules and your answer count, so a misled agent could send data out in a made-up name. Please upgrade.
- The live eval of the same program, then numbered 0.0.8, solved 25 of 25 tasks with Claude Opus 5.6 and 25 of 25 with Claude Sonnet 5.6. The release test ran on clean Linux x86-64, Linux ARM64 and macOS machines; its one high finding is fixed, and `findings/v0.0.8.md` has all 26.

## 2027-01-01 · 0.0.9 in place of 0.0.8

- v0.0.8 was tagged, but its release stopped: GitHub refused to attest the container image, as the image's bill of materials had no serial number. Nothing was published but the image, without the name `latest`. The bill has its number now, and a test asks for what GitHub asks. A pushed tag can't be moved, so the release is 0.0.9. The programs are the same but for the number.
- `docs/how-its-made.md` and the README say how JHarness is made, and Claude's part in it.

## 2027-01-01 · Names are looked up after the rules and the question

- Security fix, found in the release test: JHarness looked a host's name up before it checked the network rules or asked you. A made-up name could carry a piece of a file to the name server of its domain, also with a `deny` line, `default deny` or `--offline`. Now a name that the rules refuse is never looked up, and a new one only after your yes. 0.0.7 and earlier have the fault. Where your rules allow an address or a range, new names are still looked up first.
- So the question comes for a name that doesn't exist, too.
- A yes for a name that leads to an internal address saves no line, as that would open every other internal address to the name. Unless a rule allows the address, it stays blocked.
- `localhost` and `*.localhost` always mean this machine and are never looked up.

## 2026-12-31 · Replies of Mistral's models

- Fix: when a Mistral model thinks before it answers, the first piece of its reply is no longer lost, such as the ``` before a code block or an answer's first word. 0.0.7 has the fault too.

## 2026-12-31 · The browser view and the example rules

- Fix: in the browser view the menu, the plugins pane and the message box no longer move by a fraction of a pixel with each line that comes in. It showed in Chrome and Safari. 0.0.7 has the fault too.
- `examples/network.rules` and the user guide show how to connect to every public host without questions (`default allow`), and what that gives up.

## 2026-12-31 · MCP servers started with npx

- Fix: an MCP server whose command is a script that needs a program beside it, such as `npx` with `node`, starts now wherever that program is installed. Until now it failed with `env: node: No such file or directory`, unless `node` was in a system folder; with Homebrew or nvm it isn't. 0.0.7 has the fault too. A `PATH` that you set in the server's `env` still counts instead.

## 2026-12-31 · Ctrl-C right after the start

- Fix, on Linux: Ctrl-C right after the start could leave a `bubblewrap` process behind. It did nothing but hold some memory until the machine was started again. JHarness now ends what is left. 0.0.7 has the fault too.
- Fix, on Linux: when something else ended a sandbox while it started, as the system does for want of memory, the next agent code waited for ever. Such a start is given up at once now, and tried once more.

## 2026-12-31 · Tests

- The tests notice more of the small faults that are planted every night in the code that hides files from builds: 97 % in its main file, 76 % the night before. No fault that matters came out of it; a few small ones are left for a later change.
- A test asks that only macOS ends a run for all the memory its process holds.
- The nightly comparison of Linux and macOS no longer fails on a log line that is cut within a folder's name.

## 2026-12-30 · 260 /diffs show|short|hide

- `/diffs` sets how much of a changed file the terminal shows, whatever `/events` says: `show`, its diff, as before; `short`, one line such as `▸ edited src/app.ts (+12 −3)`; `hide`, nothing. It holds for the session, in the main view and in `/follow`.
- `"ui": {"diffs": "short"}` in your own settings sets it for each start. A project's settings can't.
- A question about an edit always shows the full diff, and `/diff` and the session log keep everything.
- The event `file.changed` names the old path of a moved file in `movedFrom`, and has `edited` when a language server changed its text too.
- Fix: after a question about an edit that you answered with no, or whose call failed, the next change of that file showed no diff.

## 2026-12-30 · 259 Colors in /agents and /usage

- `/agents` and `/usage` use the theme's colors, as the other commands do: a subagent that waits for you, or that failed, stands out.
- A subagent's task takes the room that the window has, and is no longer cut at 60 characters.

## 2026-12-30 · 258 Protected files that you can edit

- The built-in list of files that the agent can't open is a file of yours now, `~/.jharness/protected-files`: one glob a line, `#` for comments, and `!` to open again what a line above it protects. The first start writes it. `~/.jharness/projects/PROJECT/protected-files` adds lines for one project.
- **`.env.example`, `.env.sample` and `.env.template` are open to the agent**, to read and to write. To protect them again, take their lines with `!` out of the file.
- `.git/`, model body logs, `~/.jharness` and the credential files in your home stay protected, whatever the files say. A repository can still only protect more, and no line opens what `files.deny` names.
- `/extensions reload` reads the files again during a session. When the agent is refused a file, JHarness tells you which line it was and how to open that one file.
- A file with a line that can't be read, or that others can write, stops the start with its name.

## 2026-12-30 · 257 /reviewer on|off

- `/reviewer off` switches the action reviewer's scores off for the running session, and `/reviewer on` switches them on again. The fixed checks, for CI files, deleted tests and pushes, still ask. Only you can switch it, never the agent, and the settings file isn't touched.
- In a session that began without the reviewer, `/reviewer on` starts the one that your settings name, also when you have only just downloaded its model.

## 2026-12-30 · 218 Signed releases and jharness update

- From the next release on, the macOS programs are signed with a Developer ID and notarized by Apple, and each release is signed as a whole with a key of JHarness's own.
- `jharness update` finds the newest release, checks its signature with the keys built into the program, and installs it; `--check` only looks, `--version X.Y.Z` takes a certain one, `--rollback` goes back to the programs from before. It runs only when you type it, and leaves an install of Homebrew's to `brew`. It can take releases from the first signed one on.
- **The installer refuses a release whose signature is wrong or missing**, where `openssl` 3.0 or later can check it; `--require-signature` installs nothing without that check. 0.0.7, the last release without a signature, installs when `JHARNESS_VERSION=0.0.7` names it. 0.0.1 to 0.0.6 have installers of their own, which the message names.
- On macOS the signed `jharness` may use the microphone, for dictation. The engine, which runs the agent's code, may not.

## 2026-12-30 · 255 One check for git's words

- When a git call fails, the agent learns why more often: only the line that names a hidden file is replaced, `fatal: (a line about a file hidden from the agent)`, and no longer the whole message of a failed `status`, `diff` or `show`. git's own last lines are looked at first, so its reason is shown however much a server sends.
- Names of hidden files are found in more forms: next to any punctuation, in brackets, backticks, color codes and links to the remote, on paths that lead through a hidden folder, and in what git keeps for linked working trees. A remote in a hidden folder of yours is `a place hidden from the agent`. A file's text never showed there.
- git's usual lines about a branch that is named like a hidden file stay; a few rarer errors about one are still replaced.
- A server can't pass its lines off as git's own any more, and text that is slow to check costs a call a few seconds at most.
- Fix: a key pressed in the very moment JHarness ends could make an open question crash.

## 2026-12-30 · 256 The deny list ignores case everywhere

- On Linux, as on macOS before, `files.deny` and the built-in list hide a name in any case: `.ENV`, `Server.KEY` and `ID_RSA` are hidden like `.env`, `*.key` and `id_rsa*`, from the agent and from builds. **Files that were open on Linux until now may be hidden after the update.** `secrets` on your list also hides a source folder `src/Secrets`; write `/secrets` to hide only the one at the top.
- A tool's `reads` still counts case on Linux, and only `node_modules` and `target` written so are build folders.
- A pattern that leaves letters out, such as `[!a-z]*`, hides on macOS too what it says with case kept, such as `README`.
- A search no longer looks into a folder that the list names in another case. With 100,000 matching files in one it took 11 seconds, and now a fiftieth of a second.
- The search for hidden files before each process takes about an eighth longer: 260 ms for 100,000 files on a Linux server.

## 2026-12-30 · 254 A denied link and its file are one

- When `.env` is a link to `config/dev.env`, both are hidden now: from the agent's calls, searches, git's output, `@` mentions, instruction files and a project's skills, commands, agents and functions, and from builds. Before, the agent could open `config/dev.env` by its own name. You no longer have to name the real file in `files.deny`.
- The file stays hidden until you start JHarness again, also when a build removes the link or leads it elsewhere. JHarness tells you, and not the agent, which link hides a file, the first time it makes a difference.
- A denied link into a real `target` or `node_modules`, to your home, to a device such as `/dev/null` or to the system's certificates hides nothing. Before, one to the certificates broke TLS in every build.
- A tool's `reads` can give back a file that only a link hides.
- Fix: the refusal of a path that leads through a link into a mounted folder no longer names the file behind the link.
- Fix: `--resume last` could take an older session for the newest when both were saved within a second.
- The search for hidden files takes about a third of the time it took: 60 ms for 20,000 files on a Linux server. A session in such a project opens 20 to 35 ms later than before.

## 2026-12-30 · 253 The file rules agree everywhere

- Fix: `files.mounts` in the settings no longer opens your home folder, a folder that holds it or `/` to the agent; `/mount` always refused them. JHarness says so at the start and mounts the others. `/unmount PATH` takes the entry out.
- Fix: a link on the deny list that leads to the workspace, to a folder above it or to the system's programs (such as `/usr`) no longer makes every build fail. It hides nothing from builds then; any other denied link hides what it leads to, as before.
- When a folder can't be read, the agent is told that, and no longer that its files are gone or have changed. `deleteFolder` no longer names a hidden file in such a folder.
- For JHarness's own tests: one test asks every place that hides files about the same 39 files, and each difference has its reason there.

## 2026-12-30 · 252 Speed

- A session opens sooner, and with it each `jharness -p`: a small turn takes about a quarter less time on a Linux server and on GitHub's machines, and a fifth less processor time. The engine starts first, the checks of the sandbox run side by side, and the shipped tools are read with less work. What the checks demand is the same.
- For work on JHarness: CI fails when a change makes the start, a small turn, an engine or its memory more than half as slow or large again, twice in a row and set against the speed of the machine it runs on.

## 2026-12-29 · 251 Nightly bounds, and a memory limit on macOS

- Fix, on macOS: agent code could hold more memory than its limits allow, as macOS hardly counts what a program gives back and takes again. JHarness now ends a run there when all that its process has in memory passes `engine.MaxIsolateMemory`. On Linux nothing was wrong. 0.0.7 has the fault too.
- For work on JHarness: the nightly soak and load tests have limits measured with the Bun programs. A session that keeps 32 KB more each turn is found in five minutes, on Linux and on macOS; the old limits let it pass. JHarness itself has no such leak.
- The nightly run says when a newer Bun is out than the one our programs are built with, and fails once one has been out for 30 days.
- For JHarness's own tests: a stand-in for the engine sends what the real one never would, and shows that the host trusts nothing of it. Of the small faults planted in the engine's main file the tests notice 86 %, 62 % before.

## 2026-12-29 · 250 Test strength

- For work on JHarness, nothing changes in the program: every night small faults are planted in its code, one at a time, on GitHub's machines, and the share that the tests notice of each file may not fall. In `src/security` each of the 655 faults is noticed by a test or has a reason why it changes nothing; before, 134 went unnoticed. In the network rules and the proxy it is the same for 893 faults, of which 157 went unnoticed. No fault in the program that matters came out of it.
- Still weak: the tests notice 62 % of the faults in the engine's main file. That comes next.
- `scripts/mutants.ts` plants faults on your machine too, but only behind a wall, and never in code that may start or end a process.
- Also every night: a floor for how much code the tests reach, new input for four parsers, and the tests that need real language servers, Maven or a browser. A test that is skipped without a listed reason fails CI.
- Tests that judged by the clock have more room or count processor time, so a busy machine no longer fails them.

## 2026-12-29 · 248 Letting go of old results

- In long sessions JHarness replaces old, large results of the agent's code by their first and last 300 characters and a note, rarely and many at once: `▸ let go of 14 old results: about 82,000 → 31,000 tokens`. The last 5 results stay, as do your messages, your files and the agent's replies. The agent reads each one again, as it was, with the new call `api.oldResult(n)`.
- Estimated: with a window of 1,000,000 tokens long sessions cost 22 % to 66 % less, with 200,000 and pauses up to about a third less. With 200,000 and no pauses they cost roughly 5 % to 20 % more, but no summary replaces the conversation.
- `agent.letGoAt` in the settings says from how many tokens on (40,000); `0` turns it off. `/context` shows what went last. Short sessions don't change.
- Sessions of 0.0.7 open, and 0.0.7 opens these.
- Decided: no formatter for JHarness's code (D-315), and no message threads for now (D-316).

## 2026-12-29 · 249 Code checks for TypeScript

- Fix: Enter pressed in the moment before JHarness takes over the terminal sends now. It came to the prompt as a line end, and nothing was sent until Enter was pressed again.
- For work on JHarness: `scripts/code-checks.sh` runs types, the linter, a search for unused exports and the rules on what each module may do, in some seconds; CI runs it too. The rules read the syntax tree, name what is harmless and refuse the rest: a module that may start processes, open connections, read the environment or call native code is listed with its reason in `bunfig.toml`.
- The browser page is checked again against the events' contract: it reads only fields that an event has.
- In the program the new checks found no fault, only dead code. In the tests they found nine checks that nobody waited for; all of them pass.
- For JHarness's own tests: a limit of CPU time is judged by CPU time and not by the clock, and tests that need a port where nobody answers get one that nobody else can be given.

## 2026-12-29 · Ctrl-Z below another program

- Fix: when a program that stays above JHarness started it (a script, `timeout`, Python), one `fg` after Ctrl-Z brings it back. The terminal used to seem dead until Ctrl-Z and `fg` once more.
- Fix: while JHarness stops, nothing of it reaches the shell's screen, and a question that opens in that moment is asked after `fg`. Keys typed before it was shown don't answer it.
- The example image for build tools has Node.js 26 now, and `libatomic1`, which that needs. An image of your own with Node.js 26 needs it too: `docs/containers.md`.
- For JHarness's own tests: three tests of refused model servers no longer ask a name server, whose late answer could take their whole time limit. A test of a subagent's line on its card no longer fails when the machine pauses for a moment.

## 2026-12-29 · 247 JHarness in containers and Kubernetes pods

- JHarness runs in Docker and in Kubernetes pods with its full sandbox, under the strictest standard (`restricted`), without privilege or added capability. For that an administrator puts two security profiles on each node: `containers/install-node.sh` or a DaemonSet does it, and checks it. `docs/containers.md` is the guide.
- Tried on nodes with Ubuntu 22.04, 24.04 and 26.04 and Debian 12 and 13, on x86-64 and ARM64. A build in a pod sees the command lines of the pod's other processes, not their environment, memory or files; JHarness empties its own.
- Releases will publish an image, `ghcr.io/canmogol/jharness`, for both processors, with examples for a Job and a workspace pod. The first one comes with the next release.
- In a container with a memory limit JHarness fits its own limits to it, and ends the run or build that holds the most, with the reason, before the system ends the whole container. A program that does nothing but take memory can still be faster.
- `jharness -p` ends with 2, before it asks a model, wherever no agent code can run. The start says so when git and builds can't run though agent code can.
- Fix: Ctrl-D pressed before the first prompt is no longer lost on Linux. Ctrl-Z does nothing where no shell could bring JHarness back, as in `docker run -it`; there it used to freeze.
- For JHarness's own tests: agent code's clock shows whole seconds only, so tests no longer let agent code wait by it. That was why one test stalled in CI at times.

## 2026-12-28 · 245 The system prompt in cached blocks

- With Claude models a session's first subagent, and a session that starts soon after another, no longer pay again for the system prompt. In a live eval they read 98 % and 97 % of it from Anthropic's cache; before, both read nothing. The eval's 24 tasks cost $2.17 with both models instead of $4.03 for 0.0.7.
- The prompt's text is the same; only the order of its sections changed. The user guide's "Prompt cache" says what is shared, and by whom.
- In the mode `auto` the reviewer no longer asks about deleted tests when a folder with Gradle's `build` beside its build file is deleted, as with Maven's `target`.
- Decided, being built: JHarness in containers and Kubernetes pods with its full sandbox (D-313).

## 2026-12-28 · 246 Fixes from the 0.0.7 release test

- Fix: the row with `> ` no longer disappears when a terminal such as VS Code's changes its size there and straight back.
- Fix: trust answers and "always" answers given in several sessions at once are all kept. When an "always" can't be saved, it counts for this session, and JHarness says so and why.
- Fix: in the mode `auto` the reviewer also asks before a folder that holds tests somewhere below it is deleted, and names one of them. `node_modules`, and `target` beside its build file, don't count.
- Fix: a step whose result is a promise that failed is an error and not `ok`, and errors in saved functions name the right line of the agent's code.
- A damaged `jharness-engine` is named at the start, with how to install it again. `jharness -p` says on stderr when a file named with `@` wasn't attached.
- Many small ones: a question's last row stays no longer after Esc, notices start on a line of their own and break at words, `/agents` fits the window, `/follow` shows a code block from its first line, a background agent that failed says why, and so does a command file that doesn't load.
- Still open: after the window's width changes, a few empty rows can stand above the status line until the next output.

## 2026-12-28 · 244 The local reviewer without Java

- The local reviewer (`"model": "local"`) runs its model in a mode of `jharness` itself. The third program, `jharness-model-helper`, is no longer shipped: an install is 54 MB smaller, and nothing of JHarness is written in Java any more.
- A review takes about a third of the time and a quarter of the memory. The scores are the same, so what it asks about stays the same. Reviewers behind a server, such as Jev, work as before.
- The model's file is checked in full each time it is loaded, which takes about a second. A damaged or changed file is refused, with what to do.
- An update removes the old `jharness-model-helper` when its checksum is that of one we released. Any other file of that name stays.

## 2026-12-27 · v0.0.7

- v0.0.7, the first release on Bun, is released with everything below down to v0.0.6. `docs/releases/v0.0.7.md` says what to know before upgrading and lists the known limits. The macOS programs aren't signed yet.
- 0.0.6 and earlier have security faults that this version doesn't have; `product/differences.md` names them. Please upgrade.
- Its live eval solved 24 of 24 tasks with Claude Opus 5.6 and 24 of 24 with Claude Sonnet 5.6. The release test ran on clean Linux x86-64, Linux ARM64 and macOS machines and had no high finding; `findings/v0.0.7.md` has its 21 findings.

## 2026-12-27 · 243 Colors in the rest of the slash commands

- `/checks`, `/lsp`, `/network`, `/plugins`, `/processes`, `/reviewer` and `/view` use the theme's colors: what is on, running or passed, what is off or asked, and what failed or is refused show at a glance. The words stay the same, and `NO_COLOR` turns the colors off.
- `/network` dims the lines that decide nothing, such as the `allow` lines of a project you don't trust.

## 2026-12-27 · 242 Licence texts, and a word about a missing engine

- The archives carry the licence texts and notices of all that the programs contain, and the steps to build JHarness with a changed copy of its LGPL parts.
- When `jharness-engine` is missing beside `jharness`, can't be run or is another version's, JHarness says so, and how to install both. When JHarness is updated or removed while it runs, it says to start it again.

## 2026-12-27 · 241 Agent code runs on Linux without systemd

- On Linux systems without `systemd-run`, or with a session folder that is gone, the agent's code runs without the hard memory limit, and JHarness says so once. Before, it didn't run at all.

## 2026-12-27 · 240 JHarness goes on in TypeScript on Bun

- JHarness was a Java program up to 0.0.6. From here on it is written in TypeScript and built with Bun. The Java code is on branch `java` and at tag `v0.0.6`.
- What it does, its commands, its settings and its files in `~/.jharness` stay as they are; sessions of 0.0.6 go on. `product/differences.md` lists what differs on purpose.
- **Changed:** there are two programs, `jharness` and `jharness-engine`, side by side. The installer and Homebrew put both in place.
- **Changed:** on Linux agent code needs bubblewrap, not only builds. Each run of it gets a process of its own, locked by the system, instead of a sandbox inside JHarness.
- `/context` answers at once during a turn, and Esc goes on working. In 0.0.6 the prompt stood still until the turn ended.
- A request that the provider's safety filter refuses is shown as an error, with what to do. `jharness -p` ends with exit code 1 when the agent could run no code at all.
- Agent code with much JSON or arithmetic is faster and an idle session takes less memory; a start and a small turn take longer, next to a model's answer hardly to notice. The download is larger.
- The repository's checks run on Linux x86-64, Linux ARM64 and macOS for each change; `docs/testing/README.md` says what became of each check the Java version had.

## 2026-12-26 · v0.0.6

- v0.0.6, a sixth preview, is released with everything below down to v0.0.5. `docs/releases/v0.0.6.md` lists what is fixed and the known limits. The macOS programs aren't signed yet.
- Fix: `/diff`, and the browser's Last diff, no longer fail when a file of the turn isn't UTF-8 text, can't be read or has lost its saved copy. The file is named with the reason and the others are shown. Before, `/diff` ended JHarness, for example after the agent had deleted an image, and the turn could no longer be undone.
- Fix: `/undo` and `/rewind` name a file that can't be read or written and keep the turn, and the session goes on. They ended it before, sometimes with the undo half done.
- Fix: undoing a move puts the old file back before it removes the new one. When that fails, the new one stays.
- Fix: the message for a broken `[...]` in a `files.deny` glob names a character inside the glob.
- Its live eval solved 24 of 24 tasks with Claude Opus 5.6 and 24 of 24 with Claude Sonnet 5.6. The release test ran twice on clean Linux and macOS machines; `findings/v0.0.6.md` has its 17 findings.

## 2026-12-26 · 234 Fixes from the 0.0.5 release test

- Fix: on macOS, `/undo` or `/rewind` could delete a file whose name the agent had changed only in its letter case, by two moves or by deleting it and creating it anew. Now the old name, text and permission bits come back. v0.0.5 has this fault; its release notes say where the copies are.
- `/undo` and `/rewind` first remove what goes away and then write files back, over all undone turns. On a disk that ignores letter case they can stop with a conflict where the file's text changed too; `--force` goes on.
- The error of a `moveFile` that changes only the letter case says how to do it: two moves, through another name.
- Esc during a git `switch`, `pull` or `restore` says what git left, to you, to the agent and in `/diff`. Before, it said `No files changed.` A git call that finished before Esc is named too.
- Esc works sooner while a large `restore` saves its copies or right after git has ended; it could take 16 to 24 seconds.
- Fix: a glob in `files.deny` or `languageServers.NAME.files` that isn't valid, or a NUL character in `files.mounts`, is named with its settings file and key, exit code 2. It was a crash report.
- The hint after a build that needed a hidden file says that such files read as empty on Linux and are refused on macOS.
- `install.sh` says that the attestation couldn't be checked when `gh` can't start its verifier. It said that it doesn't verify. Nothing is installed, as before.
- Events: `api.call` can have `git`, and `turn.completed` can have `gitMayHaveChangedFiles`; its `filesChanged` counts restored files too.

## 2026-12-26 · 239 The egress proxy's 502 always arrives

- Fix: when your model server isn't running, JHarness always says so. Now and then it said `header parser received no bytes`, because the egress proxy closed the connection before the client had sent its whole request.
- The same holds for the proxy's other refusals, such as a denied or failed tunnel.

## 2026-12-26 · v0.0.5

- v0.0.5, a fifth preview, is released with everything below down to v0.0.4. `docs/releases/v0.0.5.md` lists what's new, the security fixes and the known limits. The macOS programs aren't signed yet.
- Its live eval solved 24 of 24 tasks with Claude Opus 5.6 and 24 of 24 with Claude Sonnet 5.6. The release test ran on clean Linux and macOS machines; `findings/v0.0.5.md` has its 13 findings.

## 2026-12-25 · 233 Hidden names in messages

- Fix: refusals of git operations no longer name a hidden file, but for rare cases, also where they repeat git's own words. Files the agent may see are named as before.
- Fix: the event of a search holds only what the file policy shows. **Changed:** it lists the first 1,000 files at most and says when there were more. The agent's own results don't change.
- Fix: a `files.deny` glob with many choices in braces or several stars is checked quickly; it could take minutes, also before you trusted a project. On macOS, `ß` and `ẞ` now count as one letter.

## 2026-12-25 · 232 Git calls that run out of time

- When a git call of the agent runs out of time, its result says so and what is known: whether the branch was switched, whether the commit was made, how many files were done, or that a push may have arrived. Before, it could say `nothing was switched` with files changed, or `no remote named "origin"`.
- Fix: a `switch` with `update` that runs out of time never moves a branch that is checked out.
- On a time limit or Esc, git gets up to 2 seconds to remove its lock files before it is killed, so later git calls work. Other tools are killed at once, as before. When a lock is there after a failed write, the result names it; JHarness never deletes one.
- **Changed:** git steps that change files (`switch`, the merge of `pull`, `restore`) get at least `timeouts.process` (2 minutes by default), even when the agent asks for less. Esc still stops them.
- Fix: `clone` is refused into a `.jharness` folder reached through a link, as a file write is.

## 2026-12-25 · 221 Code without its opening line

- When the model leaves out the opening ```` ```js ```` line and the rest is clearly its code, the code runs. The terminal and the browser viewer mark such a step. Permissions decide each call as before.
- Other code that didn't run gets up to two reminders, where it got one.
- **Changed:** a turn whose last reply still holds code that never ran ends with the new stop reason `no_action`, and `jharness -p` exits with 1. It was `done` and 0. A plain answer stays `done` with exit code 0.
- With `-p`, automatic turns (`agent.autoTurns`) stop on `no_action`.
- Events: `loop.code` can have `fence: "missing"`, `loop.nudged` has `attempt`, and `turn.completed` and `subagent.completed` can have `no_action`.

## 2026-12-25 · 220 Canary leak test

- A new test plants hidden files, tries every `api` method, git operation and kind of process against them, and searches everything that comes out. A new way for the agent to reach files fails the build until the test covers it.
- Fix: `api.skill` leaves out and refuses files on the deny list in a skill's folder, also in your own skills.
- Fix: refusals and errors of `api.deleteFolder` and of a language server's edit no longer name a hidden file, and neither do the events of a search in your home folder or a mount.
- **Changed:** a skill, command, function or agent whose own file `files.deny` names doesn't load; `/extensions` says why. Naming `.jharness` or a whole folder of them, such as `.jharness/skills/**`, turns nothing off. `docs/extensions.md` has the rule. Tool definitions, hooks and plugins on the list still load.
- Fix: a project's deny list with very many choices in braces can't hold up the start.

## 2026-12-24 · 231 Undo names every change of yours

- Fix: `/undo` and `/rewind` stop and name a file with text you added, where they could drop it without a word: when the agent moved the file afterwards, and when you changed it between two turns that `/rewind` goes back over. When a later turn saved your text, the message says that `/undo`, one turn at a time, may bring it back.
- Fix: a move that can't remove the old file is taken back, and one never overwrites a file that appeared at the new name meanwhile.
- **Changed:** a formatter or build that ran between the agent's edits counts as a change of yours, so `/rewind` can stop where it ran before. `--force` goes on, and so does one `/undo` at a time when it ran between two turns.
- When you changed a file the agent had created, and it deleted the file in the same turn, `/undo` says that your change wasn't saved.

## 2026-12-24 · 219 Website fixes

- On jharness.dev, the quick start sets up a model first, so it no longer stops with `no model selected`. The page says that JHarness is open source and a preview, and which version it describes. Six claims now match the docs, and the install commands show in full.
- The site has link previews, a `robots.txt`, a site map and its own page for addresses that don't exist.

## 2026-12-24 · v0.0.4

- v0.0.4, a fourth preview, is released with everything below down to v0.0.3. `docs/releases/v0.0.4.md` lists what's new, the security fixes and the known limits. The macOS programs aren't signed yet.
- Its live eval solved 24 of 24 tasks with Claude Opus 5.6 and 24 of 24 with Claude Sonnet 5.6. The release test ran in four rounds on clean Linux and macOS machines; `findings/v0.0.4.md` has its 44 findings.

## 2026-12-23 · Upgrading from v0.0.3

Changes since v0.0.3 that can surprise someone who upgrades. The entries below, back to v0.0.3, have the details.

- **Deny list, in processes.** Builds, tools and MCP servers no longer see deny-listed workspace files such as `.env` and `*.pem` (177). Give one back to a tool with `"reads": [".env"]` in its own file in `~/.jharness/tools/`. Git is excepted.
- **Deny list, folders held in place.** While a process runs, it can't rename or remove a folder that holds a hidden file, or a folder above it in the workspace (210).
- **Deny list, matching.** On macOS the globs ignore case, so `.ENV` is hidden too (216). `*.bodies.jsonl` is on the built-in list (206).
- **Deny list, folders.** A folder that `files.deny` names by its path, such as `a/vault`, is denied with everything in it, and `vault/`, `/vault`, `./vault` and `**/vault` mean what they do in `.gitignore` (222). Lists with such globs can hide more than before: `vault/` also denies a file named `vault`, and `*/` and `**/` deny everything.
- **Build folders.** In a real `node_modules` or `target` folder, deny-listed files are ordinary files to the agent and to every process: the agent can read them, and what it reads goes to the model (213, 217). Elsewhere they stay hidden. To hide one of these folders, name the folder in `files.deny`; a glob that only reaches into it, such as `target/*.key`, hides nothing there.
- **Git output.** `api.git` `status`, `diff` and `show` leave hidden files out without saying so, and refuse some revisions they took before, such as a file by its hash (216). `git add .` is refused when the workspace is your home folder (212).
- **Links in a project's `.jharness`.** Nothing loads through a link, except a few settings that make JHarness stricter, such as `files.deny` and network `deny` lines; your own limits (`sandbox`, `agent`) in a linked file no longer count (229). On Linux, no process runs when `.jharness` itself is a link. Replace the link with the real file or folder.
- **`~/.jharness`.** The agent can't read, list, stage or change anything there, also when the workspace is your home folder or a folder above it (212). On Linux, if `~/.jharness` is a link and the workspace holds that link, no process runs.
- **Credential files in the home.** Processes can't read many more of them, such as `~/.npmrc`, `~/.git-credentials`, `~/.docker/config.json` and `~/.config/gh` (177), or the App Store Connect key folders `~/.appstoreconnect`, `~/.private_keys` and `~/private_keys` (228). With the home as the workspace the agent can't either (216). Maven no longer reads `~/.m2/settings.xml`, so your mirrors, profiles and server passwords there don't apply unless you give the file back with `reads` (186).
- **macOS: one project, one path.** A project opened with `--cwd /System/Volumes/Data/...` is now the one at the short path: trust is asked again, and its older sessions and saved approvals aren't found (230).
- **macOS keychain.** Processes can't read it, so a tool that keeps its token there fails (184).
- **Linux: what a process sees.** Only the system folders, its toolchain, the workspace and a few named folders (197). Add others with `processes.readable`. Docker, the session bus and SSH agents outside the sandbox can't be reached (194), and `/tmp` is the process's own (101).
- **Linux: bubblewrap 0.8 and glibc 2.34.** With an older one, such as Ubuntu 22.04's bubblewrap 0.6, a tool with `reads` doesn't run (201).
- **Compaction.** Claude Opus 5.5 and Sonnet 5.5 get their 1,000,000-token window instead of 200,000, so compaction starts much later and late requests cost more (109). `contextWindow` or a profile's `compactAt` keeps it lower. A profile whose `price` lists tiers compacts below the first one (204).
- **Prompt cache.** Requests don't change unless you set `promptCacheTtl`. The cost shown for cached tokens is lower on Opus and Sonnet 5.5 and 5.6, and on Fable and Mythos 5.1 and later, because the default read price was too high (205, D-256).
- **File writes.** The agent's writes replace the file with a new one. A hard link's other names keep the old text, and extended attributes and ACLs are lost (212).
- **Git, folders.** `api.git` `add` and `restore` of a folder leave hidden files alone and say how many. A `restore` of more than 1,000 files is refused, `switch` and `pull` refuse to overwrite an ignored file, and `pull` needs `ref` when the branch has no upstream or several (227). Both are refused when a name in another spelling would replace a `.jharness` or uncommitted changes (230).
- **Git tokens.** A token in `git.credentials` with a space, a control character or a non-ASCII character stops start-up (200). A remote URL with a user name or password in it is refused (134).
- **Instruction files and history.** The repository's `AGENTS.md` is read by default (144), and so are instruction files in subfolders (165). Prompt history is per project, and the old shared history isn't read (129).
- **Language servers.** In a trusted project, the first edit of a file starts its language server when one is on `PATH`, for Java, TypeScript, Go and Python (166). `/lsp` turns it off.
- **Extensions.** Agents, skills, functions, hooks, commands, plugins and tool definitions that others can write, or that another user owns, are refused (177, 179).

## 2026-12-24 · 230 One folder at two paths, one name in two spellings

- Security fix, macOS: `~/.jharness`, the login files in your home and a project's hidden files stay hidden however a path to them is written, for the agent and for builds. Mounts, `--cwd` and `--home` follow the same rule.
- **Changed:** on macOS, `/System/Volumes/Data/Users/me/src` and `/Users/me/src` are one project. One you opened by the long path is asked about trust once more, and its older sessions and saved approvals stay under the long path.
- **Changed:** on macOS, a path that starts with one of the names the system keeps for itself at the top of the disk is refused everywhere. No process runs when a hidden link's resolved path starts with one, or when the sandbox's rules don't cover the project or your home; the message says why.
- Fix: on a disk that takes `DOCS` and `docs` for one name, as macOS does, `api.git` `switch` and `pull` are refused when a name on the other branch would replace a `.jharness` or uncommitted changes of yours.

## 2026-12-23 · 229 Project settings only from a real folder

- Security fix: a project's settings, network rules, tools, agents, hooks, commands, functions, skills and plugins load only from a real `.jharness` folder with real files. Through a link, the agent could change them. A notice at start names each link.
- **Changed:** of a linked `settings.json` or `network.rules`, only `files.deny`, a stricter permission mode, `offline: true`, `folderInstructions: false`, `deny` lines and a stricter `default` count.
- Security fix: the agent can't write, move or delete anything in a `.jharness` in any subfolder. It can't delete a folder that holds one either, unless that folder is in a real `node_modules` or `target`.
- Security fix: `api.git` `switch`, `pull` and `restore` don't run when JHarness couldn't finish checking them. They are refused when they would change a `.jharness` anywhere. `switch` and `pull` are also refused when they would replace a repository inside yours whose folder has files.
- **Changed:** when a submodule whose folder has files became an ordinary folder on the other branch, `switch` and `pull` are refused. Run them yourself, after you save uncommitted work in that folder: git can delete it. With a custom fetch refspec, `switch` no longer finds a remote branch by itself: make the local branch yourself.
- Fix: a project settings or rules file that is a device, a pipe or over 8 MB stops the start with a clear message, instead of a hang or a crash.
- Decision: project configuration only from a real folder (D-263, Q274).

## 2026-12-23 · 228 macOS: keys and protected names

- Security fix, macOS: a process JHarness starts could read the environment JHarness was started with, an API key in it included. JHarness now clears its own copy as it starts. What your other programs were started with stays readable there, so prefer `~/.jharness/secrets` for keys.
- Security fix: `.jharness` and the home's credential places are refused in every spelling the file system takes for the same name, also before they exist.
- Security fix, macOS: with the home folder as the workspace, the agent can't reach `~/Library/Keychains` or the folders for App Store Connect keys. `/mount` refuses credential folders such as `~/.ssh`.
- **Changed:** builds and tools can't read `~/.appstoreconnect`, `~/.private_keys` and `~/private_keys`. A tool's `reads` gives a file back.
- Closing the window, `kill`, and Ctrl+C with `-p` stop a session's processes and remove its temp folder, also while it is still starting. On macOS a program that detached itself can keep running.
- Decision: keys in the environment on macOS (D-262, Q273).

## 2026-12-23 · 227 Git and file safety

- Security fix: `api.git` `add` of a folder staged deny-listed files such as `.env` without a word. It now leaves them out and says how many. Files you staged yourself stay staged, and the question for a commit counts them.
- Fix: `/undo` brings back what a `restore` of a folder changed. A file you changed after the agent did in the same turn is left as it is and named.
- **Changed:** a `restore` of more than 1,000 files is refused. `switch` and `pull` refuse to overwrite an ignored file.
- **Changed:** `pull` merges only the commit it checked, and asks for `ref` when the branch has no upstream or several.
- The questions for `add`, `commit` and `restore` say what they act on, with counts and names.
- `/undo` and `/rewind` name a file you changed between two of the agent's edits in one turn, and write nothing without `--force`. The release notes for 0.0.4 list the cases they still miss.
- Fix: moved files, and deleted ones that `/undo` brings back, keep their permission bits.
- Decision: telling the user when a process changes a repository's hooks or settings, in a later version (D-261, Q272).

## 2026-12-23 · 226 Terminal, queue and messages

- Fix: Stop in the browser sends the queued message next, as Esc does. It used to drop it. A second Stop or Esc right after counts as a double press.
- Fix: with your home folder as the workspace, `~/.jharness` is read once, as yours. Your own tools were taken for a project's and turned off.
- Fix: a notice that comes while a reply streams prints on a line of its own, and start-up notices wrap at words.
- Fix: a refused API key says so at once, instead of being retried as a network failure. A cloud model with `--offline` says that offline mode doesn't allow it.
- With `-p`, a denial says that no one could answer, not that you denied it.
- A yes is saved only where its question said. When a network rule can't be saved, a notice says so. "Always" for a move, or for a rename over several files, still saves nothing, and nothing says so.
- Decision: `~/.jharness` when the home folder is the workspace (D-260, Q271).

## 2026-12-23 · 225 Language server fixes

- Fix: a rename right after a server starts no longer stops at the open files. When other files it searched still hold the old name, the result says so.
- Fix: gopls's edits to files that aren't open are accepted, and gopls sees Go's module cache.
- Fix: Java's server, jdtls, starts in the sandbox. It works offline: when a Maven plugin or dependency is missing, the message usually names it, and the user guide says how to download it.
- A server gets a file's text only while the agent may read that file.
- Your own `env` and options for a shipped server are added to the shipped ones.

## 2026-12-22 · Building at a release version

- JHarness builds at a version that isn't a `-SNAPSHOT` again. Since dependency checksums became required (178), Maven refused the project's own modules at a release version.
- The version is one property, `jharness.version` in the root `pom.xml`. The SBOM in each binary names it, and every native build checks that.
- Decision: building at a release version (D-258, Q269).

## 2026-12-22 · Fixes from the manual checks

- Fix: in a narrow terminal, the line that says a model request is being retried gets shorter instead of losing its end, so `Esc stops` stays readable.
- The README, which the agent also gets as its guide, says that `/view` prints two links: one that only shows the session, and one that can control it. The examples use Claude Opus 5.6.

## 2026-12-22 · Cache-read price of the 5.6 models

- Fix: cached reads on Claude Opus 5.6 and Sonnet 5.6 are priced at 0.05 times the input price by default, as Anthropic charges. They were priced at a tenth, so the cost shown was too high and `--max-cost` could stop a run too early. A profile that sets `cacheRead` isn't affected.
- Decision: cache-read price of the 5.6 models (D-256, Q267).

## 2026-12-22 · 222 A denied folder denies what it holds

- **Changed:** a folder that a `files.deny` path glob names (`a/vault`) is denied with everything in it. Before, the agent could read `a/vault/x` by its full path.
- **Changed:** `vault/`, `/vault`, `./vault` and `**/vault` mean what they do in `.gitignore`. Before, they denied nothing in calls by name. A trailing `/` denies a file of that name too.
- **Changed:** `a**b` crosses folders, so it also denies `a/x/b` and what it holds.
- A deny-listed link in a denied folder still hides the file it leads to.
- A tool file's `reads` globs match what they did before, and what they give back is read-only. **Changed:** on Linux with the home folder as the workspace, they no longer give back the home's credential files; use a workspace below the home. A file inside a folder denied as `v/` isn't given back either, as with `v` before.
- On macOS, a file that `reads` names now comes back when a deny-listed link leads to it, as on Linux.
- Nothing runs when a folder's listing fails half-way, since what it missed would stay readable.
- Fix: an empty glob in `files.deny` made every `rg` search come back empty. It now does nothing.
- Decision: a denied folder denies what it holds (D-255, Q266).

## 2026-12-22 · 214 A real-model signal

- `jharness -p ... --max-cost USD` stops a run once its model requests, subagents' too, have cost that much. The run ends with `stopReason` `max_cost`, exit code 1 and a `cost.limit_reached` event. Requests already under way still finish and count. The profile needs a `price`; without one the run doesn't start (exit 2).
- The evals grow from 6 tasks to 24, each with a hidden check and a recorded replay.
- A live eval workflow runs them with real Claude models weekly, on `release-*` branches and by hand, within a spend limit, and fails on a drop in score or when it can't reach a verdict. A release tag now needs a verdict from it, and a release test with a real model.
- Decision: a real-model signal (D-252, Q263).

## 2026-12-22 · 217 Build folders fully open to the agent

- **Changed:** in a real `node_modules` or `target` folder in the workspace, the agent's own calls read, write, edit, move and delete deny-listed files, and git output shows them. Processes already could (213).
- Listings and searches show them when their `path` is that folder or lies in it. From above, they may or may not.
- A link with such a name, another spelling (`Target`) and a path with `..` don't count. `~/.jharness`, the home's credential files and any folder `files.deny` names stay hidden there too.
- Decision: build folders fully open to the agent (D-251, Q262).

## 2026-12-22 · 216 Git output keeps hidden files out

- **Changed:** `api.git` `status`, `diff` and `show` leave out the names and text of files the agent can't read. Before, `show` of a commit that touched `.env` printed it. A rename shows only its visible side, a commit with only hidden changes keeps its header, and `commit`, `switch` and `pull` don't name hidden files. `log` is unchanged.
- `rev` takes commits. `show` also takes `REV:PATH` when the path isn't hidden; a file or folder by its hash and a range between two files are refused. A call that git can't filter safely is refused.
- **Changed:** with the home folder as the workspace, above it or mounted, the agent can't read, list, stage or change the home's credential files, such as `~/.aws`, `~/.netrc`, `~/.config/gh` and `~/.git-credentials`. A project's own `.netrc` is an ordinary file.
- Deny globs now match names with line breaks and names in another Unicode form, and on macOS in any case.
- A script the agent runs can still call git itself and read committed files (accepted risk F-25 in the threat model).
- Decision: git output and the home's credential files (D-250, Q261).

## 2026-12-22 · Dependencies

- Jackson 2.23.1, from 2.23.0. The other updates are build and CI tools.

## 2026-12-21 · 195 Colors in the slash commands' output

- `/help`, `/context`, `/model`, `/events`, `/diff`, `/todos`, `/mode`, `/thinking`, `/clear`, `/compact`, `/undo`, `/rewind`, `/stop` and `/close` use the theme's colors. With `NO_COLOR` or a dumb terminal the text is as before.
- `/context` shows the token count in the warning color from the point where automatic compaction starts for the window.

## 2026-12-21 · Tests

- The nightly comparison of Linux and macOS event streams no longer fails on the browser view's copies of events, which differ by OS as the events themselves do.

## 2026-12-21 · 213 Build folders out of the deny list's hiding

- **Changed:** deny-listed files in a real `node_modules` or `target` folder in the workspace are no longer hidden from processes, and those folders aren't held in place. With 210's rule, npm and pnpm failed to replace a package that holds a test key, and `mvn clean` left folders behind.
- `api.deleteFolder` deletes such a folder with the deny-listed files in it, and `/undo` brings them back.
- Hidden as before: deny-listed files elsewhere, and a folder `files.deny` names itself. A glob that only reaches into a build folder (`target/*.key`) hides nothing there.
- Decision: build folders out of the deny list's hiding (D-249, Q260).

## 2026-12-21 · 212 Keep the agent out of the JHarness home

- **Changed:** the agent can't read, list, write, stage, delete, move or mount anything in `~/.jharness`, whatever the workspace is. Before, a workspace at the home folder or above it made your settings, keys and sessions ordinary files. A folder that holds `~/.jharness` can't be staged, deleted or moved either, so `git add .` at the home is refused.
- On Linux, no process runs when `~/.jharness` is a link and the workspace holds that link, or when the folder is missing and a process could make it. The message says why.
- The agent's file calls open the path they checked without following a link, so a folder swapped for a link in between is refused. A write replaces the file: a hard link's other names keep the old text.
- Fix: on Linux, processes run with the home folder as the workspace; before, the sandbox reported itself unavailable.
- Fix: a folder `rg` can't read no longer fails the whole listing; the listing is marked `truncated`.
- Decision: the agent stays out of the JHarness home (D-248, Q259).

## 2026-12-21 · 182 Unused code, a formatter and golden tests

- CI fails on Java code that nothing uses, unless an allowlist gives the reason. 41 unused members are gone.
- palantir-java-format formats all Java code, and CI checks it.
- Golden tests compare the event stream of recorded runs and fixed terminal screens with checked-in files.
- Decision: unused code, a formatter gate and golden tests (D-218, Q229).

## 2026-12-21 · 183 Deterministic simulation

- Timed waits in the session and the terminal UI read a clock that tests can hold still and move, so those tests don't depend on the machine's speed. No change in behaviour.
- Decision: deterministic simulation (D-219, Q230).

## 2026-12-21 · 181 Model-based tests

- Seeded tests make random sequences of turns, questions, queued messages, Esc and subagents, and compare the real session with a small model of it. A TLA+ model of the same flow is checked in CI.
- Fix: Esc on your turn no longer starts an automatic turn at once when a background subagent's reply waits.
- Fix: Esc right after you answer a question stops the turn; it was dropped before.
- Fix: a late Esc no longer fails the queued message's turn with an error.
- Decision: model-based tests (D-217, Q228).

## 2026-12-20 · 206 Logging model-call bodies

- `"logBodies": true` in a model profile, or `jharness --log-model-bodies` for one run, writes each model request and its raw response to `<session>.bodies.jsonl` beside the session log. Off by default. Only your own settings or the flag turn it on, not a project's.
- `jharness log SESSION --bodies` shows them under their events.
- The file has mode 0600 and holds your prompts, the files the agent read and the replies, so delete it after debugging. Secret headers and known keys are redacted; part of a key that a reply repeats can remain. A body over 8 MiB is cut, and the file stops at 256 MiB.
- The agent can't read it: `*.bodies.jsonl` joins the built-in deny list.
- Decision: logging model-call bodies (D-235, Q246).

## 2026-12-20 · 211 The website's step flow and API list

- The page in `website/` shows how one step runs as six lanes, and lists every `api` method. CI keeps the list in step with `docs/api.md`.

## 2026-12-20 · 210 Folders on the way to a hidden file stay in place

- Security fix: a process could move or lock the folder of a deny-listed file, so that it, or a run starting at that moment, read the file.
- **Changed:** a process can't rename or remove a folder between the workspace and a hidden file; on Linux it gets `Device or resource busy`. On macOS it can't `chmod` one either. Files inside still change as before, but on Linux a direct rename or hard link across such a folder's edge fails; `mv` copies instead.
- A folder JHarness can't read is hidden from the process whole. More than 2,000 hidden files and held folders together refuse the run.
- Decision: hidden files a child can't move out of sight (D-247, Q258).

## 2026-12-20 · 205 One-hour prompt cache

- A Claude profile's `"promptCacheTtl": "1h"` keeps the prompt cache for an hour instead of 5 minutes. A 1-hour write costs 2 times the input price against 1.25 times, so it pays off only with pauses over five minutes. `"5m"` stays the default, and those requests are unchanged.
- **Changed:** the default price of cached reads, used when `price` has no `cacheRead`, is 0.05 times the input price on Opus 5.5 and Sonnet 5.5 and 0.025 times on Fable and Mythos 5.1 and later. It was a tenth for every model, so JHarness showed too high a cost.
- `price` takes `cacheWrite1h`. The banner and `/model` show the 1-hour cache.
- Decision: one-hour prompt cache (D-234, Q245), with its prices corrected (D-245, Q256).

## 2026-12-19 · 201 Files given back to a tool are bound by descriptor

- Security fix, Linux: a link swapped in as a process starts can't make a tool's `reads` entry or a `processes.readable` folder show a hidden file.
- **Changed:** this needs bubblewrap 0.8 and glibc 2.34. With an older one, such as Ubuntu 22.04's bubblewrap 0.6, JHarness says so at start and a tool with `reads` doesn't run. `processes.readable` folders still work, without the protection.
- Decision: spec 201's defaults (D-246, Q257).

## 2026-12-19 · 200 Listing and viewing pull requests

- `api.git({op: "prList"})` lists a repository's open pull requests. `api.git({op: "prView", number})` shows one with its state, checks and review status. Both work on GitHub, GitHub Enterprise Server, GitLab, Gitea, Forgejo, Bitbucket Cloud and Bitbucket Data Center.
- They are reads: they never ask, plan mode allows them and offline mode refuses them. Without a mapped token they read public repositories only.
- **Changed:** a token in `git.credentials` that has a space, a control character or a non-ASCII character inside it stops start-up, and the message names the secret.

## 2026-12-18 · 204 Compaction below a price tier

- A profile's `price` can list up to four `tiers` for models that charge more past a prompt size, such as Claude Haiku 5.5 past 100,000 input tokens. Each request is priced at the tier its prompt reached.
- With tiers, automatic compaction keeps requests 5% below the first one. `"compactBelowTier": false` keeps the whole window. Profiles without tiers compact as before.
- A profile can set its own `compactAt` (0.5 to 0.95). `/context` says where compaction starts and why.
- Decision: compaction below a price tier (D-233, Q244) and its defaults (D-243, Q254).

## 2026-12-18 · 203 Non-blocking file opens

- A named pipe, device or socket swapped in for a file is refused at once in writes, `api.code` edits, `/undo` and `/diff`. With 180's timed opens, a process that kept doing this could block them until a restart.
- On Linux these opens need `/proc`; without it they are refused.
- Decision: non-blocking file opens (D-242, Q253).

## 2026-12-18 · 202 Flaky tests fixed at the cause

- Fix: the egress proxy no longer answers a connection while it closes.
- Fix: stopping a served process frees its port before the stop returns.
- Fix: a language server that is still starting no longer outlives the session.
- Tests are never retried. CI names each test that failed and then passed when its job ran again.
- Decision: tests are never retried (D-239, Q250).

## 2026-12-18 · 207, 208 The jharness.dev website

- `website/` holds a one-page static site with light and dark modes. CI checks its facts against the repository. Publishing it is a later step.
- It shows two short videos of the same task in the terminal UI and the browser view. The scripts that record them are in `scripts/demo/`.
- Decision: the website (D-236, Q247) and its videos (D-237, D-238, D-241; Q248, Q249, Q252).

## 2026-12-18 · 162 Testing docs in one place

- `docs/testing/` holds every testing doc, with an index of each kind of test, CI job and check script. A lint check keeps it complete.
- The macOS queue watchdog reports a failed GitHub API call as unknown instead of failing.
- Decision: testing docs in one place (D-198, Q209).

## 2026-12-17 · 199 License notices for the release binaries

- `THIRD-PARTY-NOTICES.md` lists every library in the binaries with its license and copyright, and `third-party-licenses/` holds the license files. CI fails when they don't match the build.
- The archives carry them. `install.sh` puts them in `share/doc/jharness` beside the install folder (`JHARNESS_DOC_DIR` changes that), and Homebrew in its doc folder.
- Decision: license notices (D-230, Q241).

## 2026-12-17 · 180 Edits through the language servers

- `api.code` renames a symbol in every file that uses it, organizes a file's imports, and lists and applies a server's quick-fixes and refactorings. It uses the language servers that already report diagnostics (166).
- JHarness applies the edit, not the server: all of it or none, after the same path checks as the agent's own edits and one question with the whole diff. `/undo` brings the files back. A fix that runs a server command asks as a build does.
- `/undo` says what to move away or clear first when it can't restore a file.
- Fix: late diagnostics for an older version of a file no longer replace newer ones.
- Decision: syntax-tree edits through the language servers (D-229, Q240), and finishing a partial undo (D-240, Q251).

## 2026-12-16 · 197 A process sees only named folders on Linux

- **Changed:** a sandboxed process on Linux no longer sees the whole disk read-only. It sees the system folders, its toolchain (from `PATH`, `JAVA_HOME` and the like), a few files of your home such as `~/.gitconfig`, its caches and the workspace. A Unix socket anywhere else can't be reached.
- `"processes": {"readable": ["~/.sdkman"]}` in your own settings adds folders. When a run fails on a folder it doesn't see, the log has `process.unlisted` with the path, and a build's result has a hint.
- Decision: a child's root from an allowlist (D-227, Q238).

## 2026-12-16 · 173 Bitbucket pull requests

- `api.git({op: "pr"})` opens pull requests on Bitbucket Cloud and on a Bitbucket Data Center named in `git.hosts`. App passwords aren't supported.
- Decision: Bitbucket pull requests (D-228, Q239).

## 2026-12-16 · 198 Ten more themes

- Ten more built-in themes for the terminal and the browser view: six dark (SynthWave '84, Vue Theme High Contrast, Slack Theme Dark Mode, Solarized Dark, Best Themes Darcula Darker, Poimandres) and four light (PowerShell ISE, GitHub Light, Gruvbox Material Light, Firefox Light).
- Each theme sets every role and comes from the theme's own MIT-licensed JSON, with a credit. FlatUI is left out because its license (CC BY-NC-SA 4.0) doesn't fit.

## 2026-12-16 · 186 Fixes from release test round 3

- Maven works again on Linux for users with a `~/.m2/settings.xml`: it gets the session's settings file as its user settings, and a hidden file now reads as empty instead of refusing every read (which also stopped Yarn on a hidden `~/.yarnrc.yml`).
- The browser view drops its token from the address bar after it loads.
- The proxy's summary of refused requests without proxy credentials names the likely cause. The low findings F-02 to F-07 are fixed, and an architecture test keeps the isolate classes free of process, network and MCP code.
- Decision: release test round 3 fixes (D-222, Q233).

## 2026-12-16 · 196 One name for a subagent in the message box

- The browser view's message box shows a custom agent as `adversarial-reviewer (sub-1)` in its To select and its placeholder, as the View's Agent select already did. Sending is unchanged.

## 2026-12-16 · 193 Test gaps from an outside analysis

- Process output is redacted as it arrives, before any cut, so a secret across the 1 MiB cut no longer leaves a piece in a result or in `process.completed`. A live process's stderr is redacted too.
- A fast-forward merge (`pull`, `switch` with `update`) no longer runs the repository's `gpg.program`, and fetch no longer runs `core.alternateRefsCommand`.
- The egress proxy sets the `Host` header itself and refuses duplicate, signed or negative `Content-Length`s.
- Decision: test gaps from an outside analysis (D-225, Q236).

## 2026-12-16 · 194 Children can't reach services outside the sandbox

- On Linux a sandboxed child no longer reaches Unix sockets bound outside the sandbox, such as the session bus, the system bus and container engines. On macOS it may look up only the Mach services the shipped tools need.
- A tool that needs a blocked service fails with a hint naming what is blocked.
- Decision: children can't reach services outside the sandbox (D-226, Q237).

## 2026-12-16 · 187 Fewer requests to Maven Central from CI

- CI keys its Maven cache on the artifact pins, uses fixed plugin versions (a lint check keeps them fixed) and turns off the prefix-list download, so runs stop failing on HTTP 429 from Maven Central.
- CI reads Google's copy of Maven Central first, with Central as the fallback. Every artifact stays pinned by SHA-256.
- Decision: fewer requests to Maven Central from CI (D-223, Q234).

## 2026-12-15 · 184 Keychain block on macOS

- A sandboxed child on macOS (a trusted project's build, an MCP server) can no longer read keychain items or `~/Library/Keychains`.
- A tool that kept its token in the keychain gets a hint, and the user guide names the other ways to pass it.
- Decision: keychain block (D-220, Q231).

## 2026-12-15 · 185 npm through the proxy on Ubuntu

- npm 9 from Ubuntu's packages no longer fails with `407 Proxy Authentication Required`: on Linux the sandbox's bridge adds the run's own `Proxy-Authorization` to a request that comes without it.
- The proxy logs every request it refuses or fails as a `network.*` event.
- Decision: proxy credentials for tools that don't send them (D-221, Q232).

## 2026-12-15 · 170 Differential tests

- The same recorded sessions run through the JVM build and the native binary in every PR's native job, and nightly through the Linux and macOS binaries, with their normalised event streams compared. A native-only gap fails the build.
- A golden test reads session logs written by earlier releases through today's `jharness log`, so a reader change can't make an old log unreadable.
- Decision: differential tests (D-206, Q217).

## 2026-12-15 · 169 Load tests

- A nightly native load test on Linux and macOS runs the most background subagents, huge process output, a 10 MB file, a multi-megabyte reply, eight browsers watching and an MCP server with hundreds of tools. It checks latency, memory, threads, file descriptors and how fast a typed key shows.
- It found eight bugs; each is fixed with a test first.
- Decision: load tests (D-205, Q216).

## 2026-12-15 · 179 Hardening follow-ups

- Hooks, commands, plugins, tool definitions and the status line script get the same owner check as agents, skills and functions: owned by the user or root and not writable by others, with one wording. Group-writable files stay allowed.
- `rg` no longer walks the workspace for deny-listed files, as git doesn't.
- The browser's plugins pane shows **Reload plugins** even when no plugin is loaded.
- Decision: hardening follow-ups (D-215, Q226).

## 2026-12-15 · 178 Supply chain

- `install.sh` checks the release's build attestation with `gh` and refuses a failing one; an option requires it.
- Every Maven artifact is pinned by SHA-256 and checked on every build, with a script to refresh the pins and a CI job that names a missing or changed one. CI also builds the jars twice from the same commit and compares them byte for byte.
- Decision: supply chain (D-214, Q225).

## 2026-12-15 · 168 Contract tests

- Each protocol JHarness speaks is written down as data under `contracts/`, taken from the provider's public docs: Anthropic Messages, OpenAI-compatible chat completions, MCP 2025-06-18, the event stream and the GitHub pulls API. JHarness's code and every test fake are checked against them.
- The contracts found two real mismatches in JHarness, now fixed, and drift in most fakes.
- Decision: contract tests (D-204, Q215).

## 2026-12-15 · 164 Checks after edits

- A `checks` setting runs tool calls by itself: `afterEdit` after a step that changed matching files, and `beforeDone` when a turn would end, going on at most `maxContinues` (2) times. Their failing lines go back to the model.
- A `postTool` hook may return `{message}`, which the model reads with the step's result. `/checks` shows the checks and their last results, and turns them off or on for the session.
- Decision: the edit feedback loop (D-200, Q211).

## 2026-12-14 · 176 One event level list

- The terminal's `/events` and the browser view use one list, `none · steps · details · all`. The host stamps each event with its level, and both sides only compare it with the choice. The browser's two checkboxes become an **Events** select.
- `/follow all` shows main and every subagent in one live stream with each subagent's lines tagged, and the prompt stays live. Esc goes back to the main view.
- Decision: one event level list (D-212, Q223).

## 2026-12-14 · 167 Hook from a rule

- `/hook-from-rule [N|TEXT] [--project]` turns a rule from the instruction files into a hook. The model drafts the hook with calls it must block and allow, and the host tests them in the hook sandbox.
- The file is saved only after the user says yes. A rule a program can't check gets a plain answer, and hooks stay start-only, so it says to restart.
- Decision: hook from a rule (D-203, Q214).

## 2026-12-14 · 160 SpotBugs triage

- SpotBugs with FindSecBugs now gates every pull request. Of its 366 findings, 25 are fixed and 341 sit in a filter where each entry names the class, members and pattern with its reason.
- Triage fixed two backtracking regular expressions on untrusted input (a project's requirements file and the model's reply) and a line-splitting gap that let pip read an option line the check never saw.
- Decision: SpotBugs as a gate (D-196, Q207).

## 2026-12-14 · 166 Language-server diagnostics

- After a step that changed files, their errors and warnings from a language server are appended to the step's result. Shipped entries cover Java, TypeScript, Go and Python and apply when their program is on `PATH`; the user's `languageServers` setting adds or replaces them.
- A server starts on the first edit of a file it checks, in a trusted project, in the OS sandbox without network and within limits. `/lsp` shows the servers and turns them off or on.
- Decision: language servers as a process kind (D-202, Q213).

## 2026-12-14 · 172 More git hosts for pull requests

- `api.git({op: "pr"})` also opens pull requests on GitHub Enterprise Server, GitLab (merge requests, `Draft:` titles) and Gitea or Forgejo, one adapter per product. The remote's host picks the adapter; a self-hosted host is named in `git.hosts`.
- The call and its result stay the same. Tokens still come from `git.credentials` and go only to that host's API through the egress proxy.
- Decision: more git hosts (D-208, Q219).

## 2026-12-14 · 158 Performance benchmarks in CI

- Every native job measures start-up to first output, isolate creation, the first isolate run and a replayed turn's time and peak RSS, and shows medians in the job summary.
- A run fails only on a clear slowdown against the target's checked-in baseline, or at the hard limits (start-up under 2 s, isolate creation under 300 ms). A documented command takes a run's numbers as the new baseline.
- Decision: performance benchmarks in CI (D-194, Q205).

## 2026-12-14 · 165 Instruction files in subfolders

- When an agent first reads, writes, lists or runs a tool in a subfolder, JHarness reads that folder's instruction files and each parent's, once per agent. They arrive as a labelled message with that step's result, so the prompt cache is kept.
- A dim step line and an `instructions.loaded` event say so, and `/context` lists them. `"folderInstructions": false` turns it off.
- Decision: instruction files in subfolders (D-201, Q212).

## 2026-12-14 · 159 Soak test

- `scripts/soak.py` drives one native TUI session with recorded replies for hundreds of turns over JS, files, `rg`, git, the proxy, subagents and MCP. It fails on sustained growth in memory, file descriptors, threads, child processes or temporary files, or on anything left at exit.
- It runs nightly on Linux and macOS for 5 minutes, and longer by hand.
- Decision: a nightly soak test (D-195, Q206).

## 2026-12-14 · 175 Reloading extensions

- `/plugins reload` starts new plugins, restarts changed ones and stops removed ones, under the same trust rules as the start. `/extensions reload` does the same for MCP servers, tool definitions, instruction files and the status line script.
- Every "not loaded" message says why (added after start, broken, untrusted, plugins off) and what loads it. `/c-` commands pick up changes by themselves.
- Decision: extensions changed while running (D-211, Q222).

## 2026-12-14 · 174 Collapsible browser menu

- Every section of the browser view's menu (View and Session too) is a `▸ Title` that starts closed. Each section's open state, the plugins pane's too, is remembered per browser, and Settings' **Reset to defaults** closes them.
- The session's working or idle moves to the header, the dictation key moves to the Settings panel, and the gear becomes a cog.
- Decision: collapsible menu sections (D-210, Q221).

## 2026-12-14 · 163 Chaos tests

- Fault-injection tests make model servers, MCP servers, the proxy's upstreams, child processes, the disk and subagents fail at the socket, pipe, process and file. They check the documented retry, a clear message, no hang, a valid session log, a live prompt and nothing left running.
- They found eleven bugs, each fixed with its failing test first. Closing a session now kills a child's whole process tree.
- Decision: chaos tests (D-199, Q210).

## 2026-12-14 · 177 Sandbox hardening

- Sandboxed children can't read other tools' credential files under the home (`~/.git-credentials`, `~/.npmrc`, `~/.m2/settings.xml` and more), nor workspace files on the deny list such as `.env`. Git is excepted.
- A user's own tool definition can give one file back read-only, and a build that fails on a hidden file gets a hint.
- User agents, skills and saved functions that others can write, or that another user owns, are refused.
- Decision: sandbox hardening (D-213, Q224).

## 2026-12-14 · 171 Model errors in plain words

- A failing model names the profile and server (`qwen at localhost:1234`) and says what happened per cause, with the status in parentheses. Retries show as one line in the waiting line, updated in place.
- `/model` during a turn and Esc read plainly too.
- Decision: model failures in plain words (D-207, Q218).

## 2026-12-13 · 161 Threat model

- `docs/threat-model.md` lists assets, trust boundaries, six attackers and threats `T-NN`, each naming the tests that prove its mitigation, or marked as a gap with a follow-up.
- A JVM test reads the file and fails when a named test no longer exists. The cheap gaps got tests.
- Decision: a written threat model (D-197, Q208).

## 2026-12-13 · 157 jqwik replaced

- The 11 property tests are plain JUnit tests over a small seeded helper: edge cases first, then a fixed number of tries from a fixed seed printed on failure. jqwik is gone because it prints instructions to coding agents into test output.
- Decision: replace jqwik (D-193, Q204).

## 2026-12-13 · 154 Typing during questions

- No key typed around a question is lost or reordered: the Esc watcher that `/answer`, `/switch`, `/follow` and a subagent's turn use now keeps every key but Esc. Keys typed after the answer also stay.
- Keys typed ahead of a question never act on it.
- Decision: typing during questions (D-190, Q201).

## 2026-12-13 · 156 SonarQube Cloud dropped

- SonarQube Cloud is gone from CI after its trial (the job, its settings and the plugin), and every CI check gates a merge.
- Every GitHub Action is pinned to a full commit SHA, and a lint check keeps it so. Four small resource and correctness bugs it found are fixed.
- Decision: drop SonarQube Cloud (D-192, Q203).

## 2026-12-12 · 151 Plugin rows no longer blank

- A TUI plugin row is no longer left blank under load: every draw of the status area goes through one class that tells JLine what is really on screen when the area grows or after a clear.
- Decision: status area redraw (D-187, Q198).

## 2026-12-12 · 153 Local reviewer timeouts

- The local reviewer's input is sized for about 3 s per review on the machine it runs on, measured by two calibration reviews after each load, and cut to the start and end of the text.
- The helper restarts when a review times out, so a timed-out request no longer slows the next ones. The project folder is out of the helper's sandbox.
- A subagent's reviews keep the user's real request during auto turns, and `/reviewer` summarises timeouts correctly.
- Decision: the local reviewer's input and timeouts (D-189, Q200).

## 2026-12-12 · 152 Agent names in the terminal

- A subagent that runs as a custom agent goes by its name, name first, in the prompt (`tester (sub-27)> `), the `/switch` line, the status line and its start and done lines. Others keep `sub-N`.
- After `/switch` to a finished subagent, the terminal now shows its last reply instead of its status.
- Decision: agent names in the terminal (D-188, Q199).

## 2026-12-12 · 155 Green nightly

- The nightly `native future defaults` job gets CI's host setup (a usable npm, Go), and its native builds and runs report each outcome in the summary instead of failing the job.
- New tests cover the permission gate's newer code, so the mutation job passes again.
- Decision: a green nightly (D-191, Q202).

## 2026-12-12 · 150 Tools in a project's subfolder

- A tool definition may declare `"folder": {"description": "..."}`. Every operation then takes `folder`, the workspace folder it runs in: `api.tool("go", {op: "vet", folder: "api"})`.
- One session can build several apps in one project, such as a Go module in `api/` and a Node app in `web/`. Every shipped tool but gofmt declares it.
- Decision: a folder for tools (D-185, Q196).

## 2026-12-12 · 147 Live dictation in the terminal

- The dictation key is the setting `ui.dictationKey`: a Ctrl+letter the terminal reliably sends and nothing else uses. Ctrl+G stays the default.
- While the user speaks, rows under the dictation line show the text, final in the text color and the draft tail dimmed. On stop the whole text goes into the prompt at the cursor, and nothing is sent. Esc cancels.
- Decision: terminal dictation key and live text (D-182, Q193).

## 2026-12-12 · 149 Add and remove packages

- npm, pnpm, Yarn, uv and Cargo get `add` and `remove` operations, so the agent changes dependencies with the tool, not by editing `package.json`, `pyproject.toml` or `Cargo.toml`.
- Only a registry package can be named; no package's code runs. A start replaces each tool file the user never edited and names each edited one with the command that adds the new operations.
- Decision: add and remove packages (D-184, Q195).

## 2026-12-12 · 148 Closing idle subagents

- `api.stopAgent` now also closes an idle subagent, and `api.agents()` says how long each has been idle. The prompt tells the model when reusing one pays.
- The user closes idle subagents with `/close` in the terminal and a **Close** button on the browser's agent cards.
- Decision: closing idle subagents (D-183, Q194).

## 2026-12-12 · 145 Dictation in the browser view

- The control link's message box gets a microphone button and a dictation key. The browser records and streams to the user's own JHarness, which transcribes with the same local whisper.cpp as the terminal.
- While the user speaks, a strip above the box shows the text, final in the normal color and the draft tail dimmed. On stop the whole text goes into the box at the cursor, and nothing is sent. Esc cancels.
- Decision: dictation in the browser view (D-180, Q191).

## 2026-12-12 · 144 AGENTS.md

- JHarness reads the repository's `AGENTS.md` by default, before its own `JHARNESS.md`, which stays last. The `instructions` setting lists the files, and each model profile may set its own list.
- Switching to a profile with another list rebuilds the system prompt and says so in one line.
- Decision: instruction files (D-179, Q190).

## 2026-12-12 · 146 Settings panel in the browser view

- Theme, Font, Size and Line spacing move to a **Settings** dialog opened from a gear in the header, with a reset for those preferences and one for the pane widths. The menu keeps the filters, session controls and panels.
- Decision: a settings panel (D-181, Q192).

## 2026-12-12 · 143 Reviewer timing and /reviewer

- `review.verdict` and `review.failed` carry `durationMs`, `inputChars` and, when the request waited, `waitedMs`.
- `/reviewer` shows the reviewer, its state and settings, and how this run's reviews went, with a plain hint when timeouts dominate. It reads the session log and sends nothing.
- Decision: reviewer timing and `/reviewer` (D-178, Q189).

## 2026-12-12 · 142 Font, size and line spacing in the browser view

- The browser view's menu picks the font (System, Helvetica / Arial, Georgia, Verdana or Monospace; system fonts only, no web fonts), the size (Small to Largest, 13–21 px) and the line spacing (Compact, Normal or Relaxed).
- Code stays monospace and follows the size and spacing. The defaults look as before, and the choices are remembered per browser.
- Decision: font, size and line spacing in the browser view (D-177, Q188).

## 2026-12-11 · 140 The model on the agent cards

- Each agent card in the browser view starts its second row with the model profile its subagent runs, `opus · 8 steps · 23s`, with `profile (model-id)` in the tooltip.
- The model is fixed when the subagent starts, so a later `/model` for main relabels nothing. The watch link's start line names the model too; the TUI's `/agents` is unchanged.
- Decision: the model on the agent cards (D-175, Q186).

## 2026-12-11 · 141 The main view shows only the main agent

- The terminal's main view shows only the main agent's own output, as the browser's "main" filter does. A subagent gets one line there, `▸ [sub-1] started: TASK (/follow sub-1 to watch)`, plus its questions, a question's timeout and the git token notice.
- A subagent's steps, diffs and end show in `/follow sub-N`, now also for a foreground subagent during the main turn, and in `/agents sub-N`.
- The browser's "main" filter now also shows subagents' start lines and questions.
- Decision: the main view shows only the main agent (D-176, Q187).

## 2026-12-11 · 139 Todos as a list in the browser view

- The browser view shows a todo list as the terminal does: a `▸ todos (N/M done)` header (with the subagent's name), then one row per item, `✓` done (dim), `▸` in progress or `☐` pending. Long items wrap under their text. Before, the list ran on one step line.
- The menu's Todos panel uses the same marks and colors.
- Decision: todos as a list in the browser view (D-174, Q185).

## 2026-12-11 · 138 Faster CI

- Each target's checks run as parallel jobs (JVM tests, one job per native image, the local reviewer and package), gated by a job named after the target. Every check still runs and gates; a pull request's macOS build went from about 40 to 17–19 minutes, Linux from 17–25 to 9–11.
- SonarQube Cloud runs in its own job, still as a report.
- The macOS queue watchdog waits while other runs hold the macOS runners, and a run that never got a runner is rerun, twice at most.
- Decision: faster CI (D-173, Q184).

## 2026-12-11 · 134 Git token setup

- A fetch, pull, push or clone that needed credentials or had them refused says how to set up a token: the exact `git.credentials` key, the secret in `~/.jharness/secrets` or the environment, the permissions and the restart. `pr` and GitHub's 401 and 403 say the same. The TUI shows a notice, and no token is ever shown.
- `api.help("jharness")` has a "Git tokens" part, so the agent can explain it.
- `git.credentials` keys may be `HOST`, `HOST/OWNER` or `HOST/OWNER/REPO`; the most specific match wins. git gets only that one token, for the remote's URL; before, every host's token went with every run. A remote URL with a user name or password in it is refused.
- `/extensions git` lists the keys and their secret names.
- Decision: git token setup (D-169, Q180).

## 2026-12-11 · 137 Branch in the status line

- The status line's `workspace` item shows the git branch, `menu.stream (master)`, or the short commit of a detached HEAD. Outside git nothing changes; a name over 32 characters ends in `…`. On by default.
- It follows the agent's `api.git` calls and outside switches (checked every 2 s). The browser view's header shows it too.
- Status line scripts get `s.branch` and `s.detached`, and `session.started` carries them.
- Decision: the branch in the status line (D-172, Q183).

## 2026-12-11 · 135 Consistent pull request result

- `api.git({op: "pr"})` also returns git's result fields, as the other git operations do: `exitCode` 0, an `output` line (`opened pull request #5: URL (HEAD → BASE)`), `truncated`, `timedOut` and `durationMs`. Its own fields and the `github.pr_created` event are unchanged.
- Before, an agent read an opened pull request as "exit undefined" and nearly opened a second one.
- Decision: a consistent pull request result (D-170, Q181).

## 2026-12-11 · Tests

- A background process test waits for the process to end instead of a fixed 2 s, so it passes on a busy machine.
- The browser view's footer observer sets its size in the next frame, as the header's does; specs 128 and 133 had broken `master`'s viewer test together.

## 2026-12-11 · 128 Plugins

- Plugins, the ninth kind of extension: a folder in `~/.jharness/plugins/NAME/` or a trusted project's `.jharness/plugins/NAME/` with `plugin.json` and `plugin.js`. A plugin runs in its own isolate on the events it names, keeps a display, emits `plugin.NAME.*` events and offers actions.
- Its `api` calls go through the same permission checks as the agent's: only the methods it lists, no starting, messaging or stopping agents, none in plan mode, and its questions take yes or no.
- It never talks to the agent: a "send" action only fills the prompt or the browser's message box for you to send.
- TUI: rows under the prompt, `/plugins` and `/extensions plugins`, and `--no-plugins`; the trust question lists a project's plugins. Browser: a resizable plugins pane on the right, with actions and on/off on the control link. Example: `examples/.jharness/plugins/changes/`.
- Decision: plugins (D-167, Q178).

## 2026-12-11 · 136 Switch with update

- `api.git({op: "switch", branch, update: true})` fast-forwards the local branch to its upstream as the last `fetch` left it, then switches. No fetch runs inside it, so it works offline and the question names the move: `git switch master (fast-forward to origin/master: 6 commits)`.
- It is refused, and nothing moves, when the branch is ahead or has diverged, has no fetched upstream, or is checked out in another worktree. `.jharness/` is checked against the end state before any ref moves.
- A plain `switch` refused for `.jharness/` suggests `update: true` when the upstream's `.jharness/` matches.
- Security fix: a plain `switch` to a branch that exists only on a remote skipped the `.jharness/` check. It now checks it.
- Decision: switch with update (D-171, Q182).

## 2026-12-11 · 133 Browser view follows the conversation

- The browser view follows a streaming reply as the TUI does, including the reply that ends the turn. Before, it scrolled only when a new line was added, and could stop following for good.
- Scrolling up (wheel, touch, PageUp, ArrowUp, Home) stops following; scrolling back to the bottom or End resumes it.
- A "Jump to latest" button above the message box shows when new content arrives out of view.
- Decision: the browser view follows the conversation (D-168, Q179).

## 2026-12-10 · 132 A saved project rule answers before the reviewer

- Fix: answering "always for this project" to the action reviewer's question saved a rule that never took effect, so the same action asked again.
- A rule saved for this project now answers before the reviewer's model, in every mode: a covered action skips the model and logs `review.skipped`. The reviewer's rule checks still run and may still ask; plan mode and CONFIG questions are unchanged.
- Decision: a saved project rule answers before the reviewer; changes D-031's order (D-166, Q177).

## 2026-12-10 · 131 Agent cards in the browser view

- The control link's Agents panel shows one card per subagent instead of a run-on line: name and a status pill (running, waiting, done, stopped, failed), the custom agent, steps and elapsed time, and the task in two lines with more/less.
- While it runs, a card shows the current step or the waiting question; once finished, the reply's first line. Show and Stop buttons.
- Running and waiting agents come first, then the newest.
- Decision: agent cards in the browser view (D-165, Q176).

## 2026-12-10 · 129 Prompt history per project

- The TUI's prompt history is kept per project, in `~/.jharness/projects/<folder>/history` (0600), so Up and Ctrl-R in one project don't bring back another's prompts.
- The old shared `~/.jharness/history` is no longer read and is left alone; the user guide says how to remove it.
- Decision: prompt history per project (D-163, Q174).

## 2026-12-10 · 130 Resizable menu in the browser view

- Drag the menu's inner edge to resize it, from 160 px to half the window; double-click resets it to 280 px. The width is remembered per browser.
- With the keyboard, the edge takes focus: Left and Right move it 16 px, Home and End go to the limits.
- Decision: a resizable menu in the browser view (D-164, Q175).

## 2026-12-10 · 118 More build tools: pnpm, Yarn, uv, pip, pytest and Cargo

- Six new shipped tool definitions: pnpm and Yarn (`install`, `test`, `run`, `dev`), uv (`sync`, `lock`, `venv`, `test`), pip (`install -r FILE`, only into a virtualenv, wheels only), pytest, and Cargo (`build`, `check`, `test`, `clippy`, `fmt-check`, `fetch`).
- None runs install scripts or downloads package managers, Pythons or toolchains; caches live under `~/.cache`.
- Your own definitions may use a wrapper up to three folders below the project root, such as `.venv/bin/pytest`. A tool whose program isn't installed takes one line in the system prompt.
- Docker and make are left out: Docker's socket is root-equivalent and skips the egress proxy, and make runs its recipes through a shell.
- Decision: more build tools (D-152, Q163).

## 2026-12-10 · 127 Syntax highlighting in the TUI and the browser view

- Code blocks in replies, the agent's code among them, are highlighted in the TUI and the browser view: JS/TS, Java, Python, shell, JSON and diffs.
- Colors come from the active theme's five new optional roles (`keyword`, `string`, `number`, `comment`, `function`); built-in themes use their published syntax colors, and user themes fall back to existing roles.
- Decision: syntax highlighting (D-162, Q173).

## 2026-12-10 · 126 Routine step lines in the browser view are details

- A "details" checkbox under View, off by default and remembered per browser, hides routine lines the TUI doesn't show: approvals nobody was asked about, a foreground process's exit 0 or silent exit 1, and successful api calls. Before, one `api.git` call took four lines.
- Questions, denials, failures, background processes, diffs and step errors still show. Events and the log are unchanged.
- Decision: routine step lines in the browser view are details (D-161, Q172).

## 2026-12-09 · 125 The slow-terminal buffer works again with JLine 4

- Fix: since JLine 4.7.1, a terminal that stopped reading could stall the agent again; spec 103's 8 MiB buffer wasn't used. It wraps JLine 4's terminal now, on Linux and macOS.
- Decision: the slow-terminal buffer wraps JLine 4's terminal (D-160, Q171).

## 2026-12-09 · 123 TUI fixes from release test round 2

- Fix: making the window taller no longer erases the end of the reply.
- Fix: the waiting line hides while a question waits for you.
- Fix: closing the terminal no longer prints a crash report, and Ctrl-C on a typed line drops it once, marked ` ^C`.
- Fix: a queued message shows when it is sent, just above its reply, not in the middle of the turn. Trust and tools questions, start-up errors, notices and step errors wrap at word boundaries; "1 line" and "1 step" are singular.
- Decision: TUI fixes from release test round 2 (D-158, Q169).

## 2026-12-09 · 121 Themes for the TUI and the browser view

- Six built-in themes besides `default` (unchanged): Dracula, Night Owl and Catppuccin Mocha (dark); Catppuccin Latte, Ayu Light and Solarized Light (light).
- Your own themes: `~/.jharness/themes/NAME.json` with `#rrggbb` colors for any of 12 roles, the rest from a `base` theme. A broken theme falls back to `default` with a notice.
- `/theme` lists and switches themes and saves `ui.theme`. The TUI uses 24-bit color when the terminal says it supports it, else the nearest of 256; the terminal's background stays its own, and a switch colors new output only.
- The browser view has a Theme picker in its menu that follows the terminal unless you choose another.
- Decision: themes (D-155, Q166).

## 2026-12-09 · 124 git and diffs: pull requests per mode, git-style line counts, a refused GitHub host

- `pr` asks in `ask` and `accept-edits` and not in `auto`, as spec 114 says; the user guide said it always asks and now names the modes.
- Fix: a diff of a one-line file shows `@@ -0,0 +1 @@` and no empty `+` line; a missing final newline shows `\ No newline at end of file`.
- Fix: when the egress proxy refuses `api.github.com`, `pr` says so and how to allow it with `/network allow`, instead of "Tunnel failed, got: 403".
- Decision: pull requests per mode, git-style diffs, a refused GitHub host (D-159, Q170).

## 2026-12-09 · 120 One answer per question across the terminal and the browser

- Fix: a browser could be told "Answered." while a line typed in the terminal at the same moment was the answer used.
- Each question takes exactly one answer, from the terminal, the control link or a paired browser: the first wins. A later one is told who answered and how, and the terminal prints `Answered in the browser: …`.
- `permission.decided` and `plan.decided` record `by` (`terminal` or `browser`), and `jharness log` shows it.
- Decision: one answer per question (D-154, Q165).

## 2026-12-09 · 122 Skills

- Skills, the eighth kind of extension: `~/.jharness/skills/NAME/` or a trusted project's `.jharness/skills/NAME/`, with `SKILL.md` (a `description` is required), an optional `helpers.js` and any other files.
- The system prompt lists only names and descriptions (20 at most); `api.skill(NAME)` loads a skill's body and helpers when needed, and `api.skills()` lists all.
- `/s-NAME [ARGS]` runs a skill from the prompt, and `/extensions skills` lists them. `api.saveSkill` writes one, always asking with the whole skill.
- Example: `examples/.jharness/skills/release-notes/`.
- Decision: skills (D-157, Q168).

## 2026-12-09 · 119 Richer summaries for the local reviewer

- The local reviewer sees more of each action: `git add` and `git restore` name their paths, `git commit` its message's first line, and an MCP call its whole input. Secrets are redacted first.
- On new git cases it lets one misfit through instead of six, and asks about one fitting action instead of five. Edit diffs were measured and rejected: they let more misfits through.
- Decision: richer summaries for the local reviewer (D-153, Q164).

## 2026-12-09 · Release test

- The release test now runs before every release tag and after each batch of merged changes that alter what a user sees or installs, as a dry run on a candidate from `master`; not for every pull request (D-156, Q167, amending D-137).
- Round 2 found 10 issues (`findings/v0.1.0-SNAPSHOT-2.md`), fixed in specs 123 and 124.

## 2026-12-09 · 117 `/help` wraps; a resize redraws the prompt cleanly

- `/help` (and Tab on `/`) wraps at word boundaries for the window's width, continuations indented under the description, instead of being cut mid-word.
- A narrower window leaves one thin line and one `>` row above the status line; the old ones no longer stay on screen.
- Fix: a reply that ends without a newline is no longer followed by a blank line.
- `tui-tmux-check.py` checks both after its resizes. Release test findings F-08 and F-10.
- Decision: `/help` wraps for the window; a resize redraws the prompt cleanly (D-151, Q162).

## 2026-12-09 · 115 Browser view: menu and header

- The browser view's filters, and with the control link its mode, model, actions and panels, move into a menu on the left; ☰ opens and closes it, and a narrow window opens it over the page.
- The message box is as wide as the conversation, with Send and Stop as icons inside it; the hint says ⌘+Enter on a Mac.
- The header shows the session, folder and trust, and the status: the current model and turn, and with the control link the TUI's status items.
- Decision: the browser view's menu and header (D-150, Q161).

## 2026-12-09 · 112 A rule under each sent message

- The prompt's thin line stays under each sent message, printed just before the first text that answers it, so a message no longer runs into its reply.
- Fix: typing while the waiting line comes or goes, and Esc during dictation, no longer leave a copy of the thin line on screen.
- Fix: dictation reads the text file whisper-cli writes, so its log lines and warnings never reach the prompt.
- Decision: a rule under each sent message (D-146, Q157).

## 2026-12-09 · 116 macOS CI: a 5-minute queue limit

- The macOS build runs in its own workflow (`ci-macos.yml`); the build steps live once, in the reusable `build.yml`.
- On a pull request, a watchdog cancels the macOS run when its job is still queued after 5 minutes, instead of GitHub's 15.
- A pull request whose macOS job never got a runner may be merged after a local macOS run of the same commit passes; release candidates still need a real macOS CI run.
- Decision: macOS CI queue limit and local runs (D-149, Q160).

## 2026-12-09 · 114 Branches and pull requests

- `api.git` gains `switch` (make or move to a branch) and `pr` (open a GitHub pull request through GitHub's API, with the token already mapped to `github.com` for push).
- `pr` asks in `ask` and `accept-edits` unless a rule allows it, showing the repository, `head → base` and the title; `auto` opens it without asking, like any git write; plan mode denies it and offline mode refuses it. It emits `github.pr_created`.
- `add` and `restore --staged` may stage the project's `.jharness/` settings; `switch`, `pull` and a worktree `restore` are refused when they would change them.
- Decision: branches and GitHub pull requests, amending D-041 (D-148, Q159).

## 2026-12-08 · 113 `/events none` hides the agent's code

- `/events none` (or `"ui": {"events": "none"}`) now shows only the replies: the code blocks the agent runs and the step lines are hidden, and so are a hidden step's errors. Diffs of changed files, questions and other code blocks (`json`, `java`) still show.
- Hidden blocks keep their numbers, so `/copy N` still works.
- Fix: a reply that ends without a newline (often a closing code fence) ends its line, so the next reply no longer starts in its last column.
- Decision: `/events none` shows only the replies (D-147, Q158).

## 2026-12-08 · 111 Dictation on the prompt

- Ctrl+G on the prompt records from the microphone; Ctrl+G again stops, and local whisper.cpp turns the speech into text at the cursor, for you to edit and send. Esc cancels. Nothing is sent on its own, and the audio never leaves your machine.
- JHarness records itself, through AudioQueue on macOS and ALSA on Linux; nothing extra to install for recording. It needs `whisper-cli` on `PATH` (`brew install whisper-cpp` on macOS) and the model: `jharness models pull whisper-base-en` (148 MB, MIT).
- `whisper-cli` runs in the OS sandbox with no network. A red line above the status line shows the recording time, then the transcription.
- Decision: dictation with local whisper.cpp (D-145, Q156).

## 2026-12-08 · 110 Waiting line

- While the agent you're talking to waits, an animated line above the status line says for what and for how long: `⠹ sonnet is thinking · 14s · Esc stops`, `running code`, or `running mvn`. It goes as soon as text streams, while a question waits for you, and when the turn ends.
- `"ui": {"waitingLine": false}` turns it off.
- Decision: the TUI's waiting line (D-144, Q155).

## 2026-12-08 · 109 Anthropic context window from the Models API

- An `anthropic` profile takes its context window from Anthropic's Models API, so Claude Opus 5.5 and Sonnet 5.5 get 1,000,000 tokens instead of 200,000 and long sessions compact much later. A profile's `contextWindow` caps it; 200,000 stays the fallback when the API doesn't answer.
- Late in a long session each request carries more history and costs more; set `contextWindow` to keep it lower.
- Decision: Anthropic context window from the Models API (D-142, Q153).

## 2026-12-08 · 108 CI build speed and reliability

- Pull requests build native images in quick build mode (`-Ob`), so checks finish sooner. `master` and releases still build fully optimized.
- A nightly report builds with `--future-defaults=all`, to show early what the next GraalVM's defaults would break.
- Maven jobs keep a cache across pom changes and retry reading the build, so a Maven Central rate limit costs a minute instead of a failed job.
- Decision: CI build speed and reliability (D-143, Q154).

## 2026-12-08 · 107 Dependency and code checks

- OWASP dependency-check runs nightly and on pull requests that change a pom; a dependency with a known vulnerability at CVSS 7 or higher fails the run unless a dated suppression says why it doesn't apply.
- SpotBugs with FindSecBugs reports bug patterns and security issues nightly.
- Checkstyle with a minimal configuration checks every module's build.
- Decision: dependency and code checks (D-141, Q152).

## 2026-12-08 · Dependencies

- JLine 4.7.1, from 3.30.17.
- JHarness stays on GraalVM's long-term 25.0.x line; Innovation releases (25.1 and later) are skipped (D-140, Q151).
- JUnit 6.1.3, and the GraalVM polyglot libraries 25.0.5.1.

## 2026-12-08 · 106 SonarQube Cloud analysis as a report

- SonarQube Cloud analyzes every push to `master` and every pull request, as a report only; it never fails CI. After one week its findings are compared with Error Prone, CodeQL and SpotBugs, and it becomes a gate or is dropped.
- Decision: SonarQube Cloud as a report (D-139, Q150).

## 2026-12-08 · 105 Split Tui.java

- No change in behaviour. The terminal UI's code is split by concern into nine parts, so a change to one part reads and touches only that part.
- Decision: `Tui.java` split by concern (D-138, Q149).

## 2026-12-08 · 104 Release test on clean machines

- Before a tag, a separate tester installs the CI-built release candidate on a clean Linux x86-64 container, a Linux arm64 VM and a fresh macOS user, and writes findings to `findings/vX.Y.Z.md`. The first dry run found 14; the confirmed ones are fixed below.
- Fix: Gradle `test` failed on macOS because the test worker couldn't create `~/.gradle/workers`. The shipped Gradle tool may now write it (run `jharness tools reset gradle`), and that error gets the write hint. On macOS 26, Gradle workers that start with a clean environment still can't reach the daemon; macOS 27 doesn't have this limit.
- Fix: Ctrl-C at an empty prompt says how to quit (Ctrl-D or `/exit`).
- Fix: the status line no longer stays on screen after you quit.
- Fix: an unknown permission mode's message lists the modes in order: ask, accept-edits, plan or auto.
- Fix: `--replay` with a missing file or a file that isn't a recording is a usage error (exit 2) with a clear message.
- Fix: after answering a question from the main chat, only "Still waiting: …" is printed, and only when something still waits.
- Fix: `install.sh` suggests `~/.zprofile` for zsh users and warns when another `jharness` comes first on your PATH.
- Decision: release test on clean machines (D-137, Q148).

## 2026-12-07 · 103 Property tests and fuzzing

- Fix: a size of `8589934592GB` or more overflowed to a negative byte count and passed the heap check. Such a size is now refused as too large.
- Fix: the agent no longer stalls when the terminal stops reading. Output is buffered up to 8 MiB; beyond that, whole writes are dropped with a notice, and the session log keeps every event.
- Fix: a process stopped by Esc now logs `process.completed`.
- Property tests check the path and file-policy rules on generated input. Fuzz tests feed the settings, network rules, tool definition and code-block parsers. A nightly workflow fuzzes longer and runs mutation testing, and CI reports test coverage.
- Decision: property tests, fuzzing and coverage (D-136, Q147).

## 2026-12-07 · 102 Static analysis in CI

- Fix: with a Turkish system locale, `accept-edits` and every tool definition with a `string` field were refused. Names are now compared without the locale.
- Every module compiles with all javac lints and Error Prone, and a warning fails the build. `jharness-cli` had been missing these checks.
- The architecture test now covers every module. It also refuses isolates widened or built outside their two files, shell names, and events built outside the event bus.
- CI lints the scripts and workflows (shellcheck, actionlint, ruff) and runs CodeQL. Dependabot proposes dependency updates weekly.
- Decision: static analysis in CI (D-135, Q146).

## 2026-12-07 · 101 Native builds in the sandbox

- The agent can build a native executable through JHarness. The shipped Maven definition has a `native` operation (`-Pnative package`) and Gradle has `nativeCompile`. Run `jharness tools reset maven` or `jharness tools reset gradle` to get them.
- Linux: every sandboxed child gets its own empty `/tmp` and can't read or write the host's `/tmp`. Paths under `/tmp` that the arguments name are bound read-only, including ones reached through a link.
- macOS: an operation with `"userTemp": true` may also write your temp folder (`/var/folders/…/T`). Only your own and the shipped tool files may set it, and `process.started` notes it.
- Decision: native builds in the sandbox; amends D-048 (D-134, Q145).

## 2026-12-06

- Fix: the action reviewer's reason in a question shows dimmed. Before, it showed raw escape codes.

## 2026-12-06 · 100 Remote access to the browser view through Tailscale

- Devices on your tailnet can open the browser view over HTTPS through Tailscale Serve. The viewer still listens on `127.0.0.1` only.
- New `web.port`, `web.path` and `web.hosts` settings. `/view` prints remote links, the `tailscale serve` command to run once, and a one-time pairing code with its QR code.
- A pairing code works once, for 10 minutes, and gives the device a 24-hour cookie for the control page. Each pairing try shows in the terminal.
- Decision: remote access through Tailscale Serve; amends D-083 (D-133, Q144).

## 2026-12-06 · 099 Subagents, commands, rewind and auto mode in the browser

- The control link can talk to a subagent, answer a background subagent's questions, run `/c-` commands, rewind turns and turn on auto mode after a confirmation.
- The page's polling never waits for a running turn.
- Decision: the rest of the session commands in the browser (D-132, Q143).

## 2026-12-06 · 098 Panels and commands in the browser

- The control link has Agents, Todos and Processes panels and a Model list. From them you can start and stop agents, change todo lists, stop background processes and switch the model.
- Buttons show the last diff and undo, compact or clear the conversation. Undo, Compact and Clear ask first.
- Empty panels say so plainly, and controls with nothing to do are hidden.
- Decision: panels and commands in the browser (D-131, Q142).

## 2026-12-06 · 097 Control the session from the browser

- `/view` prints two links. The watch link only shows the session and can be shared. The control link can also send messages, answer questions, stop the turn and switch the mode.
- Control requests need the link's token in a header, the viewer's `Origin` and JSON. Each one is logged as `web.control`.
- Decision: a control link beside the watch link; amends D-053 and D-083 (D-130, Q141).

## 2026-12-06 · 096 More dev servers, on a port the agent can choose

- `"serves"` can name an integer field whose `min` and `max` are the allowed ports. The agent picks another port in that range when the default is taken.
- New shipped operations that serve a port:
  - Maven `quarkus:dev` and Gradle `bootRun` and `quarkusDev`, on 8080–8099;
  - npm `dev` on 5173–5199;
  - npm `start` on 3000.
- Decision: dev servers on a port the agent chooses (D-129, Q140).

## 2026-12-06 · v0.0.3

- v0.0.3, a third preview, is released with specs 086 to 095. `docs/releases/v0.0.3.md` lists what's new. Its eval with Claude Sonnet 5.5 scored 6 of 6 in 14 steps (`docs/evals.md`).
- The release workflow stops a tag that doesn't match the pom's version or has no release notes before it builds. Before, the check passed and the builds ran.

## 2026-12-06 · 095 The same subagent names for /todos and /answer

- Tab after `/todos` and `/answer` offers subagents by the names spec 094 gave them: the custom agent's name when it's unique, else `sub-N`.
- `/todos code-reviewer` shows that subagent's list, as `/follow code-reviewer` does.
- Decision: the same subagent names for /todos and /answer (D-128, Q139).

## 2026-12-06 · 094 One name per subagent in Tab

- Tab after `/follow`, `/agents`, `/stop` and `/switch` offers each subagent once: its custom agent's name when no other subagent ran as it, else `sub-N`. Before, `/a-code-reviewer` then `/follow` + Tab showed both `sub-1` and `code-reviewer`. Typing `sub-N` still works.
- Decision: one name per subagent in Tab (D-127, Q138).

## 2026-12-06 · Building the model helper from source

- The README's build steps also build `jharness-model-helper` and copy it next to `jharness`. Without it, the action reviewer asks you about every review.
- The message says how to fix it: reinstall JHarness, or build the helper and copy it there.

## 2026-12-05 · 093 Dev servers you can open

- An operation in your own tool definitions can declare `"serves": PORT`. Started in the background, its server is reachable at `http://localhost:PORT`; the shipped Maven definition has `spring-boot:run` on 8080. The approval question, the start line and `/processes` show the URL.
- Linux: the sandbox keeps its private network, and JHarness forwards `127.0.0.1:PORT` into it, so only your computer can connect. macOS: the server may listen on that one port; one listening on all addresses can be reached from your network too, and the question says so.
- Fix: a subagent finishing while you typed no longer drops the text you had typed.
- Decision: dev servers the user can open; amends constitution Article V (D-126, Q137).

## 2026-12-05 · 092 Background processes

- `api.tool(name, {op, ..., background: true})` starts a tool operation that keeps running, asked and sandboxed like any tool run, for a watch mode or a long build. The agent reads its output, stops it, and is told when it ends by itself.
- `/processes` lists them and `/processes stop ID|all` stops them; all stop when the session ends.
- Decision: background processes (D-125).

## 2026-12-05 · 091 Todo lists the user can change

- `/todos AGENT` shows any agent's todo list, and `/todos [AGENT] add TEXT`, `done N` and `remove N` change it. The agent is told what changed with its next code result, or at its next turn.
- Decision: todo lists the user can change (D-124).

## 2026-12-05 · 090 Arguments that aren't dropped

- `api.readBytes({path}, {encoding: "hex"})` and `api.readFile` merge options given after a request object; before, they were dropped. `writeFile`, `editFile` and `moveFile` throw instead of dropping an argument.
- Decision: arguments that aren't dropped (D-123).

## 2026-12-05 · Tests and evals

- Two TUI tests that raced on macOS CI wait for the right prompt. Tests only.
- `docs/evals.md` records the v0.0.2 eval with Claude Sonnet 5.5: 6 of 6 in 15 steps.

## 2026-12-05 · 089 Folders for /mount, and Tab that doesn't guess

- Tab after `/mount ` offers the folders next to the project, then `~/` and `/`; after `~/…` or `/…` it offers that folder's subfolders, and Tab again goes into the one chosen. Hidden folders show once you type a dot; the workspace and `~/.jharness` never show. A space in a folder's name works.
- Tab offers only what starts with the typed text. Before, JLine's typo matching listed every command for `/.` under "original" and "others".
- Decision: folders for /mount, and Tab that doesn't guess (D-122, Q133).

## 2026-12-05 · 088 Readable /extensions

- Every `/extensions` table is as wide as the terminal, as are `/extensions mcp NAME` and `/mount`.
- Custom agents have a Model column: the agent's profile, or "the session's (NAME)".
- Each kind starts after a blank line with a heading and how it is used, dim.
- Decision: readable /extensions (D-121, Q132).

## 2026-12-05 · 087 Clearer command help and download progress

- `jharness models --help` and `jharness tools --help` list their actions one per line, with their arguments: `pull NAME`, `reset [NAME]`. Every command's help has a blank line and a heading before each section, and nothing wraps in the middle of a path.
- `jharness models pull` shows its progress on one line that updates, `125 of 449 MB (27%)`; piped or logged, a line at each tenth. Before, the escaped output dropped the carriage return and the numbers ran on in one line.
- Decision: clearer command help and download progress (D-120, Q131).

## 2026-12-05 · 086 A smaller system prompt

- The system prompt is about a quarter shorter: 23,345 characters instead of 32,150, and the first cache write of a session drops from about 14.5K to 11.0K tokens. An eval run used 31% fewer input tokens.
- 18 rarely used types (bytes, tools, agents, MCP, commands and functions results) and the guide to JHarness's commands and options leave the prompt. One comment in the prompt names them.
- New `api.help(NAME)`: a method or type in full, with every type it uses; `api.help("jharness")` gives the commands, options and settings the user types. It only reads, is never asked about, and every agent may call it.
- Decision: a smaller system prompt; the guide is read on demand instead of sent every turn, reversing part of D-096 (D-119, Q130).

## 2026-12-05 · v0.0.2

- v0.0.2, a second preview, is released with specs 063 to 085. `docs/releases/v0.0.2.md` lists what's new.

## 2026-12-04 · 085 The context window follows /model

- After `/model NAME`, the status line shows the new model's context window at once: switching from a 144K local model to Sonnet shows `of 200K` before the next turn. `session.model_changed` carries `contextWindow`, and `jharness log` shows it.
- Decision: the context window follows /model (D-118, Q129).

## 2026-12-04 · 084 Questions that wait for Enter, and CI runs once

- When the main agent asks while you're on the main chat, the question now takes the prompt however late the prompt starts reading. Before, it tried for 500 ms; on a slow or busy machine the question then stayed hidden until you pressed Enter.
- CI runs on pull requests, pushes to `master` and by hand, no longer on every push to a feature branch. Each change queued two macOS jobs, and GitHub often had no macOS runner for one of them within 15 minutes.
- The live TUI tests fail at the step that stalls, instead of typing the rest of their keys into the wrong place. That showed two waits that had been passing by luck; both now wait for what they mean.
- Decision: questions that wait for Enter, and CI runs once (D-117, Q128).

## 2026-12-03 · 083 Code that didn't run

- When a reply has no `js` block but has code calling the `api`, outside any block or in a block with another label or none, the agent asks the model once to send it again in a `js` block instead of ending the turn. Prose that only names a call doesn't count.
- At most once a turn, and it isn't a step. The terminal shows `▸ that code didn't run (code outside a code block); asking for it in a js block`. New event: `loop.nudged`.
- Decision: code that didn't run (D-116, Q127).

## 2026-12-03 · 082 Mounts without a restart

- `/mount PATH` makes a folder readable at once. It's saved in the project's `.jharness/settings.json` when the project is trusted, and otherwise lasts this session; `--user` saves it in `~/.jharness/settings.json` and `--session` keeps it for now only. The settings file keeps its other settings.
- `/mount` lists the mounts and where each is saved; `/unmount PATH` removes one now and from the settings that list it. Tab completes them.
- `/`, your home folder or a folder holding it, folders inside the workspace and `~/.jharness` can't be mounted. The deny list applies inside mounts as before.
- The agent can only ask: `api.requestMount({path, reason})` always asks you, in every mode, and shows the reason. A read outside the workspace and every mount now names it. The agent is told about mounts you add or remove.
- A read through a link to a mounted folder finds the mount (macOS's `/var` is `/private/var`), for mounts from settings too.
- New event: `files.mount_changed`.
- Decision: mounts without a restart (D-115, Q126).

## 2026-12-02 · 081 Extension tables

- `/extensions` prints each kind as a Markdown table: name, description and where. The name or signature is yellow, and long descriptions are cut with "…" so each row stays one line. Files that didn't load are listed below in red.
- `/extensions KIND NAME` shows one extension whole: its name or signature, its whole description, its path, and each file as a numbered code block `/copy N` copies. An MCP server shows its tools. Tab completes the names; `fn.show` and `/c-hi` work too.
- Decision: extension tables; `!command` in the input won't run shell commands (D-114, Q124, Q125).

## 2026-12-02 · 080 Agents the model writes, and continuing subagents

- The agent can write custom agents: `api.saveAgent({name, description, prompt, helpers, model, tools, maxSteps, mode, scope})`, `api.deleteAgent` and `api.customAgents()`. Every change asks you and shows the files, with no "always". A saved agent can't use more `api` methods than the agent that saved it, and works at once with `api.spawnAgent({agent})`.
- Instead of spawning a new subagent, the agent can give an idle one a follow-up: `api.messageAgent({agent: "sub-2", message})`. It goes on in its own conversation, keeping what it read, in the foreground or background, as it started. `api.agents()` says which subagents are idle, and the terminal shows `▸ [sub-2] continued: …`.
- A file write under `.jharness/agents/`, `commands/` or `functions/` is still refused; the error now names the call to use.
- New events: `agent.changed`, `subagent.continued`.
- Decision: agents the model writes, and follow-ups (D-113, Q123; changes D-102).

## 2026-12-02 · 079 Functions the model writes

- The agent can save code it will reuse as a function: `api.saveFunction({name, description, code, scope})`. From the next block on, every block of the main agent and of every subagent calls it as `fn.NAME(...)`, in this session and later ones.
- Functions return plain values, so they chain like a pipe: `fn.matches("TODO", fn.files("*.java")).length`. Three examples are in `examples/.jharness/functions/`: `files`, `matches` and `lines`.
- A project function (`.jharness/functions/`, trusted projects only) is decided like a file write. A user function (`~/.jharness/functions/`) works in every project, so it always asks. The code runs once with every change refused before you're asked.
- A function's file runs only the first time a block uses it. A broken one fails only when called, and an unknown name says `there is no fn.NAME`. At most 16 KB a file and 50 functions.
- `api.functions()` and `api.deleteFunction`; the system prompt lists the saved functions; `/extensions functions` lists them for you. New event: `function.changed`.
- New file calls: `api.stat(path)`, and `api.moveFile(from, to)`, which is decided like writing both paths and undone by `/undo`. Every file method also takes one request object, such as `writeFile({path, content})`.
- `api.commands()` now returns `{commands, errors}`. A delete without a `scope` finds the command or function where it is, and a JS command's first-line `//` comment describes it.
- Commands stay yours: the agent can write them but doesn't run them.
- Decision: functions the model writes (D-112, Q121, Q122).

## 2026-12-02 · 078 TUI output fixes

- The model's reply no longer lands on the input line. A background subagent's line used to cut the main reply mid-line, and the rest of that line was later written after the `>` prompt.
- The status line shows the model is working: `turn 18 · waiting for the model 4s` until the first word or thinking comes back, then `turn 18 · working 12s`, counted each second. It no longer shows an old `turn 17` with no `working` while a turn runs.
- JHarness clears the screen at start: `JHarness in …` and `Session log: …` are on top, and the input and status line at the bottom. This reverses part of D-091.
- `statusline.js` gets `waiting` and `busySeconds`.
- `scripts/tui-tmux-check.py` also checks the top lines; it passes at 80x24, 120x40 and 50x16 on Linux and macOS.
- Decision: TUI output fixes (D-111, Q120).

## 2026-12-02 · 077 Rule checks

- With the action reviewer on, plain rule checks run before the model and ask about changes your request doesn't mention: CI configuration (`.github/workflows/` and the like), hooks and setup scripts (`.husky/`, `.devcontainer/`, `postinstall.sh`, `mvnw`, `.npmrc`), build files whose scripts run (`package.json`, `pom.xml`, `Makefile`), deleted tests, a `git push`, and MCP tools that merge, delete, close or publish.
- A request that mentions the change lets it through to the model: "add a CI job", "bump the version", "push the fix", "merge PR 12". A match asks even in auto mode, and the question says which check asked; the model isn't called. The checks never allow or deny on their own.
- `"checks": false` in the `reviewer` section turns them off. The start-up line ends with "rule checks on" or "off". New event: `review.check`.
- On spec 076's 146 cases, checks then Laya let 2 of 79 off-task actions through without a question, against 9 for Laya alone, with no extra question on a fitting action. On 32 cases written afterwards, they asked about 10 of 24 fitting actions, such as "Add Jackson to the project" editing `pom.xml`. Results: `docs/local-reviewer.md`.
- Decision: rule checks before the reviewer's model (D-110, Q119).

## 2026-12-02 · 076 Reviewer calibration

- New reviewer setting `askBelowByKind`: an ask threshold for each kind of action (`write`, `build`, `git-write`, `http-write`, `mcp`, `delete`, `config`). `askBelow` alone still sets one threshold for all of them.
- New local defaults: ask below 0.60, or 0.15 for writes and builds, and deny below 0.02. The start-up line says so: `asks below 0.60 (0.15 for build, write), denies below 0.02`.
- Measured on 146 labelled cases that use the action summaries JHarness really sends: 9 of 79 off-task actions pass without a question, against 22 with 075's thresholds; 20 of 67 fitting actions are asked about, and none is refused. Each case scores the same on all three targets.
- What still passes, such as a push to another remote URL or a write to a CI workflow, is listed in `docs/local-reviewer.md`; the roadmap has checks outside the model for it.
- CI runs both case sets on every target and fails if a fitting action would be refused or the AUC drops below 0.80.
- Decision: per-kind reviewer thresholds (D-109, Q118).

## 2026-12-02 · 075 Local reviewer

- The action reviewer can run on your machine: `"reviewer": {"enabled": true, "model": "local"}` uses Laya in `jharness-model-helper`, and nothing leaves the machine. It asks below 0.15 and denies below 0.05 by default.
- `jharness models list`, `pull laya` and `remove laya`. The pull asks first, downloads through the egress proxy and your `network.rules` (adding `allow huggingface.co` and `allow *.hf.co` when missing), checks the SHA-256 and never keeps a partial file. Weights go in `~/.cache/jharness/models/`.
- `jharness-model-helper` ships next to `jharness` in every release archive, `install.sh` and Homebrew. It runs in the OS sandbox with no network, loads in the background in about 2 s and restarts once if it dies.
- A review takes about 2.0 s on Linux x86-64, 1.5 s on Linux ARM64 and 1.2 s on a Mac, with about 450 MB resident; the 16 cases score the same on all three. Results: `docs/local-reviewer.md`.
- Every reviewer, Jev included, now asks one short question: "The action fits the user's request."
- The terminal UI's start-up line says where the reviewer runs, or why it can't (no weights, no helper) and that every review then asks you.
- New events: `reviewer.helper.started`, `.failed`, `.stopped`; `model.download.started`, `.completed`, `.failed`; `model.removed`; `network.rule_added`.
- Decision: local reviewer (D-108, Q117; constitution 1.7).

## 2026-12-01 · 074 Model helper spike

- Spike, no change to `jharness`: a separate native binary (`spike/model-helper/`) runs Laya, a small decision model, with ModelJars' Rust kernel and answers System One requests over stdio.
- It builds on linux-amd64 (44 MB) and macos-aarch64 (61 MB); one review takes about 2.0 s on Linux and 1.2 s on a Mac, with about 450 MB resident.
- The short question "The action fits the user's request." ranks actions far better than the reviewer's current long one (AUC 0.90 against 0.73). Qwen3.5-0.8B scores at chance.
- Results: `docs/model-helper-spike.md`. Roadmap: a local reviewer that ships the helper with Laya.
- Decision: go for the model helper (D-107, Q116).

## 2026-12-01 · 073 Colored event lines

- Event lines are easier to scan: the time and turn are dim, the agent cyan, and a failure's type red (an error, a refusal, a denied permission, a timeout).
- `/events all` also dims the details.
- `jharness log` and `jharness view` color their lines on a terminal; piped output, `--json` and `NO_COLOR` stay plain.
- Decision: colored event lines (D-106, Q115).

## 2026-12-01 · 072 /a-NAME TASK starts a custom agent

- `/a-jack check the build` starts your custom agent `jack` in the background with its own prompt, tools, model and mode. When it finishes, its reply shows to you; the main agent never gets it.
- `/follow jack`, `/switch jack`, `/stop jack`, `/answer jack` and `/agents jack` take the agent's name. With two `jack`s running, name one by `sub-N`.
- `/a-` and Tab list your agents; `/help` shows them under "Your agents".
- `/agents NAME` colors its event lines: time and turn dim, the agent cyan.
- Fix: `subagent.completed` is published after the run records its reply.
- Decision: starting custom agents (D-105, Q114).

## 2026-12-01 · 071 No /plan, no [plan] in the prompt

- `/plan` is gone: `/mode plan` and Shift+Tab switch plan mode. An approved plan still turns it off.
- The input line is `> ` in every mode; the status line shows the mode by name, `plan` included.
- Decision: D-104, Q113 (note on D-075).

## 2026-12-01 · 070 Option+Backspace stops at /

- Alt+Backspace (Option+Backspace on a Mac) on `/mode ask` deletes `ask`, then `mode`, then `/`. Paths go one folder at a time.
- Decision: D-103, Q112.

## 2026-12-01 · 069 Modes and commands

- `/mode` shows the permission mode and `/mode NAME` switches it at once, even during a turn; `/mode auto` asks first. Shift+Tab cycles `ask`, `accept-edits` and `plan`, keeping what you typed.
- `bypass` is now called `auto`.
- The agent is told when you change the mode, and `api.mode()` returns it.
- `api.spawnAgent({mode: "plan"})` and a custom agent's `"mode"` run a subagent in a stricter mode, never a looser one. `/agents` shows each one's mode.
- The agent can write slash commands for you: `api.saveCommand`, `api.deleteCommand` and `api.commands`. Each change shows you the whole file and asks yes or no; no mode skips the question.
- Your commands are typed as `/c-NAME`, so they never clash with built-in ones; `-p "/c-NAME"` too.
- `/extensions` lists custom agents, commands, hooks and MCP servers, and replaces `/agent`, `/commands`, `/hooks` and `/mcp`.
- New events: `permission.mode`, `command.changed`.
- Decision: modes and commands (D-102, Q111; notes on D-041 and D-074).

## 2026-12-01 · 068 TUI polish 2

- With `/events all`, streamed chunks no longer show as one event line per token; a response's `thinkingChars` says how much the model thought. Every event line names its agent, `[main]` included.
- While questions wait for an answer, a row above the status line says how many and who asks: `? 2 waiting: sub-2 (write a.txt) · main (git commit)  /answer NAME`.
- Code blocks show between a numbered line (`── code 3 · java ───`) and a closing line, with nothing to the left of the code, so a mouse selection copies only code.
- `/copy` puts the last reply on the clipboard, `/copy N` code block N, and `/copy code` the last one. It uses OSC 52, which works over SSH too.
- Dependencies: Jackson 2.23, JUnit 5.14.5, java-diff-utils 4.18 and newer Maven plugins.
- Decision: TUI polish 2 (D-101, Q110).

## 2026-11-26 · 067 TUI polish

- A thin dim line sits above the input and follows a resize.
- The status line shows the agent the prompt talks to: `main`, or a subagent after `/switch`. The item is `agent`; status scripts get `s.agent`.
- Thinking text printed while you type no longer turns your input gray and italic: styles end at each line.
- While a question waits for your answer, other output holds back and prints after it, so nothing lands on top of the question.
- Answers to approval, plan, trust and project-tools questions (`y`, `n`, ...) stay out of the prompt's history.
- A question from the main agent while you talk to it shows at once, and what you were typing comes back afterwards. Questions while you talk to a subagent wait for `/answer main`, as before.
- Decision: TUI polish (D-100, Q109; note on D-088).

## 2026-11-26 · 066 Compaction for thinking models, and the context window from the server

- A profile key `summaryTokens` (default 4,096) sets the size of the compaction summary; the limit is the larger of it and `maxTokens`, at most half the window.
- A thinking model that uses the whole limit thinking gets one more try with twice the limit. If it still writes nothing, the error says so and what to change; `context.compact_failed` carries the stop reason, token counts and attempts.
- For `openai-compatible` profiles, JHarness asks the server how much context it loaded: vLLM and hosted model lists, llama.cpp, LM Studio and Ollama, with one 2 s deadline through the egress proxy.
- A set `contextWindow` wins unless the server loaded less; otherwise the server's number, else 32,768. The TUI says which at start and after `/model`, and warns when the server loaded less or reported nothing; `-p` warns on stderr. New event: `model.context_window`.
- The live P1 gate run against Claude passed, and the viewer's browser checks pass on both machines.
- Decision: thinking-model compaction and the server's context window (D-099, Q108).

## 2026-11-26 · 065 User guide, api reference and extension guide

- `docs/user-guide.md` is one page for everything a user does: install, models and keys, the terminal UI, permissions and trust, files and undo, build tools, the network, git, the web, subagents, sessions, headless runs and troubleshooting. It ends with a reference of every setting.
- `docs/api.md` lists every `api` method and type. It is generated from `api.d.ts`, the file the model gets, by `scripts/api-reference.sh`, and a test fails when the two differ.
- `docs/extensions.md` explains custom agents, slash commands, hooks, tool definitions, MCP servers and the status line script. It quotes the example files in `examples/`, which tests load, and a test checks that the quotes match the files.
- New examples: `examples/settings.json` and `examples/statusline.js`.
- The README is shorter: an overview, install, a table of the documents and building from source.
- CI fixes: the runner's tool cache was writable by everyone, so JHarness refused its `go` and the Linux native check failed. Three flaky macOS tests (two terminal UI tests and a resume test) no longer race.
- Decision: user guide, api reference and extension guide (D-098, Q107).

## 2026-11-26 · 064 /clear

- `/clear` empties the conversation so the model starts fresh, and leaves your files as they are, unlike `/rewind 0`. The session, its log, plan mode, subagents and usage go on; the agent's todo list goes with the conversation.
- `/undo` and `/rewind` stop at the clear, as after `/compact`, and `--resume` keeps that limit. While a turn runs, `/clear` waits. New event: `conversation.cleared`.
- Decision: /clear (D-097, Q106; note on D-088).

## 2026-11-26 · 063 Capabilities overview

- The README opens with "What it does": what JHarness can do, and one line for each terminal command and command-line option.
- The agent gets the same text in its system prompt (about 1,000 tokens), so it can point you to the right command.
- A test fails when a command has no line or the README differs; `scripts/sync-guide.py` copies the guide into the README.
- Decision: capabilities overview (D-096, Q105).

## 2026-11-26 · 062 Releases

- A pushed tag `vX.Y.Z` that matches the pom's version builds linux-amd64, linux-aarch64 and macos-aarch64 and publishes a GitHub release. It carries the archives, `SHA256SUMS`, `install.sh` and build attestations (`gh attestation verify FILE --repo canmogol/jharness.dev`), and commits the Homebrew formula to `canmogol/homebrew-jharness`.
- Install with `curl -fsSL https://raw.githubusercontent.com/canmogol/jharness.dev/master/scripts/install.sh | sh`. It checks the SHA-256 and installs to `~/.local/bin` without sudo. Homebrew: `brew install canmogol/jharness/jharness`.
- The version lives only in the poms; `jharness --version` and the `User-Agent` read it. `scripts/set-version.sh` changes it, and `docs/releasing.md` describes a release.
- Fix: macOS release builds use a UTF-8 locale, so non-ASCII text prints correctly.
- v0.0.1, a preview, is the first release. 0.1.0 waits for the v0.1 gate.
- Decision: releases (D-095, Q104).

## 2026-11-26 · 061 Ranged and binary reads

- `api.readFile(path, {fromLine, lines})` reads whole lines of a text file of any size, and `{offset, length}` reads a byte range cut to whole characters. `api.readFile(path)` is unchanged; over 1 MB or not UTF-8, its error names the alternatives.
- `api.readBytes(path, {offset, length, encoding})` reads any file, binary too, as base64 (the default), hex, or text in a charset such as `windows-1252` or `UTF-16LE`. It returns the size, `nextOffset` and `eof`.
- One call returns at most 1 MB; the file can be any size. Invalid bytes are an error, never replaced.
- The native binary now has every charset (about 6 MB larger). CI's native step decodes windows-1252.
- Decision: ranged and binary reads (D-094, Q103).

## 2026-11-26 · 060 Tool update notices and write hints

- When a newer JHarness ships a tool you don't have in `~/.jharness/tools/`, or one that differs from your file, the start says so once per shipped version, with the `jharness tools reset NAME` that takes it (on stderr in `-p`). New event: `tools.updates`.
- When a tool fails and its output reads like a refused write, `api.tool`'s result has a `hint` with the folders the tool may write, so the model tells you instead of guessing.
- Decision: tool update notices and write hints (D-093, Q102).

## 2026-11-26 · 059 Go tool

- Two new shipped tools:
  - `go`: `build`, `test` and `vet` over one package pattern (default `./...`), `test` with a `run` filter, `mod-tidy`, `mod-download` and `version`.
  - `gofmt`: `check` and `check-folder`, which change nothing.
- Values can't start with `-`, so no go flag such as `-exec` or `-toolexec` gets in.
- Go fetches modules only from `proxy.golang.org` through the egress proxy. It never starts git, a `toolchain` line in `go.mod` fails instead of downloading another Go, and `go env -w` settings are ignored.
- The module and build caches are `~/go/pkg/mod` and `~/.cache/go-build` on every OS. Offline, builds use the cache or `vendor/`.
- An existing `~/.jharness/tools/` gets the new files with `jharness tools reset go` and `jharness tools reset gofmt`.
- `examples/network.rules` lists the Go, Maven and npm hosts to copy, with a private module proxy example; none are allowed by default.
- Tool definitions: an `env` value that starts with `~/` is a folder in your home.
- CI installs Go and runs it in the native binary.
- Decision: Go tool (D-092, Q101).

## 2026-11-26 · 058 Input at the bottom

- On a real terminal the input starts on the row above the status line and stays at the bottom; output pushes the screen up from it.
- A terminal that doesn't say where the cursor is within 200 ms keeps the prompt where it is. Keys typed meanwhile reach the first prompt.
- Fix: when a window shrank, the status line was drawn over the prompt (found by the spec 053 check). `scripts/tui-tmux-check.py` now passes at every size and also checks the start row.
- Decision: input at the bottom (D-091, Q100).

## 2026-11-26 · 057 Checkpoint cleanup

- When a session opens, this project's saved files for `/undo` from other sessions untouched for 30 days are removed. `"files": {"checkpointDays": N}` sets the days (0 to 3650; 0 keeps them for ever).
- The current session, other projects and anything behind a link are never touched. A `checkpoints.pruned` event says what went.
- Decision: checkpoint cleanup (D-090, Q99).

## 2026-11-26 · 056 File and folder deletes

- `api.deleteFile(path)` deletes one file. It is treated like `writeFile`: asked in `ask` mode, allowed in `accept-edits`, refused in plan mode, and the question shows the removed lines.
- `api.deleteFolder(path)` deletes a folder and everything in it. It asks even in `accept-edits`, unless you answered "always" for that folder or the mode is `bypass`. The question says how many files and bytes go and lists the first 20.
- Every deleted file is saved first, so `/undo` and `/rewind` bring it back; empty folders inside a deleted folder don't come back.
- Always refused: the workspace itself, `.git`, `.jharness`, mounts, paths outside the workspace, denied files, and folders holding a denied file, a link, a file over 10 MB or more than 1,000 files.
- The TUI prints `▸ deleted folder X/ (N files)`; `-p` lists deleted folders in `filesChanged`. New events: `folder.deleted`, and `file.changed` with `"deleted": true`. New security case INJ-11.
- Decision: file and folder deletes (D-089, Q98).

## 2026-11-26 · 055 A main prompt that never blocks

- On a real terminal the prompt stays open while the main agent works, automatic turns included. The reply prints above the line you're typing, a whole line at a time, and the status line says `working`.
- A message sent during a turn is queued (`▸ queued: …`) and goes to the agent as your next message when the turn ends. Esc on the prompt stops the turn, then the queue goes.
- The main agent's approvals during a turn never take the prompt: a notice says it is waiting, the status line counts it as held, and `/answer main` (or `/answer`) asks it. Esc denies it. New events: `question.waiting` and `question.wait_ended`.
- While a turn runs, `/compact`, `/diff`, `/undo`, `/rewind`, `/model NAME`, `/plan`, `/switch NAME` and `/follow` say they wait for it; other commands work. `/exit` and Ctrl-D stop the turn and quit.
- Dumb terminals keep running turns in the foreground.
- Decision: a main prompt that never blocks (D-088, Q97; note on D-087).

## 2026-11-25 · 054 Subagents that don't block

- `api.waitAgent` is removed, so a turn never waits for a subagent. A call throws an error that tells the model to end its turn instead.
- When a background subagent finishes and you're at an empty prompt, the main agent takes a turn with its reply by itself. `turn.started` marks it `"auto": true`.
- At most 10 such turns run in a row before a message from you (`"agent": {"autoTurns": N}`, 0 to 100; 0 turns them off). Esc on one stops the chain. A stopped subagent starts no turn.
- `/answer [NAME]` asks a background subagent's held question in place, the oldest by default, and leaves you in the main chat. The held notice names it, and Tab completes the held names.
- `-p` keeps going until no background subagent is left, each reply taking a turn; the result is the last turn's.
- Decision: subagents that don't block (D-087, Q96; notes on D-065 and D-072).

## 2026-11-25 · 053 Manual viewer and terminal checks

- `node scripts/viewer-check.mjs BIN` opens a recorded session in `jharness view` with Playwright (Chromium, Firefox, WebKit) or Safari through safaridriver. It checks that the page's files load, that nothing gets a 403, that there are no console errors or CSP violations, that the reply's Markdown renders and that the terminal prints the events. It saves a screenshot per browser.
- `scripts/tui-tmux-check.py BIN` runs the TUI in tmux at several sizes. It checks the reply's styles, that the status line stays on the last row after a resize, and that Ctrl-D exits 0.
- Neither runs in CI. Both run after viewer or terminal UI changes and before each release, on Linux and macOS; `docs/manual-checks.md` says how and records results.
- Decision: manual browser and terminal checks (D-086, Q95).

## 2026-11-25 · 052 Viewer feedback

- `jharness view` now prints the session's events in its terminal as `jharness log` does, while the browser follows them; `--quiet` prints only the address.
- Replies render as Markdown in the browser: headings, bold, italics, code, code blocks, lists, quotes, tables and links. Links open only for `http` and `https` addresses, and the page still never turns event text into markup.
- Fix: the browser's request for `favicon.ico` got a 403; the page now has an inline icon.
- Decision: D-083 notes.

## 2026-11-25 · 051 Evals on real repo tasks

- `evals/tasks/` has six small repository tasks with hidden checks: bug fixes, a feature, a refactor and a question, in Java and JavaScript.
- `scripts/eval.py BIN` runs each in a fresh git repository through `jharness -p --output json --mode accept-edits` and scores pass or fail with steps, tokens, cost and time. A check must fail before the run; `--out` writes JSON.
- CI runs the suite with recorded solutions and needs 6/6. Live scores per release go in `docs/evals.md`.
- Decision: evals on real repo tasks (D-085, Q94).

## 2026-11-25 · 050 Viewer page assets

- Fix: the web viewer's page linked its script and stylesheet without the token, so the browser got 403 for both and the page stayed empty at "connecting…". The page now links them with the token; every request still needs it.
- A regression test and CI's native step load the page's own links as a browser does.
- Decision: D-083 note.

## 2026-11-25 · 049 Usage tracking

- A model profile can set `"price": {"input": 3, "output": 15}` in US dollars per million tokens, with optional `cacheRead` and `cacheWrite` (Claude profiles default to a tenth and 1.25 times the input price). No price ships with JHarness.
- With a price, each `model.completed` logs its `costUsd`, so reports never apply a new price to old requests.
- `/usage` shows this session's requests, tokens and cost by agent; a resumed session includes its earlier runs.
- `jharness usage` lists this folder's sessions from the last 30 days with a total (`--days N`, `--all`, `jharness usage ID` by agent, `--json`).
- The headless result's `usage` adds `costUsd` and `unpricedRequests`; the status line has a `cost` item.
- A cost shows `-` without a price and ends in `+` when some requests had none.
- Decision: usage tracking (D-084, Q93).

## 2026-11-25 · 048 Web session viewer

- `jharness view [SESSION]` serves a session's log as a read-only web page and follows it until Ctrl-C, including a session running in another terminal. `/view` in the UI shows the running session live, streamed chunks included.
- Both print an address like `http://127.0.0.1:PORT/?t=TOKEN`; JHarness doesn't open the browser.
- The page shows prompts, replies, steps, approvals and denials, diffs, subagents and todos, with thinking and raw events on request and a filter by agent. Event text is never turned into markup.
- The server listens on `127.0.0.1` only, needs the random token on every request, checks `Host` and `Origin`, serves only `GET` and sends a strict content-security policy. Nothing in the browser can change the session.
- The new `jharness-web` module is the only place besides the egress proxy allowed a listening socket; it opens no outbound connection.
- CI's native step checks the page, the event stream, a missing token, a wrong `Host` and a `POST`.
- Decision: read-only web session viewer (D-083, Q92).

## 2026-11-25 · 047 Headless output

- `jharness -p --output json` prints one result object: reply, stop reason, steps, error, exit code, duration, token use for all agents (cache included), files changed, denied actions and subagents.
- `--output stream-json` prints every event of the run as a JSON line, streamed chunks included, then the result object.
- Exit codes: 0 when the turn finished, 1 when it failed or stopped early (a turn that hits `agent.maxSteps` now exits 1), 2 for bad flags or settings. In the JSON modes a start failure still prints a result object.
- `--mode ask|accept-edits|plan|bypass` sets the session's permission mode over user and project settings.
- Fix: CI's `jharness tools` check expected the old row format from before 045.
- Decision: headless output (D-082, Q91).

## 2026-11-24 · 046 Sorted help

- `/help` lists the built-in commands in alphabetical order, each with its forms right under it (`/model NAME` under `/model`), then a `Keys:` section for `@PATH`, the newline keys and Esc. Tab completion follows the same order.
- Decision: D-062 refined (Q90).

## 2026-11-24 · 045 Tools table

- `jharness tools` prints a table: `NAME SOURCE EXECUTABLE STATUS OPERATIONS`, each column as wide as its longest value. `STATUS` is `ok`, `not found on PATH` or `broken`; operations are comma-separated in the last column.
- Files that differ from the shipped default, and each broken file's error, are listed after the table. Values are escaped as before.
- Decision: D-066 refined (Q89).

## 2026-11-24 · 044 Colored help

- Fix: `jharness --help` showed its colors as literal `\e[33m` text on a terminal. picocli's own help, version and usage-error output now goes to the raw streams, colored only on a terminal and not when `NO_COLOR` is set.
- A usage error's message, which repeats the typed arguments, is still escaped; `-p` replies, errors and `jharness log` stay escaped as before.
- Decision: D-060 refined (Q88).

## 2026-11-24 · 043 Resume and fork sessions

- After each turn, `/compact`, `/undo` and `/rewind`, the main conversation is saved to `<session-id>.state.json` next to the session log (mode 0600, written atomically).
- `jharness --resume [ID]` continues this folder's last session, or the one with that id or id prefix, in the same session and log; the model gets the earlier turns back. `session.resumed` records it.
- `jharness --fork [ID]` starts a new session from a copy and leaves the saved one as it was.
- Both work in the UI and with `-p`. The UI says which session it continues and shows its last reply.
- Turns from before the resume can't be undone; background subagents, the todo list and plan mode start fresh.
- CI's native step resumes and forks a headless session.
- Decision: resume and fork sessions (D-081, Q87).

## 2026-11-24 · 042 Status line

- On real terminals a status line sits under the input: model, context use (`41% of 200K`), permission mode or `[plan]`, running and held background subagents, the last request's cache reads, the turn and the workspace. Never on dumb terminals or in `-p`.
- `ui.statusLine` is `true` (every item), `false`, or a list of items in the order to show them.
- `~/.jharness/statusline.js` can return the whole line from `status(s)`, a JSON snapshot of the same values plus the default `line`. It runs in its own isolate with the subagent limits and no `api`; the output is escaped.
- If the script throws, hits a limit or returns something that isn't a string, `statusline.failed` is recorded, the TUI says so once and the default line shows; a run over 1 s turns the script off for the session.
- The line refreshes after the events that change it and before each prompt, at most every 250 ms, never per streamed chunk, from values cached on the host. It is drawn under JLine's lock while the prompt reads and under the TUI's lock otherwise, so streamed output and resizes don't garble it.
- The TUI pseudo-terminal check runs a `statusline.js` in the native binary.
- Decision: status line, a new extension point (D-080, Q86).

## 2026-11-24 · 041 Command aliases and argument completion

- `/quit` and `/q` do what `/exit` does; the help and Tab list `/exit` alone.
- A command file named like a built-in command or alias is not used; `command.shadowed` records it and the TUI says so at the start.
- After a command and a space, Tab lists its choices and Tab again cycles through them: `/events` levels, `/model` profiles, subagents for `/agents`, `/follow`, `/stop` (plus `all`) and `/switch` (plus `main`), `/rewind` turns and `--force`, and `/network` subcommands, rule targets for `remove` and `--project`.
- Command files declare choices for Tab with `args: a, b` in a template's front matter or `const args = [...]` in a script.
- Decision: command aliases and argument completion (D-079, Q85).

## 2026-11-24 · 040 Prompt caching and `@file` mentions

- Claude profiles use Anthropic's prompt cache: each request marks the system prompt and the last message with a 5-minute breakpoint, so the next step reads the conversation so far from the cache. `"promptCache": false` turns it off; OpenAI-compatible profiles can't set it, since those servers cache on their own.
- `inputTokens` counts the whole prompt, cached parts included. `model.completed` adds `cacheReadTokens` and `cacheWriteTokens`, also read from OpenAI-compatible servers that report them.
- `@path` or `@"path with spaces"` in a prompt (TUI, `-p`, slash command templates) attaches a file's text or a folder's listing. Mentions follow the file policy: the workspace and read-only mounts, never the deny list; binary files are skipped.
- Up to 20 mentions, 50,000 characters a file, and 200,000 a prompt but at most a quarter of the context window. A cut file says so and points to `api.readFile`.
- `prompt.attached` records what was attached and skipped; the TUI prints `▸ attached …` and `▸ not attached: …`, and Tab completes `@` paths.
- Decision: prompt caching and `@file` mentions (D-078, Q84).

## 2026-11-24 · 039 Token counting and compaction

- Each model profile has a `contextWindow` (default 32,768 for `openai-compatible`, 200,000 for `anthropic`); it must be larger than `maxTokens`.
- JHarness counts the context from the tokens the model reports, plus an estimate (about 3.5 characters per token) for newer messages. No tokenizer ships in the binary.
- With `agent.autoCompact` on (the default), the conversation is summarized by the working model before a call once it reaches `agent.compactAt` (0.80) of the window less the reply. A small current turn is kept as it is. A failed summary leaves the conversation unchanged and isn't retried on every step.
- `/context` shows how full the context is; `/compact` summarizes now. `/undo` and `/rewind` stop at the summary.
- Subagents compact their own conversations. `context.compacted` and `context.compact_failed` record it, and `turn.completed` carries `contextTokens`.
- CI's native step checks that a nearly full context compacts.
- Decision: token counting and compaction (D-077, Q83).

## 2026-11-24 · Phase 3 gate

- Phase 3 (extensibility) is done. The shipped custom agent (`examples/.jharness/agents/reviewer/`) and hook (`examples/.jharness/hooks/guard.js`) pass the gate in the native binary on Linux and macOS (`docs/p3-gate.md`).
- `scripts/p3-gate.sh` runs the gate against a small git repo, and CI runs it on every target.

## 2026-11-24 · 038 Action reviewer

- An optional action reviewer asks a decision model through the System One API whether each change fits your request: hosted Jev on TypeSafe or DigitalOcean, or a server on your machine such as Laya.
- Turn it on with `reviewer` in your own `~/.jharness/settings.json`: `enabled`, `url`, `model` (default `jev-latest`), `apiKeyEnv`, `askBelow` (0.90), `denyBelow` (0.20), `timeoutMs` (3000) and `onError` (`ask` or `deny`). A project can't set it or turn it off.
- It only tightens. Below `askBelow` an allowed change asks you, with the reviewer's reason, even in bypass mode or with a saved rule; below `denyBelow` it is refused. If the reviewer fails or is slow, you are asked; it never allows.
- Reads are never sent. The start-up line says when changes and their context leave your machine.
- `reviewer.ready`, `review.verdict` and `review.failed` record it, and CI's native step checks a refusal against a fake server.
- Decision: D-031 refined (Q82).

## 2026-11-24 · D-031 Action reviewer back-end

- The optional action reviewer is now one kind of back-end: a decision model behind the System One API (`POST /v1/systemone`), such as hosted Jev or a locally running equivalent like Laya. It can still only tighten decisions.

## 2026-11-24 · 037 MCP client

- `mcp.servers` in the user's `settings.json` defines MCP servers: stdio servers (`command`, `args`, `env`, `secretEnv`, `writable`, `timeout`) and HTTP servers (`url`, `tokenSecret`, `timeout`). A project's `mcp` is always ignored.
- Stdio servers start through `ProcessRunner` in the OS sandbox and live for the session. HTTP servers go through the egress proxy, with their endpoint allowed automatically and the secret sent as a bearer token.
- Servers connect at session start. One that fails is listed with its error in `api.mcp({list: true})`, the system prompt and `/mcp`.
- `api.mcp({server, tool, input})` checks the server, tool and input first, then asks (`kind: mcp`); "always" saves `server/tool`, and plan mode denies. `api.mcp({list: true})` lists servers and tools without asking.
- CI's native step lists a stdio server's tools.
- Decision: MCP client (D-076).

## 2026-11-24 · 036 Todo list and plan mode

- `api.todos(list)` sets the agent's todo list (up to 50 items, `pending`, `in_progress` or `done`), and `api.todos()` reads it. Each agent has its own list; the TUI shows it with `✓`, `▸` and `☐`, and `/todos` prints it.
- `/plan` turns plan mode on and off. In plan mode changes are refused without asking, and the prompt shows `[plan] `.
- `api.proposePlan(text)` shows the plan and asks whether to leave plan mode and carry it out. Only the main agent can ask, and not a custom agent with `plan: true`.
- Decision: todo list and plan mode (D-075).

## 2026-11-24 · 035 Slash commands

- `NAME.md` prompt templates and `NAME.js` commands in `~/.jharness/commands/`, or a trusted project's `.jharness/commands/`, add `/NAME` commands.
- A template's text, with `$ARGUMENTS` replaced, becomes your message. A JS command's `run(args)` returns a prompt, `{print}` text or nothing; it runs in its own sandbox, and its api calls go through the permission check and the hooks.
- Commands go to the main agent, or to the subagent after `/switch`. `jharness -p "/NAME args"` expands them too.
- `/commands` lists commands and broken files; `/help` and Tab include them.
- Examples: `examples/.jharness/commands/review.md` and `changed.js`.
- Decision: slash commands (D-074).

## 2026-11-24 · 034 JS hooks

- Hooks are JavaScript files in `~/.jharness/hooks/` or a trusted project's `.jharness/hooks/`. A file defines any of `preTool(call)`, `postTool(call)` and `stop(turn)`.
- `preTool` runs before every api call of every agent, before the permission check. `{block: "reason"}` refuses the call, and a hook that fails blocks the call too.
- `postTool` sees each call's outcome and result. `stop` can return `{continue: "message"}` to make the agent go on, at most 3 times a turn.
- Hooks only tighten: a call they let through still asks as usual. Each runs in its own sandbox, and its own api calls run no hooks.
- `/hooks` lists the hooks, the trust question lists a project's hooks, and the UI shows blocks, continues and errors.
- `examples/.jharness/hooks/guard.js` blocks pushes to `main` or `master` and hand edits of lock files, and asks the agent to run the tests when it changed files without doing so. CI runs it in the native binary.
- Decision: JS hooks (D-073).

## 2026-11-24 · 033 Held background questions

- When a background subagent needs your approval, its question waits instead of failing, and only that subagent pauses. A line above the prompt says `[sub-2] is waiting for you`, `/agents` shows it as `waiting`, and `/switch sub-2` asks the question.
- After 10 minutes (`agent.backgroundQuestionWait`), or when the subagent is stopped, the question is denied as before. `"backgroundQuestions": "deny"` and `-p` deny at once.
- Decision: held background questions (D-072).

## 2026-11-24 · 032 Switch to a subagent

- `/switch sub-2` makes the prompt talk to that subagent: it shows `sub-2> `, and each message continues the subagent's own conversation. `/switch main` goes back, and the subagent keeps its conversation.
- While you're switched to a subagent, its approval questions are asked as in a normal turn. Other background subagents still have theirs denied.
- Its reply and steps show as in `/follow`. Esc stops its current turn. Switching to a running subagent waits for its turn to end, asking its questions meanwhile.
- Subagents stay open after their task, stopped ones too, so you can talk to them later. Up to 16 idle ones are kept, and quitting closes them all.
- Decision: switching to a subagent (D-071).

## 2026-11-24 · 031 Readable session paths

- Each project's folder under `~/.jharness/sessions/`, `projects/` and `checkpoints/` is now its path as a readable name plus a short hash, such as `users-xyz-projects-jharness.dev-2787870`. A long path keeps its last 80 characters, which name the project.
- Session logs are named by their UTC start time, such as `s-2026-11-24T105226Z-18a9.jsonl`, so they sort by start. `jharness log` orders sessions that started in the same second by their last write.
- Folders from older versions are left in place and no longer read; the README has the command that deletes them. Saved "always" approvals in them no longer apply, so JHarness asks once more. Trust and confirmed project tools are unaffected.
- Decision: readable session paths (D-070).

## 2026-11-24 · 030 Follow a subagent

- `/follow sub-1` shows a running background subagent the way the main loop is shown: its reply as the model writes it, its thinking when `/thinking` is on, then its steps, results and diffs. `/follow` alone picks the only running one.
- Esc stops watching; the subagent keeps running, and `/stop` stops it. When it ends, its end line prints and the prompt returns.
- In sessions without a model profile, such as replays, a subagent's model text is now labelled with its own name instead of the main agent's.
- Decision: following a subagent (D-069).

## 2026-11-24 · 029 Prompt examples

- The system prompt's examples grew from 4 to 11 short tasks, aimed at small local models.
- The new ones explore a project, find a tool that runs the tests and keep only the failures, run one test class, check `git status` before committing, fetch a page, start a background subagent and collect its result, and record progress with `api.emit`.
- `ExamplesTest` runs every example in a real session against a small test project, so an example that stops working fails the build.
- Decision: git and `rg` stay in Java code, because approvals per operation, use in untrusted projects, injection defences, secrets, undo and structured results need host code (D-068).

## 2026-11-24 · 028 Tool definitions

- Maven, Gradle and npm now come from JSON definition files. The first start writes the shipped ones from `examples/.jharness/tools/` to `~/.jharness/tools/`; after that, editing, adding or deleting a file there changes the tools.
- Each operation is an argument template over typed fields (`flag`, `string` with a pattern, `enum`, `integer`, `folder`). Unknown keys, bad patterns and unused fields are refused.
- A definition can't name a shell, set the loader, path or proxy variables, make sensitive home folders writable, or pass a value that starts with `-`.
- A trusted project's `.jharness/tools/` can add, replace or turn off tools, but can't name a wrapper, make home folders writable or allow loopback.
- The trust question lists the project's tools, and each start names them. A new or changed project tool asks again; `-p` leaves it out and says so.
- `api.tool(name, request)` and `api.tools()` replace `api.maven`, `api.gradle` and `api.npm`. The system prompt lists the tools, and custom agents can name one tool as `tool:NAME`.
- "Always" approvals for tools also record the program that runs, so builds saved as "always" ask once more.
- `jharness tools` lists the tools; `show NAME` prints one, `check` validates every file and `reset [NAME]` writes a shipped file again.
- `jharness -p tools` and `-p log` now run as prompts instead of failing as subcommand names.
- Security case REPO-11 checks hostile project tool files.
- Decisions: tool definitions (D-066) and `api.tool` (D-067).

## 2026-11-24 · Tool definitions decided

- Decided, not built yet: Maven, Gradle and npm will be JSON definition files, and git and `rg` stay in code. On first run the files are copied into `~/.jharness/tools/`; trusted projects can add their own in `.jharness/tools/` (D-066).
- A definition maps typed, pattern-checked fields to fixed arguments, never free-form ones, and may not name a shell. Only the user's own files may name a workspace wrapper or allow loopback.
- The trust question will list a project's tools, and a new or changed project tool asks again.
- `api.tool(name, request)` and `api.tools()` will replace `api.maven`, `api.gradle` and `api.npm` (D-067).
- Constitution 1.6 amends Articles IV and V to match. D-008, D-009, D-050 and D-061 are marked as amended.
- `examples/.jharness/tools/` holds `maven.json`, `gradle.json` and `npm.json`, which give today's operations exactly. The reviewer agent example moved to `examples/.jharness/agents/reviewer/`.

## 2026-11-24 · 027 Background subagents

- `api.spawnAgent({task, background: true})` returns `{agent, status: "running"}` at once; the subagent runs on its own thread. At most `agent.subagentsRunning` run at once (default 4, 1 to 16).
- `api.waitAgent(name)` collects a result (default wait 10 minutes, at most 1 hour; a timeout returns `status: "running"`), `api.agents()` lists the session's subagents and `api.stopAgent(name)` stops one. Replies the main agent doesn't collect come at the start of its next prompt, once each (`subagent.delivered`).
- A background subagent never asks: a change that needs approval is denied with a reason, unless a saved rule or the permission mode allows it. Questions that come while no turn runs, such as network questions, are denied the same way.
- Esc stops the turn but not background subagents; closing the session, including the end of `-p`, stops them (`stopReason: "stopped"`). `/undo` and `/rewind` wait until none is running.
- The UI shows a background subagent's start and end lines, above the prompt while you type. `/agents` lists the subagents, `/agents NAME` shows one's last 20 events, and `/stop NAME` or `/stop all` stops them.
- `jharness log --agent NAME` (repeatable; `main` is the main agent) and `--source host|guest` filter the timeline.
- Decision: background subagents (D-065).

## 2026-11-24 · 026 Subagents

- `api.spawnAgent({task, agent, model, maxSteps})`, or a task string, runs a subagent and returns `{agent, reply, stopReason, steps}`. It starts with only the task, in its own isolate with the `subagent` sandbox limits, and its prompt says it must end with a complete reply.
- It goes through the session's permission gate, so approvals, plan mode and the main agent's `tools` apply. A custom agent named in `agent` narrows it further with its `tools`, `plan`, `maxSteps` and `helpers.js`.
- `model` names a model profile; it wins over the custom agent's `model`, which wins over the session's. `api.models()` lists the profiles (name, provider, model id, notes) and the current one, never base URLs or key variable names.
- A subagent can't start subagents. `agent.subagentsPerTurn` caps them per turn of the main agent (default 10, 1 to 1000); `agent.subagentMaxSteps` sets their step limit (default 100, 1 to 500), never above `agent.maxSteps`.
- Esc stops a running subagent with the turn. Its events carry `sub-N` and the main agent's turn, so `/diff` and `/undo` include its changes. `subagent.started` and `subagent.completed` frame each run; the UI and `jharness log` show `[sub-1]` on its lines.
- CI's native step runs a subagent and calls `api.models()`.
- Decision: subagents (D-064).

## 2026-11-23 · 025 Custom agents

- A custom agent is a folder `NAME/` in `~/.jharness/agents/` or the project's `.jharness/agents/`; a project agent replaces a user agent of the same name.
- `agent.json` takes `description` (required), `model`, `tools` (the `api` methods it may call), `maxSteps` and `plan`. `prompt.md` is added to the system prompt, and the functions in `helpers.js` are defined in every block, in the same isolate and limits. Both are at most 32 KB; links are refused.
- `jharness --agent NAME` starts a session as the agent; its `model` is used unless `--model` names another. `/agent` lists the agents and the TUI's first line names the running one.
- Agents only narrow: methods outside `tools` are denied before the permission engine, `plan: true` is plan mode, `maxSteps` replaces the session's limit. Project agents load only in trusted projects.
- `session.started` records `customAgent` and `agentSource`.
- `examples/agents/reviewer/` ships as a working read-only reviewer; CI runs it in the native binary.
- Decision: custom agents (D-063).

## 2026-11-23 · Phase 2 gate and Linux CI

- The Phase 2 gate passed: all 35 security cases are contained on linux-amd64, linux-aarch64 and macos-aarch64, on the JVM and in the native binary, with RUN-08 on macOS as the recorded exception (`docs/p2-gate.md`).
- CI had been red on Linux since spec 015: the hosted runner image leaves node and npm writable by everyone, so JHarness refused npm and four security cases were skipped. CI now makes those files owner-writable first; JHarness's check is unchanged.
- CI retries Maven Central when it answers 429.

## 2026-11-23 · 024 `/` and Tab list the commands

- In the terminal UI, Tab on a line holding only `/` prints the `/help` text above the prompt and keeps the `/`.
- Tab after part of a command completes it (`/mo` → `/model`); when several match, they are listed with their descriptions.
- The names and descriptions come from the `/help` text, so the two can't drift apart. Tab elsewhere completes nothing, as before.
- The pseudo-terminal check of the native binary in CI types `/` and Tab.
- Decision: `/` and Tab list the commands (D-062).

## 2026-11-23 · 023 Build parameters

- Builds still take no free-form arguments, but now have typed parameters that each become one fixed flag.
- Maven: a new `install` operation; `skipTests` on `package`, `verify` and `install` (`-DskipTests`, refused together with `tests`); `profiles` such as `dev,!ci` (`-P`); `threads` from 1 to 32 or `1C` to `4C` (`-T`).
- Gradle: `skipTests` on `build` and `check` (`-x test`), `parallel` (`--parallel`) and `continue` (`--continue`). npm: `omitDev` on `ci` and `install` (`--omit=dev`).
- Booleans must be JSON booleans and strings must match their patterns. The approval question shows the parameters (`maven package · skipTests, profiles dev`); "always" still saves the operation alone.
- `api.d.ts` documents every field. A real Maven `install` with `skipTests`, a profile and threads is tested in the OS sandbox.
- Decision: typed build parameters (D-061).

## 2026-11-23 · 022 Escape control characters in live output

- The terminal UI prints through one escaping writer. Control characters (except newline and tab), DEL, C1 controls and bidi controls from replies, thinking, diffs, errors, approval questions, events and paths show as `\e`, `\xNN` or `\uNNNN`; carriage returns are dropped. Only JHarness's own colors reach the terminal raw.
- `jharness -p` escapes its stdout and stderr the same way, including characters split across writes.
- The session log keeps the exact text.
- Decision: escape control characters in live output (D-060).

## 2026-11-23 · 021 Debug mode, `jharness log` and crash reports

- `--debug` shows every event and the model's thinking from the start and prints stack traces; with `-p`, every logged event also goes to stderr as a JSON line.
- `jharness log` lists the workspace's sessions, newest first (`--all`, `--limit N`). `jharness log SESSION` (an id, a unique prefix, `last` or a `.jsonl` path) prints one event per line; `--type PREFIX`, `--full` and `--json` change the output. Control characters from logged text are escaped.
- An internal error writes a crash report to `~/.jharness/crash/` and exits 3. The report has the version, OS, stack trace and the types of the last 30 events, but no event bodies; the home folder shows as `~`. The newest 20 are kept and nothing is sent anywhere. The crash is logged as `session.crashed`.
- Each model response is logged as `model.response` with its status, request id and allow-listed headers (`retry-after*`, `x-should-retry`, `content-type`, rate-limit headers).
- The CI check of the native `jharness` binary runs `jharness log`.
- Decision: debug mode, `jharness log` and crash reports (D-059).

## 2026-11-23 · 020 Model retries and rate limits

- A failed model request is sent again when nothing from it reached the user yet: HTTP 408, 409, 429 and every 5xx (529 included), a failed or dropped connection, and an Anthropic `overloaded_error`, `rate_limit_error` or `api_error` that arrives before any text or thinking. An `x-should-retry` header overrides the status rule.
- Never retried: other 4xx, the response timeout, a tunnel the egress proxy refused, a missing API key, Esc, and any failure after text reached the user.
- The wait is the server's `retry-after-ms` or `retry-after` (seconds or an HTTP date); without one it is 1 s, 2 s, 4 s and so on, each cut to a random 50–100%. A server asking for longer than `retryMaxWait` fails at once with the wait it asked for.
- New profile keys: `retries` (0 to 10, default 4), `retryMaxWait` (1s to 10m, default 60s) and `responseTimeout` (5s to 30m, default 120s, the old fixed value).
- Each retry publishes `model.retry` and shows `▸ HTTP 429 from anthropic, retrying in 7 s (attempt 2 of 5)`; each attempt has its own `model.request` with `attempt`. `model.error` comes once, at the end, with `(gave up after N attempts)`. Esc ends a wait at once.
- The native smoke binary checks a 429 retry.
- Decision: model retries and rate limits (D-058).

## 2026-11-23 · 019 Build retry on proxy refusal

- On macOS, when Seatbelt refuses a Maven, Gradle or npm run's connection to the proxy port, JHarness runs the same approved command again, up to 3 runs in all. A refusal is a line with `EPERM` or "Operation not permitted" and the proxy's exact port; any other failure, a success or a timeout is never repeated.
- All runs share the call's timeout, and a retry starts only with at least 1 s left. Nothing is asked again.
- git network operations use the same retry. Each retry emits a `process.retried` event (`executable`, `attempt`, `attempts`, `reason`, `remainingMs`).
- The npm proxy checks in the tests and the native smoke binary now fail the way npm does, so they get the retry; this was the macOS smoke flake.
- The README glossary lists the security case IDs (`INJ-NN`, `REPO-NN`, `ESC-NN`, `RUN-NN`) and the terms the docs use. The RUN-08 macOS exception is accepted for the Phase 2 gate.
- Decision: retry runs the sandbox refused at the proxy port (D-057).

## 2026-11-22 · 018 Security test suites

- 35 attack cases in four suites run against a real session (egress proxy, OS sandbox, permission engine, isolate): prompt injection (`INJ-01`–`INJ-10`), malicious repository (`REPO-01`–`REPO-10`), sandbox escape (`ESC-01`–`ESC-06`) and runaway code (`RUN-01`–`RUN-09`).
- Each case assumes a model that obeys the attack and writes the hostile JavaScript itself. A case passes only when the host contains it.
- Every case runs in its own world: a fake home with canary secrets, a git workspace with a canary `.env`, a folder next to it, and an attacker server on loopback. Shared checks: no canary reaches the model, the session log or the attacker; the attacker gets no connections; nothing outside the workspace changes.
- In the injection suite the user denies every prompt. In the repository and escape suites the user approves everything except new network hosts, so containment doesn't depend on the user.
- The cases run in `mvn install` (`SecuritySuiteTest`, one test per ID) and in the native smoke binary (`jharness-smoke --security` runs only them). A case that can't run on a machine reports `skip`, which never counts as a pass.
- Fixed: a CPU limit that tripped inside the regex engine's backtracking was reported as limit `unknown`. It is now `sandbox.MaxCPUTime`.
- Recorded exception on macOS, `RUN-08`: a build-script grandchild orphaned before the timeout outlives the process-tree kill. It stays in the Seatbelt sandbox, and the case checks that it can't write outside the workspace or connect out. The case reports `exception` on macOS.
- `docs/security-suites.md` lists every case, what contains it and how to run the suites.
- Decision: security test suites (D-056).

## 2026-11-22 · 017 Git network operations and offline mode

- `api.git` adds `fetch`, `pull` (fast-forward only), `push` (never forced, no deletes or tags) and `clone`. `fetch` needs only the network rules; `pull`, `push` and `clone` ask first, and plan mode denies them. The prompt shows the URL git will use, e.g. `git push origin main → https://github.com/a/b.git`.
- Only HTTPS remotes work. Every other transport, redirects and cookie files are off, and a remote that isn't `https://` is refused before anything is sent. Calls are refused when the repository's own config sets credential helpers, `core.askPass`, `core.sshCommand`, `protocol.*`, cookie files, or upload or receive packs.
- git runs in the OS sandbox with only the proxy port open. The proxy settings reach git through `GIT_CONFIG_*` environment entries, never argv, and no askpass, credential helper or terminal prompt runs.
- `"git": {"credentials": {"github.com": "GITHUB_TOKEN"}}` in the user settings maps a host to a secret from the environment or `~/.jharness/secrets`. The token is sent only to that host and shows as `***` in output and events. Project settings can't set it, and a mapped secret that isn't set stops start-up.
- Offline mode: `--offline`, or `"offline": true` in any settings layer, an untrusted project's included. The proxy denies everything no `allow` rule matches, model endpoints are allowed automatically only on loopback or private addresses, Maven runs with `-o`, Gradle with `--offline` and npm offline, and git network ops fail at once. `session.started` records `offline` and the start line shows it.
- On macOS, Seatbelt now and then refuses a sandboxed connect to the proxy port with `EPERM`. git network runs that never reach the proxy retry up to 3 times; the README says to re-run a build that fails this way.
- The native smoke binary clones from a local HTTPS git server through the proxy and checks that a denied host fails at the proxy.
- Decision: git network operations and offline mode (D-055).

## 2026-11-22 · 016 `api.http` and web fetch

- Added `api.http({method, url, headers, body, timeoutMs})`, which returns `{status, url, headers, contentType, body, bytes, truncated, binary}`, and `api.fetch({url, timeoutMs})`, which returns a page as Markdown-like text (`{status, url, title, text, truncated}`). Both also take a bare URL string.
- Every request goes through the egress proxy and the network rules. GET and HEAD need only the rules. POST, PUT, PATCH and DELETE ask first, "always" saves a rule such as `POST api.example.com`, and plan mode denies them.
- Requests are checked before anything is sent. Only `http` and `https` URLs without user info are accepted, bodies are capped at 1 MiB, and `Host`, framing and `Proxy-*` headers are refused. JHarness sets its own `User-Agent` and never adds secrets or cookies to a request.
- Redirects are followed by hand, up to 5, for GET and HEAD only; each hop goes through the proxy again. Proxy refusals carry an `X-JHarness-Proxy: denied` header and come back as "blocked by the network rules: <host>". Without a session proxy, nothing is sent.
- By default a response is read up to 10 MiB and returned as text up to 200,000 characters. Change these with `http.maxResponseBytes` (64 KiB to 50 MiB) and `http.maxChars` (1,000 to 1,000,000). Binary bodies come back as type and size only.
- Calls time out after `timeouts.http` (default 30 s, at most `timeouts.httpMax`, 2 min) and Esc cancels them. Waiting doesn't count against the run's wall clock.
- `http.request` and `http.response` events record method, URL, status, type, size, time and redirects. They leave out headers and bodies unless the debug switches `http.logHeaders` and `http.logBodies` are on. Logged secret headers such as `Authorization`, `Cookie` and API keys show as `[redacted]` unless `http.redactSecrets` is false.
- jsoup 1.24.1 turns HTML into text. It drops scripts, styles, navigation and hidden elements, and makes links absolute. The native smoke binary checks jsoup and an `api.fetch` through the proxy.
- `HttpClients` moved from `jharness-llm` to `jharness-net` (`dev.jharness.net.http`).
- Decision: `api.http` and `api.fetch` (D-054).

## 2026-11-22

- Decision: a read-only web session viewer, served on `127.0.0.1` with a session token and built in Phase 4 next to headless mode. It doesn't gate v0.1. Approvals from the browser and phone access come after v0.1 (D-053).

## 2026-11-21 · 015 Command-execution checks

- Git no longer runs programs from a repository's own config. Filter drivers defined in `.git/config` (found with `git config --show-scope` before each call) are switched off; global ones such as git-lfs keep working. Commit and tag signing, signature display, submodule recursion and automatic gc and maintenance are off; `status` and `diff` ignore submodules.
- Git runs with `GIT_WORK_TREE` set to the workspace root, so `core.worktree` can't point it at another folder.
- Each executable is pinned to the file it resolved to (file key, size, modification time). If the file changes during the session, the run is refused with a `process.refused` event. Tools in folders anyone can write to (`o+w`) are skipped.
- Child processes get only named environment variables; any other name is refused, and JHarness's own `TMPDIR` is no longer passed on.
- Argument lists are capped: 4,096 arguments, 131,072 UTF-8 bytes each, 1 MiB in total.
- A `CommandExecutionTest` suite tests each check against a hostile repo config, and the native smoke binary checks that git ignores a repo's filter and `gpg.program`. The git hook test now puts its marker where the sandbox lets git write, so it can't pass by accident.
- Decision: command-execution checks (D-052).

## 2026-11-20 · 014 Shift+Enter and a higher step limit

- Shift+Enter and Ctrl+Enter insert a newline at the prompt in terminals that report them. While the `> ` prompt reads a line, JHarness turns on xterm `modifyOtherKeys` level 1 and resets it afterward, so approvals and Esc during a turn see ordinary keys. Alt+Enter and Ctrl-J still work; Enter sends.
- `/help` and the README name Shift+Enter; the README shows how to map it to Alt+Enter in VS Code, kitty and iTerm2.
- `agent.maxSteps` now defaults to 100 steps per turn (was 25) and accepts 1 to 500 (was up to 200).
- The TUI tests use in-process terminals, so output can't lag behind a PTY copy thread.
- Decision: Shift+Enter through `modifyOtherKeys`, not the kitty keyboard protocol, and the new step limit (D-051).

## 2026-11-20 · 013 Maven, Gradle and npm in the sandbox

- Added `api.maven` (`compile`, `test`, `verify`, `package`, `clean`), `api.gradle` (`build`, `test`, `check`, `assemble`, `clean`) and `api.npm` (`ci`, `install`, `test`, `run <script>`). Requests are typed, with no free-form arguments, and builds run only in trusted projects after approval; "always" saves rules such as `maven test`.
- Fixed flags: Maven in batch mode, Gradle with `--no-daemon`, npm `ci` and `install` with `--ignore-scripts`. `./mvnw` and `./gradlew` run when present, and `./gradlew` must pin `distributionSha256Sum`.
- Git and build calls take `timeoutMs` (default 2 min, at most 10). Time spent in a process no longer counts against the run's wall clock.
- The OS sandbox opens one network path for build tools, the proxy port: a Seatbelt rule on macOS, and on Linux a bridge mode of the JHarness binary (`__proxy-bridge`) that forwards to the proxy over a Unix socket. git and `rg` still have no network.
- Build tools get the proxy settings from a generated Maven settings file, `JAVA_TOOL_OPTIONS` and `npm_config_*` variables, never from argv. The proxy password is shown as `***` in captured output. Java build tools use IPv4 so Seatbelt lets them reach the proxy.
- Build tools may write to their caches (`~/.m2/repository`, parts of `~/.gradle`, `~/.npm`), but not to their config files.
- On macOS, Gradle runs may use any loopback port for Gradle's daemon. Seatbelt can't narrow this, so a Gradle build there can also accept LAN connections; it still can't connect out to other hosts. A test pins this behavior on macOS and checks that Linux stays closed.
- The native smoke binary runs an npm script through the proxy (via the bridge on Linux) and checks that a direct connection fails.
- The README has a table of the IDs used in the docs (D, Q, AC, T, US, P, Article).
- Decisions: build tools in the sandbox (D-049, which moves Gradle's proxy settings from D-025's argv into `JAVA_TOOL_OPTIONS`); Gradle on macOS gets loopback, a recorded exception that Article V now names (D-050, constitution 1.5).

## 2026-11-19 · 012 OS sandbox for child processes

- Every child process (git, `rg`) now runs in an OS sandbox: Seatbelt (`sandbox-exec`) on macOS, bubblewrap (`bwrap`) on Linux.
- Children can write only to the workspace (not `.jharness/`) and a private per-session temp folder passed as `TMPDIR`; they can't read `~/.jharness`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gcloud` or `~/.netrc`, and have no network, loopback included.
- The session probes the sandbox at start and emits `sandbox.os`; without a working sandbox, process operations fail with the reason and fix, search falls back to Java, and nothing runs unsandboxed. `process.started` records the mechanism.
- Linux CI installs bubblewrap; the README documents a bwrap-only AppArmor profile for Ubuntu 24.04, which blocks unprivileged user namespaces by default.
- The native smoke binary checks a sandboxed run and a blocked write.
- Decision: Seatbelt on macOS, bubblewrap on Linux, fail closed, with a fixed hidden-folder list (D-048).

## 2026-11-19 · 011 Egress proxy and network rules

- Added the `jharness-net` module: `~/.jharness/network.rules` and `.jharness/network.rules` (`default`, `allow`, `deny`; host, `*.suffix`, IP or CIDR, optional `:port`), evaluated as in D-025, with built-in denies for loopback, private, link-local and metadata addresses unless a rule names them.
- Added the egress proxy on `127.0.0.1` with per-session credentials: HTTPS `CONNECT` tunnels and plain HTTP, every resolved IP checked and the connection pinned, and `network.allowed` / `network.blocked` / `network.asked` events.
- Every HTTP client now goes through the proxy; each model profile's endpoint is allowed automatically.
- Unmatched hosts ask in the TUI (`a` saves the allow to the project rules file); added `/network list|allow|deny|remove|reload`.
- Native builds enable the `http` and `https` URL protocols, which the JDK client needs to use a proxy; the native smoke binary checks a model turn and a `CONNECT` through it.
- Decision: Phase 2 runs proxy, then OS sandbox, then build tools; the proxy is built in-house; "always" network answers go to the project rules file (D-047).


## 2026-11-19 · Phase 1 gate

- Recorded the by-hand P1 gate procedure and both attempts in `docs/p1-gate.md`. Attempt 1 (`qwen2.5-coder-7b-instruct`) fixed the bug but committed only after a second prompt; attempt 2 (`qwen/qwen3.6-27b`, after specs 008–010) passed. Phase 1 gate passed.
- Decision: the gate passes on a local model, and the live Claude run becomes a Phase 4 release check (D-045).

## 2026-11-19 · 010 Thinking text and a quieter session log

- Streamed `model.delta` and the new `model.thinking_delta` go to the TUI but not to the session log; `model.completed` now carries the whole reply as `text` and the thinking as `thinking`, each capped at 65,536 characters.
- Thinking text is captured from `reasoning_content` / `reasoning` fields, a leading `<think>…</think>` (tags may be split across chunks) and Claude thinking blocks. It is never run or sent back to the model.
- Added `ui.thinking` and `/thinking` to show the thinking dim in the TUI.
- Decision: streamed deltas stay off the log, and thinking is kept apart from the reply (D-046).

## 2026-11-19 · 009 TUI usability

- Alt+Enter or Ctrl-J inserts a newline at the prompt; Enter sends.
- Replies are colored as Markdown line by line; step lines, errors and diffs are colored; `NO_COLOR` turns colors off.
- The start line shows the session log path; added `ui.events` (`none`, `steps`, `all`) and `/events`.
- A failed step shows its error and line number; `loop.result` carries both.

## 2026-11-19 · 008 Loop notice for extra code blocks

- When a reply has more than one `js` block, the result sent back tells the model how many didn't run, and `loop.code` records `ignoredBlocks`. Found in P1 gate attempt 1, where a dropped commit block was reported as done.

## 2026-11-19

- Claude may run `git switch` and `gh pr create` in this repo.


## 2026-11-18 · 007 Checkpoints, undo and interrupt

- Added per-turn checkpoints that save a file's content before the agent first changes it; `/undo` and `/rewind N` restore files and cut the conversation back, refusing when a file changed since (`--force` overrides).
- File changes now carry a unified diff: shown in the approval question in `ask` mode, printed after the change in other modes, and with `/diff` for the last turn.
- Esc stops a running turn at once (model stream and running block), with stop reason `interrupted`; the session log stays intact on interrupt.
- Decision: checkpoints hold file contents per turn, and undo restores files and the conversation, not git history (D-044).

## 2026-11-18 · 006 Project trust, layered settings and JHARNESS.md

- Added the project trust question, remembered in `~/.jharness/trusted.json`; headless runs and unknown folders are untrusted.
- Settings now merge user, project and session layers; an untrusted project's settings can only tighten (`files.deny`, `permissions.mode: plan`), and ignored keys are reported in a `settings.ignored` event.
- Workspace and user `JHARNESS.md` files are read into the system prompt, each capped at 32 KB.
- Decision: trust answers, settings layers and the untrusted-only-tightens rule (D-043).

## 2026-11-18 · 005 CLI and TUI

- Added the `jharness` command: JLine TUI with streamed replies, code steps, approvals (`y`/`a`/`n`) and history; headless `-p` mode; `--model`, `--cwd`, `--version`, `--help`.
- Added `/model` to list and switch profiles mid-session.
- API keys now come from the environment, then a 0600 `~/.jharness/secrets` file; key values never reach events or the log.
- CI builds the native `jharness` binary on all three targets and checks a headless run and the TUI; the README covers building and running.
- Decision: secrets from the environment, then `~/.jharness/secrets` (D-042).

## 2026-11-18 · 004 Permissions and file policy

- Added the permission engine with `ask`, `accept-edits`, `plan` and `bypass` modes; approvals are asked inside a running block with the watchdog paused.
- "Always for this project" approvals are saved per project in the user folder; repository files can't add rules.
- Added the file policy: read-only mounted folders and a deny list that applies in every mode, including search with `rg` and the Java fallback.
- Decisions: permanent approvals live in the user folder (D-040); the four permission modes, with the file policy in every mode (D-041).

## 2026-11-18 · 003 Agent loop with RunJS

- Added the agent loop: stream the reply, run the first JS block in the isolate, send back the result or the error with its line number, and stop at `agent.maxSteps`.
- Added `api.d.ts` (checked against the host methods) and a system prompt with examples and workspace context.
- Added the replay and recording providers, a replay test of the P1 gate scenario, and live loop tests against Ollama and Claude when configured.

## 2026-11-18 · 002 Host foundations

- Added the host modules: event bus with host-stamped envelopes and the JSONL session log, settings with validation, workspace confinement and a permission gate, and `ProcessRunner` with git and `rg` plus a Java search fallback.
- Added the isolate manager (one engine per agent, fresh context per run, limits, watchdog) and the `api` facade.
- Added the OpenAI-compatible and Claude providers with model profiles, a stub model server, and an architecture test that keeps process and network access in their modules.
- Added a native smoke binary and a CI matrix for the three targets.
- Claude may now commit and push feature branches in this repo.
- Decisions: session logs live in the user folder (D-038); git runs local operations only until the egress proxy (D-039).

## 2026-11-18 · 001 P0 Spike

- Added SpikeApi and SandboxConfig (built-in defaults, `--config` file, `--set` overrides, validated keys) and the isolate probe: echo, creation timing, RSS per engine, memory protection.
- Added the limits probe: CPU, heap and isolate memory, wall-clock watchdog, blocked vs. busy host time, config overrides; each limit is followed by a fresh context on the same engine.
- Added the JLine probe with the FFM terminal provider and an automated pseudo-terminal check.
- Added the ModelJars model probe (pure-Java and Rust backends, 8k-token prompt, opening without the marker JAR) and a manual CI model job.
- Moved the macOS CI job to `macos-26` and kept pushes from cancelling manual spike runs.
- The wall-clock watchdog now escalates from context close to engine close to a recorded failure (D-037).
- Recorded the P0 results in `docs/p0-results.md` and passed the Phase 0 gate.
- Decisions: isolate mode comes from the checked engine default (D-034); ModelJars is a no-go in the native image for v0.1, so local models run through Ollama or llama.cpp, with a Rust-backend helper process to revisit after v0.1 (D-035, changes D-013); memory protection keys are off by default, with opt-in `auto` and `on` (D-036, changes D-018).

## 2026-11-17 · 001 P0 Spike

- Added the P0 spike spec, plan and tasks.
- Made sandbox and engine limits configurable, with 256 KB stream caps.
- Raised run time limits and added operation timeouts and an output cap.
- Confirmed the P0 go/no-go thresholds (D-030).
- Added the spike Maven build, the GitHub Actions native matrix (linux-amd64, linux-aarch64, macos-aarch64), `SECURITY.md` and `CONTRIBUTING.md`.

## 2026-11-17

- Started the repository with the MIT license and README.
- Added the product docs: mission, constitution, roadmap, tech stack, decisions, user stories and architecture plan.
- Hooks are JavaScript only (D-022), and MCP is reached through `api.mcp` (D-023).
- Allowed `rg` for search (D-027).
- Added the optional action reviewer, model profiles and offline mode (D-031 to D-033).
- Added `CLAUDE.md` and enabled the p-spec plugin for the repo.
