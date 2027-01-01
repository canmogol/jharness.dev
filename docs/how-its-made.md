# How JHarness is made

Most of the code, tests and documents in this repository were written by Claude, Anthropic's AI model, working in Claude Code. This page says who does what, how a change gets in, and what keeps the result honest. Every step leaves something you can read here. [How JHarness is built](https://jharness.dev/how-its-built) shows the same in pictures.

## Who does what

| Who | Does |
| --- | --- |
| The maintainer, a person | Decides what gets built, settles the questions of design and behaviour, uses JHarness daily and reports what goes wrong, and approves each release |
| The lead, a Claude session | Plans the work, briefs the others, reads their changes, merges pull requests that passed every check, and keeps the documents current |
| Builders, separate Claude sessions | Write one spec each: its plan, its code and its tests |
| Reviewers, separate Claude sessions | Look for faults in a change they didn't write, without the author's notes |
| Testers, separate Claude sessions | Install a release candidate on clean machines and use it with only the user guide and the release notes, not the code |

Claude merges pull requests itself (D-186). It doesn't decide on a release: each tag needs the maintainer's yes.

## How a change gets in

1. **A spec.** A feature starts in `specs/NNN-<slug>/` with stories and acceptance criteria. Open questions go to the maintainer; answers that shape the design are recorded in [`product/decisions.md`](../product/decisions.md) with their reasons.
2. **A plan,** checked against the [constitution](../product/constitution.md), the rules that no feature may break.
3. **The code and its tests.** Each task names the acceptance criterion it proves. A security bug gets a test that fails first.
4. **A review** by a session that hasn't seen the author's reasoning, [deep for everything about security](testing/adversarial-review.md). A finding counts only when it was shown to happen. Findings and what became of them stand in the pull request.
5. **CI** on Linux (x86-64 and ARM64) and macOS. Nothing is merged while a check is red.
6. **Before a release:** a [release test](testing/release-test.md) on clean machines, [evaluation tasks with real models](testing/evals.md), and the maintainer's yes. What the testers found is in [`findings/`](../findings/README.md), the faults that weren't fixed too.

## What keeps it honest

The sessions that write, review and test are the same kind of model, so they can share a blind spot. That is why much of the checking doesn't rest on a model's judgement:

- **Planted faults.** Every night small faults are put into another part of the security-critical code, and the share that the tests notice may not fall.
- **Comparisons.** Much of the program is compared with the version before it on random input, not only tested against what its author expected.
- **Random and hostile input** for parsers and rules, and suites that play a hostile repository and a hostile model ([all kinds of tests](testing/README.md)).
- **Real use.** Some faults were found by nobody but the maintainer at work, such as panes in the browser view that moved by a fraction of a pixel.

An example from the release test of 0.0.8, which went out as 0.0.9: it found that JHarness looked up a host's name before it asked about the host, so a made-up name could carry data out. Every earlier review had missed it. The fix went through three rounds of review, and a tester then watched the network from outside to see that no lookup left the machine before a yes ([F-A01](../findings/v0.0.8.md)).

## In the history

- Since 1 January 2027, commits that Claude wrote end with `Co-Authored-By: Claude <noreply@anthropic.com>`. Most earlier ones don't say so, although Claude wrote most of them too; the history isn't rewritten.
- On 1 January 2027 the repository held 248 specs, 280 decisions and 467 merged pull requests, since 17 November 2026.
- The instructions that Claude works by are in [`CLAUDE.md`](../CLAUDE.md).

JHarness is an independent project. Anthropic doesn't run or endorse it.
