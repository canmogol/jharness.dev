# Spec 229 — Project configuration loads only from a real folder

Status: Done · Phase: Before 0.0.4 · Created: 2026-12-23 · Decision: D-263 (Q274)

## Summary

JHarness keeps the agent and processes from changing a project's `.jharness`, because what it holds loads with the user's trust. Two gaps, both also in v0.0.3:

| Gap | Now |
| --- | --- |
| Configuration also loaded through a link, from a file that nothing protects | A project's configuration loads only from a real `.jharness` folder with real entries |
| Only the workspace's own `.jharness` was protected, though a folder below may be a workspace the user trusts | The agent's own calls change no `.jharness` at any depth |

## Roadmap items

- A project's configuration loads only from a real `.jharness` folder with real entries; the agent's calls and git operations change no `.jharness` folder at any depth (spec 229, before 0.0.4)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | What I trusted in a project's `.jharness` changes only when I change it | D-011, D-041 |
| — | When something in `.jharness` is a link, I learn at the start that it doesn't load and what to do | D-263 |

## Design

| Piece | What it does |
| --- | --- |
| One check | `ProjectFolder.loads`: `.jharness/KIND` isn't the user's own (D-260), and neither it nor `.jharness` is a link. Every reader asks it, the trust question's lists included |
| Entries | Tools, hooks, commands, functions, skills and plugins already refused a linked entry; agents now refuse a linked folder and `agent.json` too |
| What counts behind a link | Of a trusted project's `settings.json`: `files.deny`, a permission mode stricter than the user's (`plan`, `ask`, `accept-edits`, `auto`, from the strictest), `offline: true`, `folderInstructions: false`. Of its `network.rules`: `deny` lines, and its default when stricter than the general one (deny, ask, allow; `ask` when none is set). Everything else doesn't, limits and logging switches included: they say how much runs, not what is allowed. Asked at each load, `/network reload` included. An untrusted project's files count as before |
| Files that lead nowhere safe | A project's settings and rules are read only when they lead to a regular file of at most 8 MB; anything else, a loop included, stops the start (or fails the reload) with the file's name and what to do, as leaving the file out could leave out what it denies. A link to nothing is a missing file. Of the other kinds, no entry that isn't a regular file is opened or hashed, by the lists for the trust question either |
| Names in both places | A linked agent or tool doesn't replace the user's own of that name |
| Kinds read again in a session | Agents, functions, skills, commands, plugins and tools ask at each read |
| Notice | One `session.log_notice` at the start of a session in a trusted project, naming each link (at most 10, then how many more), what still counts and the way out. Links in a skill are named as deep as its files are read; a folder that can't be listed hides no other's. None for what is the user's own |
| Reasons | `settings.ignored` says `.jharness/settings.json is a link`; for keys no project may set, `a project can't set these`. `/network` says `is a link: only deny lines and a stricter default count` |
| `/mount` | A mount listed only in linked settings isn't the project's; removing it for the session changes no file and is no error |
| The agent's calls | `FilePolicy.write` refuses a path with a `.jharness` in it at any depth, in any spelling, by its real path and by the name given: a link that leads into a real one, and a name in a linked one. A link of another name to where a linked `.jharness` leads is an ordinary file, as nothing loads from there. It serves write, edit, move (both ends), delete, clone target, `restore` paths and language-server edits |
| Deleting a folder | Refused when it holds a `.jharness`, except in a real `node_modules` or `target` folder (D-249): packages may ship one, and those folders are made and removed whole |
| Git | `switch`, `pull` and `restore` that would change a file in a `.jharness` at any depth are the user's to run, as for the workspace's own |
| Checks before git runs | A check counts only when git finished it. One that fails, is stopped or runs out of time refuses the call and says that JHarness couldn't check. Each has JHarness's own limit (`timeouts`), not the call's `timeoutMs`. A branch that no check found isn't one git may look for |
| Nested repositories | `switch` (with `update` too) and `pull` are refused when the target adds a file or link at the place of a repository the index records, above it or anywhere below it, while its folder has files: git can delete what is there without asking, a `.jharness` and what was never committed included, and `/undo` has no copy. Names are compared in every spelling, on every system. A commit that only stops recording the repository, records another commit of it, or meets an empty folder is allowed. So a submodule that became an ordinary folder is the user's to switch |
| Branch from a remote one | Made from exactly the ref that was checked, never from one git searches for. When several remotes have the branch, `checkout.defaultRemote` decides, as for git; without it the call is refused |
| What JHarness saves itself | Unchanged: it doesn't go through the file policy, and already refused links |
| Reading and staging | Unchanged |
| Events | No new action |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | In a trusted project no kind loads when `.jharness`, the kind's file or folder, an entry, or a file of an agent, skill or plugin is a link, whether it leads into the project or out of it; real ones load as before |
| AC-02 | Of linked settings `files.deny`, a stricter mode, `offline: true` and `folderInstructions: false` count, and of linked rules `deny` lines and a stricter default; no looser mode or default, mount, model, `allow` line or other key does |
| AC-03 | In accept-edits mode, what the agent writes to a link's target widens nothing at `/network reload` or the next start; the same for what `git switch` or a sandboxed process changes there |
| AC-04 | One notice at start names each link and says to replace it; `settings.ignored` and `/network` give the link as the reason |
| AC-05 | A linked `~/.jharness`, the home folder as the workspace, and a project's link to the user's own files behave as before |
| AC-06 | Write, edit, move, delete, clone target and restore are refused for a `.jharness` at any depth, in every spelling, before the folder exists and after; reading and staging stay |
| AC-07 | `switch`, `pull` and `restore` that would change one at any depth are refused, on a branch without a commit too; others run |
| AC-08 | A sandboxed process can't change a file in `.jharness` through a second name (hard link) |
| AC-09 | JHarness's own saves work as before |
| AC-10 | User guide, threat model and security suites say it, with what remains |
| AC-11 | A check for `switch`, `update`, `pull` or `restore` that fails, is stopped or runs out of time refuses the call, changes nothing and says that JHarness couldn't check; the call's `timeoutMs` doesn't shorten a check; an unknown branch still gets git's own message |
| AC-12 | `switch`, `update` and `pull` never put a file or link in the place of a nested repository that has files, of a folder above it or of anything in it, recorded in a commit or only staged, in any spelling; the error names it and leaves it to the user. The number of files a target adds is no reason to refuse; a listing that isn't read to its end is |
| AC-13 | Project settings or rules that don't lead to a regular file of at most 8 MB stop the start with an error that names the file; no other linked entry is opened or hashed, before the trust question either |
| AC-14 | A linked agent or tool leaves the user's own of that name in use; without one the error says why it doesn't load |

## What remains

| Gap | Why, and what to do |
| --- | --- |
| A process of a trusted project can write a `.jharness` in a folder below the workspace | Processes may write the workspace; only its own `.jharness` is held read-only. It counts only when the user opens that folder as a project they trust. The guide says so |
| `api.git` `clone` makes a new folder with whatever the repository holds, a `.jharness` included | The same; a clone always goes to a folder that was empty or not there |
| What counts in a linked file can be taken out by whoever may write that file | The notice names the link; a real file closes it |
| Between the check of a linked settings or rules file and opening it, a process that may write it could put a pipe there and hold up a start or a reload | It gains nothing else; a real file in `.jharness` closes it |
| A hard link made outside a session is an ordinary file | Nothing tells it from one |
| A switch or pull is the user's to run when the repository records over 10,000 others, or when over 1 MB of changed names have a part that starts with a dot or a character outside ASCII | What a check keeps is bounded, and it is done whole or not at all |
| A sparse-checkout file that was edited but not applied takes effect at the next switch, for a `.jharness` too | The check compares commits, not what the checkout leaves out; applying the edit closes it |

## Out of scope

- Protecting the places links lead to (rejected in D-263).
- Holding `.jharness` folders below the workspace read-only for processes.

## Dependencies and assumptions

- No new dependency, binary or process type.
