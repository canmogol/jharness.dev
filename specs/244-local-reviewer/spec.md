# Spec 244 — The local reviewer as a mode of `jharness`

Status: In progress · Phase: Bun · Created: 2026-12-27

## Summary

The local action reviewer runs the Laya model in `jharness-model-helper`, the last Java program (D-108). It becomes a mode of `jharness` itself (D-311): the model's arithmetic in TypeScript, its matrix products in a small WebAssembly module. The scores stay the same, so the thresholds stay too.

| | Now | After |
| --- | --- | --- |
| Programs in an archive | `jharness`, `jharness-engine`, `jharness-model-helper` | `jharness`, `jharness-engine` |
| Size of an install | 54 MB for the helper | about 0.2 MB inside `jharness` |
| A review on the Linux server, median | 2.1 s | not above 1 s |
| Memory | 450 MB | about 100 MB |
| What the process may write | its kernel cache and the session's temp folder | the session's temp folder |

## Roadmap items

- The local reviewer without a Java program

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-3.8 | As a security-minded user, I want an optional reviewer model to flag actions that don't fit my task | `product/user-stories.md` |
| — | When I use no reviewer, or one behind a server, I neither download nor run anything for the local one | User, 2026-12-27 |
| — | When I update from 0.0.6 or 0.0.7, the program that nothing needs any more goes too, and mine don't | D-311 |

## Design

### The mode

- `jharness __reviewer --weights FILE [--threads N]` speaks today's protocol: one load line, then one answer line for each request line, with the request's `id`. It answers one warm-up question before it says that it is ready, whose right answer is known, and ends when its input does.
- JHarness starts it as it started the helper: through the process runner, in the OS sandbox, without network and without the project folder. It needs no folder to write to any more, and no semaphores on macOS.
- It is always the file of the running `jharness`. The rules of D-108 stay: not from inside the project folder, and not when others can write the file or its folder. Nothing chooses another one: no setting, no variable, no option.
- Started by hand, in a terminal or with other arguments, it says that it is a part of JHarness, how to turn the local reviewer on, and ends with exit code 2.
- It reads its input, the weights and nothing else. It opens no connection and starts no process.

### What it answers

- The question, the options and their layout, the rounding and the order of additions are today's, so that the scores are. Another layout, which the model was trained with, would need new thresholds: a later spec.
- A request may have up to 2,048 tokens, some 7,000 characters of English. A longer one is refused at once with an error that says so; the Java helper went on for longer than any timeout, so such a review ended the same way, only later and with a restart.
- The weights stay in their file: each thread reads the rows it needs. Memory doesn't grow with the number of requests.

### When something is wrong

| Case | What happens |
| --- | --- |
| No weights, another model, a damaged or a cut file: another SHA-256 than the pinned one, or another answer to the first question | A load line with `"status": "error"` and the reason, exit code 2 |
| Something is written to the file while it runs | The request gets an error line, and the process ends with exit code 1; JHarness starts it once more at the next review, which checks the file again |
| A thread fails, or the file can't be read | The request gets an error line; the next one tries again |
| A thread is gone | The request gets an error line, and the process ends with exit code 1; JHarness starts it once more at the next review |
| JHarness is gone | Its input ends, and so does it, in the middle of a review too |
| A review is cancelled, or late | As today: the answer carries its `id` and isn't taken for another's; after a timeout JHarness starts the process anew |
| The processor or the engine can't run the module | A load line with the error. In practice `jharness` itself doesn't start there: see `plan.md` |

### The old helper

- No script builds, fetches, packs or lists it. `install.sh` still places it when the archive that was asked for has one, as 0.0.7's does.
- An update removes `jharness-model-helper` beside the programs only when its SHA-256 is that of one we released, and says so. Any other file of that name stays, and the installer says that JHarness doesn't use it any more.

### Hosted reviewers

A System One server such as Jev (`reviewer.url`) works as before, with the same requests. Nothing of the local reviewer runs or is looked for then.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each of the 184 stored cases scores within 1e-6 of the Java helper's score, with the same outcome at the thresholds |
| AC-02 | The token ids of the stored texts are the Java helper's |
| AC-03 | Each layer's values on small made-up weights are those of a plain implementation of the same steps, for one thread and for several |
| AC-04 | The load line, the answers, the errors and the `id` are today's; the load line comes after a warm-up answer |
| AC-05 | Each case of "When something is wrong" ends as the table says, and none hangs |
| AC-06 | A review of up to 2,048 tokens is answered; a longer one is refused with its number of tokens |
| AC-07 | JHarness starts the mode through the process runner in the sandbox with no network, no project folder and no folder of its own to write to; a real review works there on all three systems |
| AC-08 | Started by hand it refuses politely; from inside the project folder, or when others can write it, JHarness doesn't start it and says why |
| AC-09 | CI builds the module again from its source with the pinned compiler and gets the same bytes; the module imports only memory |
| AC-10 | The archives, the installer, the formula, the bill of materials, the notices and the workflows have no model helper; an update removes ours and leaves any other |
| AC-11 | With a hosted reviewer no process starts, no weights are looked at and no part of the local reviewer is loaded |
| AC-12 | On the Linux server, in turns with the Java helper: median review not above 1 s, about 100 MB resident |

## Out of scope

- The layout the model was trained with, and new thresholds.
- A graphics processor, and a faster module.
- Another local model.
