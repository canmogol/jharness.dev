# CLAUDE.md

JHarness is a terminal coding agent whose model acts only by writing JavaScript that runs in a locked process. This repository ports JHarness 0.0.6, the last Java version, from Java to TypeScript on Bun. **The original (`third_party/jharness`, tag `v0.0.6`) is the specification**; read its code and tests, not your memory of them.

Read first: `product/constitution.md`, `product/architecture.md`, `product/differences.md`. Decisions: `product/decisions.md` (D-300 on are the port's).

## Set up

```sh
scripts/setup.sh          # the pinned Bun and the original's source
. ./env.sh                # puts that Bun on PATH, in every shell
bun check && bun test ./test
./build.sh                # programs into bin/here
```

## How to port a class

1. Read the class, its tests, and what calls it. Comments that give a reason are part of the behaviour.
2. Port its tests first, in `test/<folder>/`, with `describe("<JavaTestClass>")` and the Java method's name as the test's name, so that `scripts/test-map.py` can list what is missing. A test that can't exist here is listed in `test/not-ported.md` with the reason.
3. Write the module, in the folder `product/architecture.md` gives it. A file is named after the Java class in lower case (`SessionLog.java` is `sessionlog.ts`), or after what several small classes became together. Same behaviour, same limits, same messages to the letter (models, scripts and saved files depend on them); not the same shape. Prefer functions and plain objects to classes with one method, and leave out what Java needed and TypeScript doesn't. Expect about half the lines.
4. Compare with the original's own classes on random input where the input is data (paths, rules, settings, diffs, parsers, output filters): a small Java main in `compare/`, as `compare/security` does. **Prove the comparison can fail** (plant a bug and see it reported) before you trust a zero.
5. Record every intended difference in `product/differences.md`.

## Traps already found

- `os.homedir()` follows `$HOME`. Use `userInfo().homedir`, as the original uses the user database. So `HOME=…` before a run of JHarness, the original's or ours, doesn't keep it out of the user's real `~/.jharness`: always give `--home FOLDER` and `--cwd FOLDER`. The original's also needs `-Duser.home=FOLDER`: with `--replay` it reads the keys in the real home despite `--home`, and a run that names a real model then reaches it. Every model in a test or a comparison points at 127.0.0.1.
- A lone surrogate in a file name reaches the disk as U+FFFD. `events/paths.ts` refuses it.
- Java's `isBlank`, `strip`, `split` and case folding differ from `trim`, `split` and `toLowerCase`. `split(",")` in Java drops empty strings at the end.
- Java compares strings by UTF-16 unit, as `<` does here; `localeCompare` is something else.
- Class intersections (`v` flag) take 30 ms to compile. Use a lookahead.
- `JSON.parse` keeps the last of two equal keys, as Jackson does, but rejects text after the value, has no depth limit and turns big integers into doubles. Use `events/json.ts`: `parse` and `write` for values, `parseExact` where a number's text or the order of names matters.
- A plain object takes `__proto__` as a key. For names from outside use a `Map` or `Object.create(null)`.
- `Bun.spawn` inherits the environment unless `env` is given. Always give it.
- Bun reads `.env` and `bunfig.toml` from the current folder when it runs a script. Built programs have that off; tests that start `bun` in a folder must know it.
- A promise nobody awaits ends the program when it rejects. Await it, or catch it with a reason.

## Code rules

- TypeScript strict, erasable syntax, no packages at run time. ES modules with `.ts` in imports. Two spaces, lines up to 160 characters, double quotes, semicolons.
- `fetch`, sockets and `Bun.serve` only in `src/net`, `src/web` and the proxy bridge in `src/process`; processes only through the process runner in `src/process` and the engine in `src/engine`. Never a shell, never a command string.
- Files and folders come from `events/files.ts`, `events/paths.ts` and `events/safefs.ts`; the workspace is only touched through the file policy.
- A comment says why, makes sense on its own, and is short. Keep the original's reasons; drop what only described Java.
- Security rules have tests. A security bug gets a test that fails first.
- Never read or write the real `~/.jharness` in a test: always pass a temporary home.

## Work

- One branch for each part, based on `port`. The lead session merges reviewed parts into `port`, and `port` into `master` by a pull request when CI is green (the owner asked for that on 25 Dec 2026). Don't open pull requests for parts, builders never push to `port` or `master`, and nobody posts anything else online. Short imperative subjects. No `Co-Authored-By` line and no Claude attribution in commits or pull requests.
- Builders and reviewers work in worktrees of their own. A reviewer changes nothing.
- `scripts/worktree.sh BRANCH [BASE]` makes a worktree. Commit early and often, and push the branch: work that isn't pushed is lost when a session ends.
- Another part may be ported at the same time. If you need a module that isn't there yet, write against a small interface in your own folder, named after the original, and say so in your report. Don't port someone else's part.
- A part's report says what was ported, how many of the original's tests have a counterpart (`scripts/test-map.py`), what the comparison asked and found, what differs, and what is left. It never claims a check that wasn't run.
- Keep everything you generate (comparison output, compiled classes, scratch files) under `work/` in your own worktree. A shared scratch folder once let two builders overwrite each other's answers.
- Run test suites, comparisons and experiments through `scripts/capped.sh [SIZE] COMMAND...`, which gives them a memory limit of their own (4 GB unless you say otherwise). Once, a run without one used up the machine's memory, and the whole session with all its builders was ended.
- This machine is shared and has 8 cores. Don't leave processes behind, and end only your own.
- Never change another repository. `third_party/jharness` stays as it was fetched.
