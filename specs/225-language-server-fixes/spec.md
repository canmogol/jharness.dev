# Spec 225 — Language server fixes from release test 4

Status: Done · Phase: After v0.1 · Created: 2026-12-23

## Summary

Release test 4 of 0.0.4 used the real language servers and found that the first rename after a server starts can change only the declaration's file and report success, that gopls's edits in files that aren't open are always refused, that jdtls never starts in the sandbox, and that gopls can't see Go's module cache. Two testers on different machines found the last three. This spec fixes them. It adds no feature, no setting key and no network access.

## Roadmap items

- Language server fixes from release test 4 (spec 225, before 0.0.4)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user whose agent renames a symbol first thing gets it renamed everywhere, or is told where it wasn't | F-A01 |
| — | A Go user's agent renames across files | F-A02, F-L07 |
| — | A Java user gets diagnostics in a Maven project, or the reason there are none | F-A03, F-L03 |
| — | A Go user with dependencies gets only their own errors | F-A04, F-L06 |

## Causes

| Finding | Cause |
| --- | --- |
| F-A01 | typescript-language-server answers from a second, syntax-only `tsserver` while the project loads; pyright answers before it has listed the project's files. Both then know only the open files |
| F-A02, F-L07 | LSP says `version` is `null` for a file that isn't open, meaning the text on disk. gopls sends 0 for such a file (its version of a file read from disk), and JHarness took 0 for a version it never sent |
| F-A03, F-L03 | (1) Eclipse writes its configuration to `~/.eclipse`, which the sandbox refuses. (2) With that fixed, jdtls's own Maven writes to `~/.m2` and can't read it on Linux. (3) The message cut a stack trace to its last 300 characters |
| F-A04, F-L06 | On Linux the sandbox shows only what is granted, and `~/go/pkg/mod` wasn't |

## Design

| Part | Choice |
| --- | --- |
| Load first | Before a rename or organize imports, JHarness waits for the server's first diagnostics for the file, at most `request` the first time and `wait` after that; an error in a project file ends the long wait, and a server that published nothing in it isn't waited for again until it publishes |
| typescript | The shipped entry sets `tsserver.useSyntaxServer` to `never` |
| Open the users | A rename opens the files under the server's root that hold the old name as a whole word (found by the host's own search, each one the agent may read, at most `editFiles`; likely sources before build output, none in folders of installed packages), asks, opens any other file the answer names and asks again (at most twice), then closes them |
| Say what is left | Files the server checks that still hold the old name are named in the result's `note`, the project's before installed packages', also when the server's edit is empty; `code.applied` has their number in `unchanged`; the terminal, the browser view and the log show it. Without `rg`, files over 10 MB and files and folders that can't be read aren't searched: the note names those too |
| Version 0 | For a file that isn't open, 0 counts as `null`. If the file's change time is later than the server's start and the server wasn't told of that change, the edit is refused once, after the server is told of every such file (`workspace/didChangeWatchedFiles`). For an open file nothing changes: any other version is refused. A file closed while the edit was being checked wasn't looked at, so 0 is refused for it |
| jdtls | Its workspace, Eclipse configuration and Java home (`-Duser.home`) are in its cache folder; its Maven keeps a repository there and reads `~/.m2/repository` behind it (`maven.repo.local.tail`), read-only; Maven and Gradle imports are offline; no `.project` files or classes are written into the project |
| gopls | `~/go/pkg/mod` readable and not writable, through a variable that means nothing to Go (`JHARNESS_READS`): Go still finds its cache by the user's `GOPATH` or `GOMODCACHE`, which are made readable the same way. The `go` tool already has that folder |
| Reading files for a server | One method reads every file for a server: when it opens, changes, is asked about, and is opened again after a restart. Each time the agent must still be allowed to read the file, and it is opened folder by folder without following a link |
| What a server's sandbox hides | The host asks the sandbox the running server was started in, not a list of its own: it sends no text of a file hidden there, and refuses an edit that changes or moves one. A file the server's answer names is opened only if it is one of the files the server checks |
| Files a rename borrows | They are closed only when no agent uses them by then and no other rename has them, and a restart doesn't open them again |
| Order of texts | One lock per server is held from reading a file to sending its text, and while it is decided who still uses a file. So an older text never goes out after a newer one, and a file is never closed as someone starts to use it. A rename holds a file by its path until it gives it back, also when the file was deleted and made again meanwhile |
| `{home}` in `env` | Expands to the home. No new grant: on Linux a variable naming one absolute path was already made readable (D-227), with hidden files still hidden |
| A user's entry | `env` and `initializationOptions` add to a shipped server's own, key by key; replacing them all would drop what the server needs to start |
| Messages | A server's failure gives the last exception line of its output, not its last 300 characters; "no diagnostics yet" adds the project file's error when there is one |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A rename as a server's first use reaches every file: TypeScript, Python and Go, real servers, at least 5 sessions in a row each |
| AC-02 | A rename that leaves the old name in another file the server checks says so, in the result, the event and the terminal line; a file the agent may not read is neither named nor sent |
| AC-03 | gopls's version 0 for a file that isn't open is accepted; it is refused when the file changed and the server may not know; an open file's version is checked as before |
| AC-04 | jdtls starts with the shipped entry; a Maven project whose dependencies and plugins are on the machine gets diagnostics and a rename across files, offline, with no jdtls files in the project; when one is missing, or the server can't start, the message gives the cause |
| AC-05 | gopls reports no missing dependency for a module whose dependencies are in `~/go/pkg/mod`; it can't write there, and hidden files stay hidden |
| AC-06 | A user's `env` or option for a shipped server keeps the shipped ones |
| AC-08 | The host reads a file for a server only when the agent may read it at that moment, and never through a link, for files an agent edited and files a rename opened, on a change, a request and after a restart; and never what the sandbox of that server hides from it |
| AC-09 | A rename doesn't close a file another agent or rename uses, a server never gets an older text after a newer one, and doesn't open ignored packages' files instead of the project's |
| AC-07 | The user guide, the agent's guide, the api reference and the threat model say so |

## Not fixed

| What | Why |
| --- | --- |
| A Maven project missing a plugin or dependency in `~/.m2/repository` gets no Java diagnostics | It needs a download. No network is D-202's default, and `"network": true` doesn't help either, since Java ignores the proxy variables. The message says what is missing and names the guide's section "Missing Maven plugins", which has the steps to get it |
| Gradle projects get syntax errors only | Gradle's import needs its distribution and a writable Gradle home |
| gopls's "Create function" answers `no identifier found` when the agent gives only a line | Not caused by the module cache: gopls wants the symbol's column. With it the fix works; the guide and the api reference say so |
| A home folder with a space in its name: jdtls doesn't see `~/.m2/repository` on Linux | The sandbox's rule for variables takes no path with a space (D-227) |

## Known limits of the search

- With `rg`, files and folders that can't be read are left out and not named, and neither search names binary files, UTF-16 text without a byte order mark among them. The guide says so.
- Hidden files and folders, and with `rg` in a git repository ignored ones, aren't searched: a use missed there isn't named. The guide says so.
- Without `rg`, or outside a git repository, only the usual names of package and build folders are set apart; another ignored folder counts as the project's.

## Dependencies and assumptions

- No new dependency. D-202, D-227 and D-229 hold as they are.
