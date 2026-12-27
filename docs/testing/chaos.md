# Chaos tests

Spec 163, D-199. The index of every test type is [README.md](README.md).

Fault-injection tests make each outside party fail the way real ones do and check that JHarness recovers: the documented retry, a message that says what failed, no hang, a valid session log, the prompt back, nothing left running.

| Area | Tests | File | Fake |
| --- | --- | --- | --- |
| Model server | `ModelChaosTest` | `test/llm/providers.test.ts` | `ChaosServer` |
| | `SessionChaosTest` | `test/agent/scenarios.test.ts` | `ChaosServer` |
| | `TuiChaosTest` | `test/cli/tuilive.test.ts` | `ChaosServer` |
| MCP server | `McpChaosTest` | `test/mcp/mcp.test.ts` | fake servers over pipes, `ChaosServer` |
| Egress proxy | `EgressProxyChaosTest` | `test/net/egressproxy.test.ts` | a socket upstream |
| | `EgressProxyAnswerTest` | `test/net/egressproxyanswer.test.ts` | a client that is still sending its body |
| Processes | `ProcessChaosTest` | `test/process/chaos.test.ts` | shell scripts in the OS sandbox |
| Files | `SessionLogChaosTest` | `test/events/sessionlog.test.ts` | a disk that fills up in the middle of a line |
| | `FileChaosTest` | `test/host/filecalls.test.ts`, `test/agent/extensions.test.ts` | `chmod`, blocked paths |
| Subagents | `SubagentChaosTest` | `test/agent/subagents.test.ts` | a model that throws, one that hangs |
| The built program | `scripts/chaos-check.py`, in the `programs` job | | a Python server that fails at the socket |

- `ChaosServer` (`test/support/chaosserver.ts`) answers each request with the next queued fault: `respond`, `drop`, `stall`, `silent`, `garbage`, `flood` or `reset`. Point a profile or client at its `url`.
- `validLog(path)` (`test/support/logcheck.ts`) checks the session log: every line an event that fits the contract, ids in order, every turn that started also ended.
- A new outside dependency, or a new way one fails, gets a row. A fault that finds a bug gets its failing test first.
- Every call that could hang runs under a deadline, so a regression fails instead of hanging the run.

```sh
scripts/capped.sh bun test ./test -t ChaosTest        # under a minute
python3 -I scripts/chaos-check.py bin/here/jharness   # after ./build.sh; nine cases, ten seconds
```
