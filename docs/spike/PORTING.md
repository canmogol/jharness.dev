# What a port would cost, and on which systems it would run

25 December 2026 · follows [REPORT.md](REPORT.md) · JHarness 0.0.4, Bun 1.5.0

## 1. The answers

| Question | Answer |
| --- | --- |
| What does the port cost? | **About 5 to 7 weeks of one person, nearly all of it reading and deciding.** Writing it is the small part: 14 to 66 hours of an AI agent's work, about $190 to $325 at list prices. The weeks rest on assumptions (section 3), the hours on two measurements |
| Can it run on Linux x86-64, Linux ARM64 and macOS? | **Yes.** The engine and the ported module run on all three. macOS's wall around agent code is weaker in one point: no hard memory limit |
| Do we need all three systems to **build**? | **No.** One Linux machine builds for all of them, in about a second each. JHarness needs a machine of each kind today |
| Do we need all three to **test**? | **Yes, before each release.** The wall is a different one on each system, and the Mac showed holes that Linux can't show |

**It doesn't change the recommendation: stay with Java.** The price is lower than I expected, but what users would gain is still small (REPORT.md, section 11).

## 2. What the test port cost

I ported `jharness-security` (file policy, deny list, permissions, trust) with its tests, plus `RealPath` from `jharness-events`. It is in `port/`.

| | Java | TypeScript |
| --- | --- | --- |
| Program, lines of code | 1,974 | 1,024 |
| Tests, lines of code | 3,095 | 1,735 |
| Tests | 142 | 146: 140 of Java's, 6 new |

Lines of code leave out comments, blank lines and Java's imports.

**It took 31 minutes, from the first look to passing on Linux x86-64, Linux ARM64 and macOS.** That was 38 calls to Claude Opus 5.6 with 121,000 tokens written, about $7 at list prices ($4 in, $20 out, $8 cache write and $0.20 cache read per million). No person has reviewed the result.

Two of Java's tests have no counterpart by name. One tests a per-thread variable that the new design doesn't have. The other compares globs with the JDK's; the comparison below does that.

**How I know it does the same.** `port/compare/run.sh` asks the port and JHarness's own Java classes the same random questions: 6,000 deny lists with 40 paths each, 75,150 policy calls and 19,142 names. All answers match, except for 4 names with letters that Bun's newer Unicode version treats differently. A second set of questions gave 5 such names and nothing else.

I also planted 31 bugs. The tests or the comparison caught 27. Of the other 4, one can only show on a disk that ignores case, and the Mac's tests caught it. Three sit in second checks behind a first one.

**What went wrong on the way**
- **The ported tests all passed while the port still had a bug.** On macOS the deny list let the Turkish letters `İ` and `ı` through where JHarness refuses them. Only the comparison found it.
- **My first comparison compared nothing** and reported no differences. The planted bugs gave it away.
- **Character classes were 1,500 times too slow** when written the way the JDK writes them: 30 ms to compile each. Bun compiles another form in 0.02 ms.
- **`os.homedir()` follows `$HOME`.** Used as is, a changed variable would have left the real `~/.jharness` unguarded.

A port of the rest would meet more of these. Tests alone won't find them all.

## 3. What the rest would cost

| Basis | Measured | For the rest: 65,400 lines of program, 74,400 of tests |
| --- | --- | --- |
| Easy code: this module | 6 min and $1.30 for 1,000 lines of Java, tests included | 14 hours, $190 |
| Hard code: the spike itself (engine, sandbox, drop-in, probes) | 53 min and $4.30 for 1,000 lines written | 66 hours, $325 |

- **Most of what is left is hard code.** This module is pure rules: no threads, no screen, no network. Processes, the terminal UI, the agent loop and networking are more than half of JHarness. Expect the upper end, and keep the same again in reserve for fitting the parts together.
- **A person's time is the real price.** The rest would be about 34,000 lines of program and 42,000 of tests to read. At 300 and 1,000 lines an hour that is 155 hours, or 4 weeks. I add 1 to 3 weeks for decisions, the terminal UI and trying it on three systems. **These rates are my assumptions, not measurements.** Without that review, nobody knows the code that guards users' keys.
- **The target stands still.** If the owner decides to migrate, work on JHarness stops. That matters: between v0.0.3 and v0.0.4, tagged 18 days apart, it had 1,459 commits, and a port couldn't have kept up. The price is 5 to 7 weeks without new features or fixes for users.

## 4. The three systems

| | Linux x86-64 | Linux ARM64 | macOS, Apple silicon |
| --- | --- | --- | --- |
| Tested on | This machine | A virtual machine, Ubuntu 24.04 | A real one, macOS 27.2 |
| Ported module | 144 of 144 tests | 144 of 144 | 146 of 146 |
| Limits held (`hostile.py`) | 67 of 67 | 66 of 67, and the miss is harmless | 64 of 67, and 60 of 67 on a busy machine (below) |
| Attempts from a taken-over process that failed (`escape.py`) | 276 of 277 | 270 of 271 | 252 of 254 |
| Wall around agent code | bubblewrap, cgroup, two seccomp filters | The same, with other system call numbers | Seatbelt: everything denied from inside, before agent code runs |
| Hard memory limit | Yes, by the kernel | Yes | **No.** The host looks every few ms; scripts reached up to 648 MB with a limit of 512 |
| Engine ends when its host is killed | At once | At once | At its CPU limit, or when it next asks the host something |
| Drop-in program | Built and tested | Not tried | Not tried. It opens files through `/proc`, which macOS lacks |

- **The harmless miss** is a script that fills 1.5 GB before the test's stop at 1 s arrives, so the memory limit stops it first. These machines are faster than the one the test was written on.
- **What macOS missed:** up to 3 cases went over the hard memory limit, as nothing but the host's look stops them there. One is the harmless miss above. One is the failed start below. In the second run, 3 cases ended 1.4 to 17 s late by the clock while other work kept the machine busy; each had used exactly its CPU limit.
- **The odd one in `escape.py` on Linux** is the comparison mode that keeps one process for several runs. The design doesn't use it.
- **macOS needed more than "deny everything".** That rule still let a process list all others, and make shared memory that outlives it. Both are closed now. What is left is harmless: the process sees its own number, and a signal that does nothing "succeeds".
- **Seatbelt's interface is marked deprecated by Apple.** JHarness already relies on it for build tools.
- **Opening files safely on macOS** has an answer: the flag `O_NOFOLLOW_ANY` refuses any link on the way and works from `node:fs`. I tried it for reading only.
- **Once the engine did not start again** on the Mac, after a run of 30 s. It didn't happen in the second run or in 60 starts in a row. I don't know why it happened.
- **Intel Macs** are out of scope.

## 5. Build times, and which machines you need

| | JHarness today | Bun, on one Linux machine | Bun, on the system itself |
| --- | --- | --- | --- |
| Linux x86-64 | 11.2 min | 1.1 s | 1.1 s |
| Linux ARM64 | 12.3 min | 0.9 s | not measured |
| macOS, Apple silicon | 33.3 min | 1.9 s | 0.2 s |
| Machines needed | One of each kind | **One** | |

JHarness's times are the build jobs of its v0.0.4 release on GitHub; v0.0.3 took 7.2, 8.4 and 17.5 minutes. They also contain set-up and checks, so they aren't pure compile times. Its main program alone took 9.6 minutes on this machine. Bun's times are for both programs, engine and host (medians of 3, on a busy machine), without the type check (0.3 s). The first build for another system also downloads Bun for it, once.

**To build, one machine is enough.** GraalVM's `native-image` can't build for another system, which is why JHarness needs three. `bun build --compile` can: the engine and `jsbox` built here for ARM64 and macOS were byte for byte the same as those built on the Mac, and they ran there with a valid (ad-hoc) signature.

One limit: **a Mac program people download in a browser** needs Apple's signature and check. I didn't test that. JHarness's release doesn't do it today.

**To test, you need all three,** but not all the time:

| When | Where |
| --- | --- |
| Every change | Linux x86-64: tests, limits and escape attempts |
| Changes to the engine, sandbox, paths or Bun's version | All three |
| Every release | All three |

The reasons from this work: the system call numbers differ on ARM64, and one wrong number is a hole or a crash; the memory pages can have another size there; macOS has another wall altogether; and its disk ignores case, which decides what the deny list must refuse.
