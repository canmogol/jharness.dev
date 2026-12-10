# Plan 132 — A saved project rule answers before the reviewer

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `ActionReviewer` gains `checks(op, agent)`: the rule checks alone, never the model. The default, for a reviewer without checks, keeps.
- `DecisionReviewer` moves its rule checks into `checks` and calls it first in `review`, so both paths run the same checks and emit the same `review.check`.
- `PermissionEngine.decide`: after plan mode, with a reviewer on, `saved = kind != CONFIG && rules.allows(op)`. Saved: call `checks`; an ask asks (with the check's reason), a deny denies, else emit `review.skipped` and allow as "saved project rule". Not saved: `review` as before. The rest of `decide` doesn't change.
- `review.skipped` in `EventTypes` (`api`, `kind`, `reason`), `LogFormat` and `EventPrinter` (a dim step line).
- Tests first: `SavedRuleOverReviewerTest` failed on the old order (the user's report: "always" asked again); then the fix.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | The gate stays in the host; nothing new runs | Yes |
| III Untrusted | No sandbox change; the agent can't add a saved rule (only the user's answer or the user's own file can, D-040) | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network; the skip sends nothing to a reviewer server | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | The reviewer still only tightens: a covered action was already allowed by the user's own explicit rule, which the reviewer never had the power to grant. It is still not the only gate: file policy, deny list, proxy rules, plan mode, CONFIG questions and the rule checks all run as before. The rule checks still ask for covered actions. The only loss is the model's view of an action the user said "always" to, written down in D-166 with its limit (broad rules such as `git commit` cover every commit) | Yes |
| VIII Events | `review.skipped` with the host envelope; `permission.decided` carries the reason | Yes |
| IX Native first | No reflection or resources; native build in CI | Yes |
| X Tested | Regression test first; unit, reviewer and session tests | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Order | `jharness-security/src/main/java/dev/jharness/security/PermissionEngine.java`, `ActionReviewer.java` |
| Rule checks alone | `jharness-net/src/main/java/dev/jharness/net/review/DecisionReviewer.java` |
| Event | `jharness-events/.../EventTypes.java`, `jharness-cli/.../LogFormat.java`, `EventPrinter.java` |
| Tests | `SavedRuleOverReviewerTest`, `ReviewerGateTest` (security), `LocalReviewerTest` (net), `ReviewerSessionTest` (agent), `LogFormatTest` (cli) |
| Docs | `docs/user-guide.md`, `docs/local-reviewer.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A broad saved rule (`git commit`, `POST host`) hides many actions from the model | Written in D-166 and the user guide, with how to remove the rule; the rule checks still cover pushes, PRs, CI, setup, manifests, deleted tests and destructive MCP tools |
| A prompt-injected agent gets a saved rule | It can't: rules come only from the user's answer or the user's own `permissions.json` (D-040) |
| A future reviewer adds checks but forgets `checks` | `ActionReviewer`'s Javadoc says a reviewer with checks must override it; `DecisionReviewer.review` calls `checks`, so there is one code path |
