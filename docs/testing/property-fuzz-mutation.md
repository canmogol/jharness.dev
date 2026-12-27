# Property tests, fuzzing, mutation testing and coverage

Spec 103, D-136; property tests on seeded input since spec 157 (D-193). The index of every test type is [README.md](README.md).

| Kind | State | Where |
| --- | --- | --- |
| Property tests | Here, on every run | `*PropertiesTest` |
| Damaged input for four parsers | Here, on every run, from a seed | `*FuzzTest` |
| Fuzzing guided by coverage | Planned ("Test strength" in the [roadmap](../../product/roadmap.md)). The Java version fuzzed the same four parsers with Jazzer, five minutes each a night | — |
| Mutation testing | Planned, the same row. The Java version ran PIT every night on its security, net and process modules, with a threshold for each | — |
| Coverage | Planned, the same row. The Java version reported it, and held a floor for its sandbox, process, net and security modules | — |

So nothing here says yet how much of the code the tests reach, or whether they would notice a fault in it.

| Test | File | What must hold |
| --- | --- | --- |
| `PathPropertiesTest` | `test/security/filepolicy.test.ts` | No path leaves the workspace or reaches a denied file |
| `RangePropertiesTest` | `test/net/rules.test.ts` | An address is in a range exactly when its bits say so |
| `UnitsPropertiesTest` | `test/config/values.test.ts` | A size or time is exact or refused |
| `ToolArgsPropertiesTest` | `test/process/tooldefinition.test.ts` | A value reaches a tool's arguments only when it matches its pattern |
| `TerminalSafePropertiesTest` | `test/cli/headless.test.ts` | No control or bidi character reaches the terminal |
| `SettingsFuzzTest` | `test/config/settings.test.ts` | Broken settings give a settings error, nothing else |
| `RulesFileFuzzTest` | `test/net/rules.test.ts` | The same for `network.rules` |
| `ToolDefinitionFuzzTest` | `test/process/tooldefinition.test.ts` | The same for tool definitions |
| `JsBlocksFuzzTest` | `test/agent/replies.test.ts` | Finding code in a reply never throws, and gives a part of the reply |

```sh
bun test ./test -t 'PropertiesTest|FuzzTest'                    # six seconds
JHARNESS_SEED=99 bun test ./test -t 'PropertiesTest|FuzzTest'   # other input for those that read it
```

- Input comes from `Gen` (`test/support/gen.ts`), or from `forAll` (`test/support/help.ts`), which tries every edge case first and names the try, the seed and the input of a failure.
- A seed is fixed, so each run asks the same. A failure is a bug: fix it, don't try again. The input becomes an edge case or a test of its own.
- Keep test dependencies that print instructions into build output out of the build (D-193).
