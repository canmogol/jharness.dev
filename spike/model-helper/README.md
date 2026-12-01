# Model helper spike (spec 074)

Throwaway code for the question in D-035: a native helper binary that answers System One questions with a local model over stdio. Results: [`docs/model-helper-spike.md`](../../docs/model-helper-spike.md).

| File | What it does |
| --- | --- |
| `Helper.java` | `serve` (one System One request per line on stdin, one answer per line on stdout) and `bench` (the reviewer cases) |
| `Cases.java` | 16 reviewer cases: a request, an action, and whether it fits |
| `NativeSubstitutions.java` | Native image only: `Arena.ofShared` backed by `Arena.ofAuto`, and `sysctl` through FFM |
| `native-config/` | Reachability metadata traced on Linux and macOS, plus the `sysctlbyname` downcall |
| `run-bench.sh` | JVM and native benches on this machine |
| `trace-and-bench.sh` | Traces the config on this machine (merged into `native-config/`), then `run-bench.sh` |

Build: `mvn package` (JVM), `mvn -Pnative package` (`target/jharness-model-helper`). ModelJars downloads the weights on first use: Laya 449 MB, Qwen3.5-0.8B 532 MB.
