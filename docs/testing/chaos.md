# Chaos tests

Spec 163, D-199. The index of every test type is [README.md](README.md).

Fault-injection tests make each outside party fail the way real ones do and check that JHarness recovers: the documented retry, a message that says what failed, no hang, a valid session log, the prompt back, nothing left running.

| Area | Tests | Fake |
| --- | --- | --- |
| Model server | `ModelChaosTest`, `SessionChaosTest` (`jharness-testkit`), `TuiChaosTest` (`jharness-cli`) | `ChaosServer` |
| MCP server | `McpChaosTest` (`jharness-testkit`) | pipes, `ChaosServer` |
| Egress proxy | `EgressProxyChaosTest`, `EgressProxyAnswerTest` (`jharness-net`) | a socket upstream; a client still sending its body |
| Processes | `ProcessChaosTest` (`jharness-process`) | shell fixtures in the OS sandbox |
| Files | `SessionLogChaosTest` (`jharness-events`), `FileChaosTest` (`jharness-agent`) | a failing stream, `chmod`, blocked paths |
| Subagents | `SubagentChaosTest` (`jharness-agent`) | a provider that throws, one that hangs |
| Native binary | `scripts/chaos-check.py`, in the `native jharness` job | a Python fault server |

`ChaosServer` and `LogCheck` are in `jharness-events`' test jar (`dev.jharness.testing`): queue a fault per connection (`Respond`, `DropAfter`, `StallAfter`, `Silent`, `Garbage`, `Flood`, `Reset`), point a profile or client at `baseUrl()`, and check the log with `LogCheck.valid(path)`. A new outside dependency, or a new way one fails, gets a row; a fault that finds a bug gets its failing test first. Every call that could hang runs under a deadline, so a regression fails instead of hanging the build.

```sh
mvn -pl jharness-cli,jharness-testkit -am test -Dtest='*ChaosTest' -Dsurefire.failIfNoSpecifiedTests=false
python3 -I scripts/chaos-check.py jharness-cli/target/jharness      # after a native build
```
