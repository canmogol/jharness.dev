# Plan 075 — Local reviewer

Spec: `spec.md` · Status: Done · Created: 2026-12-01

## Approach

- **Config.**
  - `ReviewerSettings` learns `model: "local"`: no `url` or `apiKeyEnv` with it, and per-model threshold defaults.
  - `isLocal()` tells `Session` which reviewer to build.
- **Model store** (`jharness-net`, new `models` package).
  - `LocalModels` holds the one catalog entry for Laya: name, file name, pinned URL, SHA-256, size and license.
  - `ModelStore` handles `~/.cache/jharness/models` (outside `~/.jharness`, which the child sandbox hides):
    - downloads to a temp file in that folder, hashing while it writes;
    - moves the file into place only when the hash matches;
    - removes the temp file on any failure.
  - The download uses `HttpClients.create()` behind an `EgressProxy` that loads the user's `~/.jharness/network.rules`. Before asking, the pull names the lines it adds when missing, `allow huggingface.co` and `allow *.hf.co` (the CDN that `resolve` URLs redirect to); then it writes them (`network.rule_added`). Redirects are followed by hand, and https never moves to http.
  - Events: `model.download.started`, `model.download.completed` (bytes, sha256, ms), `model.download.failed`, `model.removed`.
- **CLI.**
  - `ModelsCommand` is a picocli subcommand: `jharness models`, `models pull NAME [--yes]` and `models remove NAME`.
  - It writes its events to a log under `~/.jharness/logs/`, which `jharness log` reads.
- **Helper** (new module `jharness-model-helper`, rewritten from `spike/model-helper/`).
  - `Helper` takes `serve --weights --kernel-cache` only.
  - Laya runs through `ModernBertDecisionModel.open(path, kernel)` with `NativeGgufMatrixKernelProvider`, and the kernel cache is set by `models.native.kernels.cache`.
  - It uses no `ModelJarInstaller` and no network.
  - It keeps the spike's two substitutions (`Arena.ofShared` and `CpuTopology.sysctlInt`) and its reachability metadata.
  - An architecture test checks that the module has no `HttpClient`, `Socket` or `ProcessBuilder`.
- **Starting it** (`jharness-process`).
  - `Executables.modelHelper()` resolves `jharness-model-helper` in the folder of the running binary's real path; on the JVM it finds none, and session tests set a locator.
  - `ModelHelper` runs it through `ProcessRunner.start` with `Grants(List.of(kernelCache), false)`, creating the kernel cache first since the sandbox binds it.
  - The thread that starts the helper reads its output for as long as it runs: bubblewrap's `--die-with-parent` fires when the starting *thread* exits.
  - Requests carry an `id` the helper echoes, so a late answer is dropped.
- **Reviewer** (`jharness-net/review`).
  - The state, threshold mapping and events move out of `SystemOneReviewer` into a shared base.
  - `LocalReviewer` asks through a `Link`; `Session` links it to a `ModelHelper` (in `jharness-process`, which owns the live process and one request at a time, bounded by `timeoutMs`).
  - `ModelHelper` handles the background start, one restart and the `reviewer.helper.*` events.
  - `SystemOneReviewer.INSTRUCTIONS` becomes the short proposition.
- **Session.**
  - It builds `LocalReviewer` when `isLocal()`.
  - It starts the helper in the background and stops it on close.
  - It writes the start-up line for each state: ready, loading, no weights, no helper.
- **Build and release.**
  - The helper module goes in the native profile.
  - `ci.yml` builds it per target. Its native step restores Laya from an `actions/cache` keyed by the SHA-256, otherwise pulls it, then runs `review-check`: one fitting and one misfit action.
  - `release.yml` and `package.sh` pack both binaries; `install.sh`, the Homebrew formula and `release-check.sh` cover the helper.
- **Measurement.** The 16 cases move to the helper's tests as JSON. A `bench` script runs them on each target, and the results go in `docs/local-reviewer.md`.
- **Docs.**
  - D-108 and Q117, and constitution 1.7.
  - User guide, README and tech-stack.
  - Roadmap: tick the item and add the later items.
- **Upstream asks.** File the two upstream asks, and link them from D-108.

## GPU: checked, not needed now

The question was whether Laya can use the GPU (Metal, CUDA, Vulkan). I checked the ModelJars 0.1.81 jars (models 0.5.23):

| Finding | Evidence |
| --- | --- |
| No GPU kernel exists | The only `GgufMatrixKernelProvider` service is `NativeGgufMatrixKernelProvider`; `RustGgufBatchedMatrixKernel` is the only other kernel |
| The Rust kernel is CPU code | `libjmodels_kernels.so` needs only `libc`, `libm`, `libgcc_s` and `ld-linux`; the macOS dylib links only `libSystem` and `libiconv`; no Metal, CUDA or Vulkan library or string in any jar |
| `ModelBackend` has no GPU choice | `AUTO`, `JAVA`, `NATIVE` |
| The ONNX backend is pure Java | `models-backend-onnx` runs its own operators (`OnnxKernels`, `Simd`), with no execution providers |
| Laya is qualified on the CPU only | `decisionQualification.laya_q8_0.backend=pure-java` |

A GPU path would mean new kernels in ModelJars (Metal on macOS, CUDA or Vulkan on Linux) behind the `GgufBatchedMatrixKernel` interface. It would need:

- the Metal framework on macOS;
- on Linux, NVIDIA's driver and CUDA runtime, or a Vulkan loader;
- a Native Image check on each target;
- a fallback to the CPU, because CI runners and many machines have no usable GPU.

It isn't needed now:

- On the CPU a review takes 1.2 s on the Mac and 2.0 s on the VPS, within the 3 s timeout.
- The review runs while the coding model waits for the verdict.
- When the coding model runs locally through Ollama or llama.cpp, the GPU memory already belongs to it; Laya would need about 450 MB more on top.

It goes on the roadmap as a possible later item, for a slower CPU that misses the timeout.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Adds a second binary, used only when the user turns on the local reviewer; everything else still runs from `jharness` alone. Amended in 1.7 (D-108): the helper is the one shipped second binary, started as a child process | Yes, with the amendment |
| II Host owns side effects | The host downloads, starts and talks to the helper; agent JS can't reach any of it | Yes |
| III Untrusted | Isolates unchanged | Yes |
| IV No shell | Started only through `ProcessRunner` as a fixed executable next to `jharness`, with typed arguments and no network, sandboxed; the helper starts no process itself. Amended in 1.7 (D-108) | Yes, with the amendment |
| V Proxy | The download goes through the egress proxy and the user's rules file; the helper has no network in the sandbox and no network code | Yes |
| VI Strings | Nothing new crosses the isolate boundary | Yes |
| VII Safe by default | Off by default; only tightens; failures follow `onError`; projects can't set it; no secrets | Yes |
| VIII Events | `model.download.*`, `model.removed`, `reviewer.helper.*`, and the existing `review.*` events | Yes |
| IX Native first | ModelJars, built only into the helper, is natively built and tested on all three targets in CI | Yes |
| X Tested | Settings, store (checksum, partial file), executable resolution and sandbox, helper protocol and failures, session, native review on each target | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [x] Native helper and `jharness` local review on Linux and macOS
- [x] TUI start-up lines checked in a terminal on both machines
- [x] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A slower machine misses the 3 s timeout | The review follows `onError` (asks); `timeoutMs` can be raised; a GPU kernel is a later item |
| The pinned Hugging Face revision moves or vanishes | Pinned by revision and SHA-256; a wrong file is never kept; the error says so |
| Hugging Face's CDN host changes | The pull's allow list is one constant; the error names the refused host |
| The two substitutions break on a ModelJars upgrade | Upgrades are pinned; CI's native review catches it; upstream asks would remove them |
| Laya's thresholds come from 16 cases | Users can set their own; calibration is a later item |
| The short question weakens Jev | One question keeps the code simple; the state still says the action is data; a user who wants the old question can run their own server |
| A second binary and 450 MB of weights | Optional; nothing is downloaded until asked |
