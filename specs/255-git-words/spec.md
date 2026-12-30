# Spec 255 — One check for git's words

Status: Done · Phase: Bun · Created: 2026-12-30

## Summary

What git and a server print reaches the agent. Each line is checked for names of files that are hidden from it, today at three places whose rules differ. From this spec on one check does it for all of them. It knows more forms of a name, and it costs only the line that names the file.

| Case | Now | After |
| --- | --- | --- |
| `status`, `diff` or `show` fails, and one line of git's names a hidden file | The whole message is dropped: `git status failed (exit 128)` | Only that line is replaced, and the agent reads why git failed |
| A line that is replaced | `(a line about a file hidden from the agent)` | The same behind git's label: `fatal: (a line about …)` |
| `.env?`, `` `.env` ``, `[.env]`, `“.env”`, `.env…`, `.env` in color codes; `a/config/prod.yaml`; a link to the remote's `config/prod.yaml` | Missed | Recognized |
| `vault/../x.cfg` | Shown | Names the hidden folder `vault` |
| A linked working tree or a submodule with a hidden name: `.git/worktrees/a.key/index.lock` | Shown for a working tree, and in JHarness's own line about the lock | Neither names it |
| A remote whose address is a folder: `remote "other" is /srv/vault/r.git; …` | Shown | `remote "other" is a place hidden from the agent; …` |
| A server's text of several lines, one of which looks like git's own (`On branch .env`) | Shown | Checked |
| `ref 'refs/heads/vault'` in git's own words, a forced update of the branch `vault` | Replaced | Shown: a branch is no file |

## Roadmap items

- One check for every word of git's that may name a hidden file, with the word tables of spec 235's tests

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My hidden files stay hidden, their names too | Spec 220 |
| — | When git refuses something, the agent reads why and can go on | Spec 232 |

## Design

**One check.** One function decides whether a line names a hidden file, and one turns a text into what may be shown. The results of all operations, failed runs, failed lookups, `add`, `restore` and JHarness's own line about a lock use them.

**Where a name starts and ends.** Next to every character that isn't a letter, a digit or an underscore of any script. A dash, a full stop, a slash, `+`, `@` and `~` can be in a name, so they end one only where nothing of a name goes on. The line is also read as if the name went on over such a character: `my secret.txt`, `a (1).key`.

**What isn't a file's name.**

| What | Where |
| --- | --- |
| A word that the request itself gave (its rev, branch, remote) | Where the whole stretch is that word or lies in it. `main passwords.txt` isn't the branch `main`. No name goes over the word where git puts it by itself: in quotes, or behind `: ` or `ref ` at the end of a line |
| The remote's address | Itself, also with `.git` or `/` behind it, and `/pull/new/` before the branch. Any other path behind it is checked, from each of its folders on, also with its `%`-escapes undone |
| `refs/heads/…`, `refs/remotes/…`, `refs/tags/…` | In git's own lines, not in a server's |
| Lines in the forms git has for branches and commits | In git's own lines. After `fatal:`, a server's refusal of the pushed branch, and in a call to a remote any `error:` or `warning:` but the two that only name refs and the address, all that follows may be the server's. That place is looked for in the whole text, before anything is cut or replaced |

**A refusal** repeats the last 30,000 characters of git's words, cut before the check, and always tells the exit code.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | One function decides about a line, one about a text; the rule of failed runs and the second path check are gone |
| AC-02 | In a failed `status`, `diff`, `show`, lookup, `add` or `restore` only the line that names a hidden file is replaced, behind git's label. The exit code is told. A refusal repeats at most 30,000 characters, cut before the check, and a line that was cut isn't shown |
| AC-03 | A name is recognized with spaces, in quotes, with git's escapes, on both sides of a rename, before a carriage return, in color codes, brackets or backticks, at the end of a sentence, and next to any punctuation or space of any script; a denied path also behind `a/`, `b/`, `/` and in a link to the remote. Names that only have a hidden one in them (`x.env`, `server.pem.txt`) are shown |
| AC-04 | A path that leaves a hidden folder with `..` names that folder. Messages about `.git/modules/NAME` and `.git/worktrees/NAME`, the line about a lock, and refusals of what is odd in git's own folder, name no hidden NAME; `.git/config`, `.git/index.lock` and a visible NAME are shown |
| AC-05 | A remote whose address is a path in a hidden folder isn't named by `fetch`, `push`, `pull`, `pr`, `prList` and `prView`; one with a host is |
| AC-06 | In a server's text no line passes for one of git's own forms |
| AC-07 | What the request gave is passed over only as a whole and never cut out of the text: a link to `config/prod` is hidden also when the branch is called `prod` |
| AC-08 | git's ordinary messages stay as it wrote them, also when a deny-listed name is a word in the remote's address or in a ref, or the branch that the request names: a rejected push, a failed sign-in with its hint, an unknown repository, a new, updated, forced or deleted branch, `cannot lock ref`, the link to open a pull request |
| AC-09 | The bounds stay: 10,000 names a call, 4,096 characters a line, the call's time; and every try counts towards 4,000,000 steps a call, by its length, so that 150,000 characters of any text take about 3 s at most, and 5 s in a workspace below the repository's top, where each name is two paths. Ordinary text shows as much as before there too. The last 8 lines are looked at before all else, so git's reason is shown however much a server says. What isn't checked is counted and not shown |
| AC-10 | The canary leak test has rows for a server's answer to a failed `fetch` and for the refusals of `pr`, `prList` and `prView` |
| AC-11 | User guide and threat model say the above and the limits below |

## What remains

| Limit | Why |
| --- | --- |
| A name right after a letter of a script without spaces (`文件.env`) isn't recognized when it is in the list by its exact name | Nothing tells where the word ends and the name starts |
| A file that is only in git's history and was hidden by a link then | Spec 254 |
| A pull or switch that brings a denied link may name the file it leads to in git's message of that call | The list of links is renewed after the call (spec 254) |
| With a branch named like a hidden file, a server's line that names it in other words than those above is replaced, and so is a link to it, unless it is the remote's address and `/pull/new/` | The words may as well mean the file |
| In a call to a remote, an error of git's that isn't `cannot lock ref` or `failed to push some refs`, and what follows it, is replaced when it names a branch called like a hidden file. A newer git's `error: fetching ref refs/remotes/origin/vault failed: reference already exists` loses its reason so | The line may be the server's |
| A path of the list in a link to the remote by another host name or `http:` is missed when the list has it with its folder | Only the address itself tells where the path starts |
| Of 30,000 characters of ever new words only the last third or so is checked and shown | The bound of 10,000 names, as before |
| git's own warnings among the lines of a `log` or `branch` that succeeds aren't checked | As before: they are about settings and refs |

## Out of scope

- A hidden file's text: `status`, `diff` and `show` leave that out since spec 216.
- The events of git's processes, which are for the user (D-250).
