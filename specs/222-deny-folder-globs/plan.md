# Plan 222 — A denied folder denies what it holds

Spec: `spec.md` · Status: Done (D-255) · Created: 2026-12-22

## Approach

- Regression tests first, failing on today's code.
- One change in `DenyList.denied`; every caller (`FilePolicy`, `JavaSearch`, `BuildOperations`, `deniedInWorkspace`) gets it.
- One agreement test over all the readers of the deny list, so they can't drift apart again.

## Design

| Piece | Where |
| --- | --- |
| Folders above the path | `DenyList.denied`: one match of what a glob names and everything in it |
| `reads` stays exact | `DenyList.only` (used by `ChildSandbox` as `readable`) keeps the whole-path match |
| Spellings (Q-1) | Each glob gets one meaning in `DenyList`; `ripgrepGlobs()` gives rg the same |
| The walk | `WorkspaceHides`, out of `ChildSandbox`; a folder read back that holds a hidden path is bound before the hidden ones, so those stay hidden; the rest after them |
| Tests | `DenyListFolderTest`, `FilePolicyTest`, an agreement test in `jharness-process`, a `reads` case in `ChildSandboxTest` |
| Docs | `product/decisions.md` (D-255, Q266), `docs/testing/threat-model.md` (T-10), `docs/user-guide.md`, `product/roadmap.md` |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Add `/**` to every path glob when it is read | `x/**` also matches below nested folders (`sub/x`), so `a/vault` would deny `b/a/vault` too |
| The wider match for `reads` as well | It would show children files that stay hidden today |
| Fold it into spec 220 | That comes after 0.0.4; the user wants the gap closed before it |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only | Yes |
| III Untrusted | No isolate change; the file policy only gets stricter | Yes |
| IV No shell | No new process; rg keeps typed arguments | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Closes a path past the deny list; `reads` doesn't widen | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency, no reflection | Yes |
| X Tested | Regression test first; agreement test across all readers | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Checks

- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-sandbox,jharness-agent -am verify`
- [x] `ThreatModelTest`, `ApiReferenceTest`, `SystemPromptTest`, `SkillsTest`
- [x] macOS run of the new and touched tests
- [ ] CI green
