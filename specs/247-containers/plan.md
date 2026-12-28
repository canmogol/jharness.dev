# Plan 247 — JHarness in containers and Kubernetes pods, with its full sandbox

Spec: `spec.md` · Status: Draft · Created: 2026-12-28

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I | No program is added to JHarness. The image has an init, `tini`, that starts it and isn't part of it | Yes |
| II | Unchanged. The host reads its cgroup's files | Yes |
| III | The lock is the same: bubblewrap, two filters, empty environment. Limits only get smaller. "Without the session JHarness says so" holds, with words that fit a container. A sentence about the container's limit is proposed (spec, Earlier decisions) | Yes |
| IV | Nothing new is started. Children stay in the OS sandbox; where a new `/proc` is refused they get the container's, covered. Never without a sandbox | Yes |
| V | Unchanged: a child's network namespace is its own, also in a pod. The image's build downloads packages; JHarness doesn't | Yes |
| VI | Unchanged | Yes |
| VII | No approval or trust changes. The key comes from the environment, as today | Yes |
| VIII | `sandbox.os` gets `proc` and `confined`; a new event `memory.limit` at the start and one, `memory.stopped`, when the watch ends something | Yes |
| IX | No package at run time. The seccomp file is generated and compared in CI. Grype, k3s and the base image are pinned by checksum or digest, for CI and the image only | Yes |
| X | The suites run in a container on each pull request; tests come first for the covers of `/proc` and the memory rule | Yes |
| XI | This spec | Yes |

## The profiles

### AppArmor: `containers/jharness.apparmor`

```
abi <abi/4.0>,
include <tunables/global>

profile jharness flags=(attach_disconnected,mediate_deleted) {
  include <abstractions/base>

  network,
  deny network alg,
  deny network vsock,
  capability,
  file,
  umount,

  signal (receive) peer=unconfined,
  signal (receive) peer=runc,
  signal (receive) peer=crun,
  signal (send,receive) peer=jharness,
  ptrace (trace,tracedby,read,readby) peer=jharness,

  # Ours: where the node has a profile for /usr/bin/bwrap, as Ubuntu does, it is stacked on this one in a pod too, and on the program that
  # bubblewrap starts yet another (bwrap//&jharness//&unpriv_bwrap). JHarness must be able to ask and to end what runs under them.
  signal (send,receive) peer=jharness//&*,
  signal (send,receive) peer=*//&jharness,
  signal (send,receive) peer=*//&jharness//&*,
  ptrace (trace,tracedby,read,readby) peer=jharness//&*,
  ptrace (trace,tracedby,read,readby) peer=*//&jharness,
  ptrace (trace,tracedby,read,readby) peer=*//&jharness//&*,

  # Ours: what bubblewrap does, and no more. Only in a user namespace of its own does a process without capabilities get to mount anything.
  # A new file system may be of these three kinds alone; the kernel lets such a namespace mount others too, which this keeps closed.
  # The "deny" rules below go by path, and a bind mount gives a file another path. Limiting the binds to bubblewrap's own places would stop nobody, as anybody may
  # have bubblewrap bind anything anywhere. So what keeps /proc/kcore and the like closed is the runtime's covers over them, which go along with a bind.
  userns,
  pivot_root,
  mount options=(rw,silent,rslave),
  mount options=(rw,silent,rprivate),
  mount options=(rw,silent,rbind),
  remount,
  mount fstype=(tmpfs,proc,devpts),

  deny @{PROC}/* w,
  deny @{PROC}/{[^1-9/],[^1-9/][^0-9/],[^1-9s/][^0-9y/][^0-9s/],[^1-9/][^0-9/][^0-9/][^0-9/]*}/** w,
  deny @{PROC}/sys/[^k]** w,
  deny @{PROC}/sys/kernel/{?,??,[^s][^h][^m]**} w,
  deny @{PROC}/sysrq-trigger rwklx,
  deny @{PROC}/kcore rwklx,
  deny /sys/[^f]*/** wklx,
  deny /sys/f[^s]*/** wklx,
  deny /sys/fs/[^c]*/** wklx,
  deny /sys/fs/c[^g]*/** wklx,
  deny /sys/fs/cg[^r]*/** wklx,
  deny /sys/firmware/** rwklx,
  deny /sys/devices/virtual/powercap/** rwklx,
  deny /sys/kernel/security/** rwklx,
}
```

- The rules from `network` to the last `deny` are containerd's default, but for: `deny mount` and the line for the daemon's own profile are gone, and the group from `userns` to `mount fstype` is new. So are the peers with `//&`: Ubuntu's own profiles for `/usr/bin/bwrap` attach in pods too. bubblewrap then has the label `bwrap//&jharness`, the program it starts `bwrap//&jharness//&unpriv_bwrap`, and JHarness must be able to ask and to end both. In Docker nothing is stacked, so the container job makes such labels itself (`scripts/container-check.py --machine`).
- For AppArmor 3 `install-node.sh` writes another form: `abi/3.0`, and no `userns` line, which that version doesn't know and doesn't need.
- T002 left out each addition in turn. Not needed, so not in it: `mqueue`, and binds that aren't recursive (`options=(rw,silent,bind)`), as bubblewrap makes only recursive ones. Each of the others stops the engine or a child when it is missing; `proc` only where a new `/proc` is allowed.
- The mount rules follow what bubblewrap 0.11 and 0.12 do. When a new bubblewrap needs more, the container job fails; the image has its version from Debian 13, and other images are at their owner's risk, which the guide says.

### Seccomp: `containers/jharness.seccomp.json`

1. Base: `seccomp/default.json` of `github.com/moby/profiles` at commit `9ee3204f0d0c` (SHA-256 `3320527d…5406`), kept in the repository beside the script with its license.
2. Kept are the rules that hold on amd64 or arm64 for a container without capabilities. Rules for a capability or another processor go. `minKernel` 4.8 counts as met.
3. One rule is added: `{"names": ["clone", "mount", "pivot_root", "umount2", "unshare"], "action": "SCMP_ACT_ALLOW"}`. `clone3` stays `ENOSYS`, so the C library uses `clone`.
4. `architectures`: x86-64 with x86 and x32, AArch64 with ARM. Names that a processor lacks are skipped by the runtime. A file with both was tried on x86-64 with Docker and containerd.

Written in the runtime's own format, without Docker's `archMap` and `includes`, so that the kubelet's runtime and Docker take the same file. The script gives the same names as the profile that the first trial had found by leaving out one at a time, and six for ARM. Docker's file is in `scripts/seccomp/` with its license.

## Design

| Piece | Where |
| --- | --- |
| The choice of `/proc` | `ChildSandbox.detect` tries the probe with `--proc`; when that fails and the same without `/proc` starts, with the bound one. The answer is a part of the sandbox, given to `bubblewrapArgs` |
| The covers | `src/process/sharedproc.ts`: `--ro-bind /proc /proc`, then an empty, read-only `tmpfs` on `/proc/N` for JHarness, each process above it, and process 1, which isn't above it after `kubectl exec`. For each thread of those above `--ro-bind-try /proc/T/map_files /proc/T`: a folder that nobody in another user namespace may look into, and whose absence makes bubblewrap skip the cover when the thread is gone. At 400 threads a second 2 of 60 starts fail that way, with a `tmpfs` 59. The list is made for each run |
| A start that never happened | `src/process/receipt.ts`: right after the covers comes `--file FD`, a step for which bubblewrap reads a descriptor and closes it. It is one end of a pair of sockets with a byte in it. JHarness's end then tells whether the byte was read, or its last holder went without reading it. `ProcessRunner` waits for that, only where `/proc` is shared, before anybody reads the output. A lost cover means a new start, six at most; any other end before that point an `OperationException`; for every way to start a program, and for the sandbox's detection. Tried with bubblewrap 0.9, 0.11 and 0.12. Rejected: `--json-status-fd`, which says only at the end that a program was started, so nothing for a server; looking for the program's process in `/proc`, which misses a quick one; bubblewrap's message alone, which a program can print too |
| The machine's own `/proc` | `inFirstNamespace` in `src/process/confined.ts`: `/proc/self/ns/pid` is `pid:[4026531836]`, `PROC_PID_INIT_INO` in the kernel. `procIsOurs` beside it: `/proc/self` leads to JHarness's own number, and `NSpid` has only that one |
| JHarness's own arguments | A cover isn't enough for them: a thread's number leads to the same arguments, also for a thread that starts later. So JHarness clears them in its memory, as it does on macOS (`hideArguments`): first thing in `main` in any process namespace but the first, and at the latest before the first child that shares `/proc`. If it can't, no such child runs |
| Which `/proc` was found | Only bubblewrap's own message on `/proc` counts as a refusal: a machine without room for another process doesn't lead to the shared one |
| Why it can't start | New `src/process/confined.ts`: reads `Seccomp:` of `/proc/self/status` and `/proc/self/attr/current` once, and turns bubblewrap's message into the text of section 6. Used by `noEngine` and `detect` in place of the fixed `NAMESPACES` |
| The memory limit | New `src/events/memorylimit.ts`: own cgroup from `/proc/self/cgroup`, the files under `/sys/fs/cgroup`, upwards; the folder's own file where the path isn't there, as with a hidden cgroup path |
| The heap limit | Where the profiles become `Limits` (`src/host/hostapi.ts`), for main, subagents and plugins |
| The watch | New `src/agent/memorywatch.ts`: `anon`, `shmem` and unreclaimable kernel memory of `memory.stat` (version 1: `total_rss`, `total_shmem`), every 50 ms while something runs; the memory of each run's tree from `/proc`. Off without a limit, and where systemd gives each engine a cgroup of its own |
| Ending a run | The engine's `halt` with a reason of its own; for processes what a stop does today (`askThenKill` would wait too long: killed at once) |
| `-p` | `src/cli/headless.ts`: a session that has opened and can run no agent code gives `startFailed`, with the session's id, before the prompt is sent |
| Notices | `NO_SCOPE` in `engine.ts` gets its other wording from the limit |
| The image | `containers/Dockerfile`, with the two programs from an archive; `scripts/image.sh` builds, `scripts/image-check.sh` tests |
| On the nodes | `containers/install-node.sh`; `containers/kubernetes/{job,workspace,node-profiles}.yaml`; `containers/check.yaml` |
| The tests' container | No image of our own, so no Dockerfile: `scripts/in-container.sh` starts a plain `ubuntu:24.04`, pinned by digest, with the runner's `/usr`, `/opt`, home and checkout mounted. It has the runner's own tools that way, so a test skipped for want of one would be skipped outside too. T011 tests the real image |
| CI | `ci.yml`: job `container` for each Linux target, after `build.yml`, whose test reports say what ran outside. `nightly.yml` and `release.yml`: job `pod`. `release.yml`: `image`, then `publish-image` for a tag only, with `packages: write` there and nowhere else. `dependabot.yml`: `docker` for the base |
| The Python suites | `escape.py` and `hostile.py` wrap themselves in `systemd-run`; in a container they go without, by an option |

### The image

```dockerfile
FROM debian:13-slim@sha256:…
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap ca-certificates git ripgrep tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 1000 jharness && useradd -u 1000 -g 1000 -m jharness && install -d -o 1000 -g 1000 /work
COPY jharness jharness-engine /usr/local/bin/
USER 1000:1000
ENV HOME=/home/jharness
WORKDIR /work
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/jharness"]
```

Not `tini -g`: a signal then goes to git and builds at the same moment, while JHarness ends them in an order that leaves no lock files.

### The pod's fields

```yaml
spec:
  automountServiceAccountToken: false
  hostUsers: false                        # recommended; leave out where nodes can't
  nodeSelector: {jharness.dev/profiles: "1"}
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile: {type: Localhost, localhostProfile: jharness.json}
    appArmorProfile: {type: Localhost, localhostProfile: jharness}   # not on nodes without AppArmor
  containers:
  - name: jharness
    image: ghcr.io/canmogol/jharness:X.Y.Z
    securityContext:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities: {drop: [ALL]}
    resources: {requests: {cpu: 500m, memory: 1Gi}, limits: {memory: 1Gi}}
    env:
    - name: ANTHROPIC_API_KEY
      valueFrom: {secretKeyRef: {name: jharness, key: anthropic}}
    volumeMounts:
    - {name: work, mountPath: /work}
    - {name: home, mountPath: /home/jharness}
    - {name: tmp, mountPath: /tmp}
```

The same with Docker:

```sh
docker run --rm -it --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=jharness.seccomp.json \
  --security-opt apparmor=jharness -m 1g -e ANTHROPIC_API_KEY -v "$PWD:/work" ghcr.io/canmogol/jharness:X.Y.Z
```

The folder must be writable for user 1000; the guide says what to do where the user has another number.

## What can go wrong

| Case | Answer |
| --- | --- |
| A bubblewrap message changes its words | The text falls back to bubblewrap's own words with the guide's address; the container job checks each case |
| A process above JHarness starts a thread after the build did | Its arguments show under that thread's number (spec, section 2). The guide says to start JHarness through an init or a shell |
| A desktop app or a systemd service holds JHarness, not a container | Then no pod is named: `Confined.container` is false in the first process namespace and in a Flatpak app, and the message names the filter or the profile, or gives the advice for a computer |
| A kernel refuses a mount on `/proc/N` | Then the child doesn't start and the sandbox counts as missing: closed, never open |
| JHarness is started by a process that ends before it | Its parent is then process 1, which is covered |
| A build grows faster than the watch looks | The pod is ended, as today. AC-12 measures it with a program that takes memory as fast as it can; if a tenth isn't enough, the margin grows |
| Another program in the pod holds the memory | The watch ends JHarness's largest run once; if that doesn't help it says so and stops ending runs until there is room again |
| A subagent, a language server or the local reviewer is the largest | It is ended like a run, with the same reason; each has its way to go on or to say so today |
| The limit of a pod is changed while it runs | It is read again at each start of a run |
| Machines without a container but with a limit on the user's session | The same rule holds; without a limit nothing changes |
| The k3s job is slow or its download fails | Not a check of pull requests; nightly and for releases, where it may be started again |
| Two versions of the profiles on the nodes and in the image | Each file names its version in a comment or field that `--check` compares. The names stay the same as long as an old image works with the new file |

## Order

1. Profiles, script, container job with today's program: engine only.
2. `/proc` for children, with the suites; messages; `-p`.
3. Memory.
4. Image, pods, nodes; then the release workflow.
5. The guide, the threat model, the independent review. The user's cluster comes before the first release that claims support.

Points 1 to 3 help everybody who makes an image of their own, so they may be merged before the rest.
