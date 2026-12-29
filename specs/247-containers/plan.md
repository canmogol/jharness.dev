# Plan 247 — JHarness in containers and Kubernetes pods, with its full sandbox

Spec: `spec.md` · Status: Done but for T018 · Created: 2026-12-28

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
  # A new file system may be of three kinds alone; the kernel lets such a namespace mount others too, which this keeps closed. The deny rule says it once
  # more, as "anything but tmpfs, proc and devpts": Debian 12's parser also reads "options=(silent,rslave)" as leave to mount any kind with the option silent, and
  # so with each rule that has options (CVE-2016-1585).
  # What changes a mount that is there has to be a remount of a bind: of a file system itself nothing changes, and "remount," alone doesn't match a bind on Debian 12.
  # The "deny" rules below go by path, and a bind mount gives a file another path. Limiting the binds to bubblewrap's own places would stop nobody, as anybody may
  # have bubblewrap bind anything anywhere. So what keeps /proc/kcore and the like closed is the runtime's covers over them, which go along with a bind.
  userns,
  pivot_root,
  mount options=(rw,silent,rslave),
  mount options=(rw,silent,rprivate),
  mount options=(rw,silent,rbind),
  mount options=(remount,bind) options in (rw,ro,nosuid,nodev,noexec,noatime,nodiratime,relatime,silent),
  mount fstype=(tmpfs,proc,devpts),
  deny mount fstype={[^tpd],t[^m],tm[^p],tmp[^f],tmpf[^s],tmpfs?,p[^r],pr[^o],pro[^c],proc?,d[^e],de[^v],dev[^p],devp[^t],devpt[^s],devpts?}**,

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
- **AppArmor 3** (Ubuntu 22.04, Debian 12): `install-node.sh` writes `abi/3.0` for `abi/4.0` and leaves out `userns`, which that version doesn't know and doesn't need. The other lines are the same. See [below](#apparmor-3).
- T002 left out each addition in turn. Not needed, so not in it: `mqueue`, and binds that aren't recursive (`options=(rw,silent,bind)`), as bubblewrap makes only recursive ones. Each of the others stops the engine or a child when it is missing; `proc` only where a new `/proc` is allowed.
- The mount rules follow what bubblewrap 0.11 and 0.12 do. When a new bubblewrap needs more, the container job fails; the image has its version from Debian 13, and other images are at their owner's risk, which the guide says.

#### AppArmor 3

Tried on 28 December 2026, in virtual machines with each system's own kernel and parser, with every mix of the flags that can make a new mount (65,536) or that bubblewrap can remount a bind with (256):

| Rule | Debian 12: parser 3.0.8, kernel 6.1 | Ubuntu 22.04: 3.0.4, 5.15 | AppArmor 5.0, kernel 7.0 |
| --- | --- | --- | --- |
| `remount,` (the first form) | **No remount of a bind matches, so bubblewrap doesn't start** | Works | Works, and allows remounts that bubblewrap never makes |
| `mount options=(silent,rslave)` and the like, by themselves | **They also allow a new mount of any kind with the one flag `silent`** | No more than they say | The same |
| `mount options in (remount,bind,…)` | New mounts of any kind, 256 mixes of flags | The same | The same |
| `mount options=(remount,bind) options in (ro,nosuid,…)` | Works, but again new mounts of any kind | **Works, and nothing else** | **Works, and nothing else** |
| The same with `deny mount fstype=` all but the three | **Works, and nothing else** | The same | The same |

- **The cause** is the parser, not the kernel: CVE-2016-1585, mount rules that become wider when they are compiled. Ubuntu mended it in its 3.0.4, Debian 12 has not. There a rule with options also gives a rule for a new mount with what is left of the options.
- **So the profile says it twice:** what may be mounted, and a `deny` for every other kind. A deny wins over any allow, whatever the parser made of that. AppArmor has no "all but these" for words; the pattern spells it out letter by letter. A remount has no kind, so the `deny` doesn't match it.
- It is one text for all versions, and narrower than before on each: only a bind can be remounted, not a file system itself.
- **What is left on Debian 12:** a bind that isn't recursive is allowed too, where the others allow only the recursive one. That gives nothing that the recursive one doesn't.
- `container-check.py` now tries each kind with 64 mixes of flags. With the old form it found `overlay`, `ramfs` and `cgroup2` mounted on Debian 12, where the check before saw nothing, as it tried without flags.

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
| The heap limit | In `src/engine/engine.ts`, at each start of a process, so for main, subagents, plugins and hooks, and with the limit as it is then |
| The watch | New `src/events/memorywatch.ts`, one for the whole program, since the engine and the process runner both start what it watches and neither may import the other (as `kin.ts`). `anon`, `shmem`, `sock` and unreclaimable kernel memory of `memory.stat` (version 1: `total_rss`, `total_shmem`), and swap where the container may use it. Off without a limit, and where systemd gives each engine a cgroup of its own |
| How often it looks | As soon as the room could be used up at 32 MB in a millisecond, or at 4 MB for each processor where that is more; at least every 250 ms, at most every millisecond. The figure has to be above what any machine does: the first one, 8 MB, was below, so that the next look came after the memory was gone (seen on ARM64 in CI, and on x86-64 with huge pages) |
| When it acts | At the margin, and earlier the faster the use grows: by what grows in 4 ms, at most a quarter of the limit |
| Its turn | What is watched gets the lowest priority right after its start, and so does all that it starts. Only where the watch is on |
| The limit | Read again about once a second, as a pod's can be changed while it runs |
| Several sessions | Each sees the sandboxes of the others under the same limit in `/proc`, by the mark in the arguments of their bubblewrap and by their control group, as the containers of a pod may see each other. It leaves the larger run to its session for 10 ms, and as long as memory comes back, then acts itself; the reason says which it was |
| Who holds the most | One pass over `/proc` at the moment of the choice, 15 µs for a process: the tree below each run's bubblewrap by parents, `RssAnon` and `VmSwap` of each, and the larger of the shared memory of one process and the files in the sandbox's `/tmp` and `/dev`, which lie in memory |
| Ending a run | The engine's `halt` with a reason of its own. For processes what a stop does today, which kills them at once. git alone is asked first, for 100 ms, as it leaves its lock files behind otherwise |
| Ended by the kernel after all | Where the kernel ends a single process (Docker), the count `oom_kill` of `memory.events` has grown when a run was killed by nobody we know: it gets the reason too |
| `-p` | `src/cli/headless.ts`: a session that has opened and can run no agent code gives `startFailed`, with the session's id, before the prompt is sent |
| Notices | `NO_SCOPE` in `engine.ts` gets its other wording from the limit |
| The image | `containers/Dockerfile`, with the two programs from an archive; `scripts/image.sh` builds, `scripts/image-check.sh` tests |
| On the nodes | `containers/install-node.sh`; `containers/kubernetes/{job,workspace,node-profiles}.yaml`; `containers/check.yaml` |
| The tests' container | No image of our own, so no Dockerfile: `scripts/in-container.sh` starts a plain `ubuntu:24.04`, pinned by digest, with the runner's `/usr`, `/opt`, home and checkout mounted. It has the runner's own tools that way, so a test skipped for want of one would be skipped outside too. T011 tests the real image |
| CI | `ci.yml`: job `container` for each Linux target, after `build.yml`, whose test reports say what ran outside. `nightly.yml` and `release.yml`: job `pod`. `release.yml`: `image`, then `publish-image` for a tag only, with `packages: write` there and nowhere else. `dependabot.yml`: `docker` for the base |
| The Python suites | `escape.py` and `hostile.py` wrap themselves in `systemd-run`; in a container they go without, by an option |

### The image

`containers/Dockerfile`; `scripts/image.sh ARCHIVE TAG` builds it, `scripts/image-check.sh IMAGE ARCHIVE` tests it.

- **Two pins decide Debian's part.** The base by its digest, moved by Dependabot; and `SNAPSHOT`, a moment of snapshot.debian.org, from which the packages come and to which the base's own are brought up. So both processors get the same versions, a build can be repeated, and a security fix doesn't wait for a new base. The archive's signatures are checked by apt. Their age is checked against `SNAPSHOT` by `containers/packages.sh`: no list may be newer than it, or have run out by then, and the main one, which has no end, may not be of an older Debian release than the base. So a server can give a list that is a few days older than the moment's. The main one may be older than that, as long as Debian's release in it isn't older than the base's: it changes only with a point release, which can be months apart. Security fixes come through the other list, which holds for a week.
- **Whoever builds on the image** gets Debian's usual, current package sources.
- **No program keeps its set-user-ID bit;** none would work without capabilities.
- **A download isn't a check.** Debian's part is a build of its own and an image of its own, `jharness-packages:KEY`. When it can't be fetched, three times over, the script ends with 75 and says that nothing was checked; what came and isn't right ends it with 1 at once. Both are red. CI keeps that image, and the one of `in-container.sh`, by their pins (`scripts/ci-images.sh`), so that an outage of snapshot.debian.org or Docker Hub holds up only a change of the pins, or a day on which the cache lost them. All checks run on a kept image as on a new one. The nightly and a release always make it anew. The nightly warns when `SNAPSHOT` is older than 30 days.
- **License texts:** the slim base keeps each package's copyright file, and base-files has the texts they refer to. The check looks at every package.
- The build context is the unpacked archive, and the two profiles with `install-node.sh`, which the image has in `/usr/local/share/jharness`: so a node gets them in the version of the image, and the DaemonSet needs no ConfigMap.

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

### In pods

`scripts/pod-check.py`, on k3s 1.37 with containerd 2.3, x86-64, kernel 7.0, 28 December 2026:

- **All three examples ran as they are,** but for the image, the project's address and the model's, in a namespace that enforces `restricted`. With `hostUsers: false` and without.
- **The DaemonSet needs less than the spec said:** not `privileged`, only `MAC_ADMIN` and `SYS_CHROOT`, AppArmor off for that one container, and the node's file system read-only but for the two folders. With `readOnly` alone that held for the root mount only, and `/run`, `/tmp` and `/dev/shm` could be written; `recursiveReadOnly: IfPossible` closes them (Kubernetes 1.31, containerd 2.0, runc 1.1, kernel 5.12; older ones run the pod without it). It is as strong as root on the node all the same.
- **`check.yaml`** ran too: all held, and without the AppArmor profile it says which is missing and fails.
- **With `hostUsers: false` on Ubuntu 26.04** (kernel 7.0), with its restriction on, the pod's label is `jharness//&unconfined`, and only bubblewrap gets rights in a user namespace: `unshare` can't even write its map. On 24.04's runners the label is `jharness`, and any program may.
- **AppArmor's profile is looked for first:** where both are missing, the pod names that one.
- **On GitHub's runners** (Ubuntu 24.04) all of it held on x86-64 and ARM64, started by hand on this branch. On Debian 12 (kernel 6.1, AppArmor 3.0, k3s by `scripts/k3s.sh`), without `hostUsers: false`, all but the part on memory was tried, and held, the DaemonSet too.
- **SIGTERM** ends a run with 143 after 0.8 s, and `--resume` goes on. A session started with `kubectl exec` gets no SIGTERM when the pod ends, so the workspace has a `preStop` that sends it; the pod was gone after 2 s, with the end of the turn in the log.
- **Git refuses a project right at the mount of a volume,** as that folder is root's. So the examples clone into a folder below.
- **The watch** in pods with `memory.oom.group=1`, at 512 MB and 1 GB, four rounds: every build that decides was ended by JHarness, at 430 to 445 and 905 to 918 MB in use, and the session went on. Four processes without a pace held too, 8 of 8. Four that ask the kernel for 16 MB in one call, which no build does, held at 512 MB (4 of 4); **at 1 GB the kernel ended the container in 3 of 4**.

## What can go wrong

| Case | Answer |
| --- | --- |
| A bubblewrap message changes its words | The text falls back to bubblewrap's own words with the guide's address; the container job checks each case |
| A process above JHarness starts a thread after the build did | Its arguments show under that thread's number (spec, section 2). The guide says to start JHarness through an init or a shell |
| A desktop app or a systemd service holds JHarness, not a container | Then no pod is named: `Confined.container` is false in the first process namespace and in a Flatpak app, and the message names the filter or the profile, or gives the advice for a computer |
| A kernel refuses a mount on `/proc/N` | Then the child doesn't start and the sandbox counts as missing: closed, never open |
| JHarness is started by a process that ends before it | Its parent is then process 1, which is covered |
| A build grows faster than the watch looks | The pod is ended, as today. AC-12 measures it with a program that takes memory as fast as it can; if a tenth isn't enough, the margin grows |
| Another program in the pod holds the memory | See [the watch](#the-watch-how-it-could-do-harm) |
| A subagent, a language server or the local reviewer is the largest | It is ended like a run, with the same reason; each has its way to go on or to say so today |
| The limit of a pod is changed while it runs | It is read again at each start of a run |
| Machines without a container but with a limit on the user's session | The same rule holds; without a limit nothing changes |
| The k3s job is slow or its download fails | Not a check of pull requests; nightly and for releases, where it may be started again |
| Two versions of the profiles on the nodes and in the image | Each file names its version in a comment or field that `--check` compares. The names stay the same as long as an old image works with the new file |

### The watch: how it could do harm

Written before it was built; each row has a test or a measurement in `test/events/memorywatch.test.ts`, `test/process/memoryend.test.ts` or `scripts/memory-check.py`, or says what stays open.

| It could | How | Answer |
| --- | --- | --- |
| **End the wrong thing** | Two sessions in one container each end one of their own, though one was enough | Only the one with the largest run acts; the other waits a moment, and as long as memory comes back |
| | The memory is held by another program in the container, and ours is only the largest of ours | A run is ended only where that brings the use below a mark: the margin from the limit, or half of it. Else it is left alone, and the user is told once that others hold the memory |
| | Files in the sandbox's `/tmp` or `/dev/shm` lie in memory and belong to no process | Counted for the run whose sandbox they are in; they go with it |
| | Processes that share memory count it several times | Shared memory counts once for a run. What forked processes still share of their parent's own memory counts for each: such a run may seem to be the largest when it isn't. Open: only `smaps_rollup` could tell, at 5 to 10 ms for a gigabyte |
| | The largest is an idle server, and a build that grows is smaller | The largest it is (spec): it frees the most. A language server starts again once, an MCP server says why it is gone |
| | A number of `/proc` is another process's by then | Only processes below a bubblewrap that is still ours, in the pass right before; the kill goes through the runner, as each stop does |
| | JHarness itself is what grows | It is never ended. It counts as "others" |
| **End too much** | An ended run needs time to give its memory back, 100 ms and more for a gigabyte, and the next look ends another | Nothing else is ended for that time, unless the use grows on meanwhile |
| | Another program keeps the use just below the limit for good, so that each run would be ended as it starts | The rule of the first row: with the others alone above both marks nothing is ended |
| | Files read from the disk fill the container's memory | They don't count: the kernel gives them up first. In version 1 the kernel's own part isn't counted, as it can't be told what of it could be given back |
| | The container may use swap, so there is room | Swap that it may use and the machine has free counts as room |
| | An engine that waits for a build is ended and takes the build along | Only when the engine holds the most, which its heap limit keeps below 256 MB |
| | A limit on a computer: a terminal in a scope with `MemoryMax`, a systemd service | Off where systemd gives each engine a cgroup of its own. The heap rule holds there too |
| **End too late** | A program takes memory faster than JHarness looks | The look comes earlier the less room there is; the margin has to last for the look, the choice and the kill. Measured, see below |
| | The container may use only a part of a processor, or a build has more processes than there are | What is watched has the lowest priority |
| | JHarness's thread is busy: 20 ms are allowed, the collector may take more | Not covered but by the margin |
| | JHarness was stopped with Ctrl-Z while a build goes on | Only where a shell can go on with it (`src/events/jobcontrol.ts`): under an init such as tini Ctrl-Z does nothing. In a shell it isn't covered: nobody looks |
| | Several runs grow at once | The largest first, then the next as soon as the use grows on |
| **Cost time** | Looks while nothing much happens, such as with a language server that runs all day | 30 looks a second with a gigabyte of room, none when nothing runs. See the figures below |
| | Hundreds of processes in a build | Read only when something is to be ended |
| **Lose something** | git is killed while it writes | It is asked first, and what it leaves is told as for any stopped git |
| | A run that was killed looks like an answer: `rg` that found less, a check that passed | Exit code 137, and the reason as the last line of the output; a search fails with the reason |
| | The reason is lost when the run is stopped by the user or its time at the same moment | The first end counts |
| **Be turned off or misled** | A build can't write the cgroup's files: they are read-only in a container, and none are in its sandbox | — |
| | A build hides what it holds: another name, a process group of its own, a parent that ended | The tree goes by the sandbox's first process, which gets every orphan in it |
| | A build ends its main thread while other threads go on: `/proc/PID/status` then shows no memory for it | Accepted. It counts as others' memory, and past the second mark the largest run that is known goes, or the user is told |
| | The files can't be read, or say something odd | No limit is found, as today |

### Measured

Real program, Docker with `memory.oom.group=1`, x86-64, kernel 7.0, 28 December 2026. In each cell how many of the runs held, and the most that was in use in MB: "held" means that JHarness ended the build, the kernel nothing, and the next step worked.

| Build | Processors | Huge pages `always`: 512 MB | 1 GB | 2 GB | `madvise`, the default: 512 MB | 1 GB | 2 GB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| One process, Node.js, files in `/tmp`, beside a larger idle one, one after another | 4, 1, ½ | all 15 (512) | all 15 (954) | all 15 (1,855) | all 15 (453) | all 15 (926) | all 15 (1,854) |
| Four, 5 MB/ms together | 4 | 6/6 (449) | 6/6 (922) | 6/6 (1,844) | 6/6 (448) | 6/6 (921) | 6/6 (1,844) |
| | 1 | 6/6 (452) | 6/6 (924) | 6/6 (1,854) | 6/6 (462) | 6/6 (924) | 6/6 (1,852) |
| | ½ | 6/6 (462) | 6/6 (927) | 6/6 (1,864) | 6/6 (456) | 6/6 (924) | 6/6 (1,853) |
| Four without a pace | 4 | 6/6 (451) | 6/6 (921) | 6/6 (1,846) | 6/6 (447) | 6/6 (928) | 6/6 (1,841) |
| | 1 | 6/6 (480) | 6/6 (936) | 6/6 (1,846) | 6/6 (452) | 6/6 (934) | 6/6 (1,849) |
| | ½ | 6/6 (451) | 6/6 (929) | 6/6 (1,868) | 6/6 (445) | 6/6 (928) | 6/6 (1,859) |
| Four that ask the kernel for 16 MB in one call, which no build does | 4 | 6/6 (494) | 6/6 (980) | 6/6 (1,855) | 6/6 (461) | 6/6 (927) | 6/6 (1,845) |
| | 1 | **5/6** (488) | 6/6 (994) | 6/6 (1,886) | 6/6 (485) | 6/6 (941) | 6/6 (1,870) |
| | ½ | **4/6** (512) | 6/6 (961) | **5/6** (1,960) | **5/6** (477) | 6/6 (952) | 6/6 (1,869) |

- **What they take,** by themselves with four processors: one process 1.5 MB in a millisecond, four without a pace 5 to 6, four in large pieces 9 to 10, and up to 17 over 5 ms with huge pages `always`. The reviewer measured 11 to 16.
- **ARM64** (GitHub's runner, four processors, `madvise`, one round each): one process takes 3.6 MB in a millisecond, four without a pace 13.5, four in large pieces 17.7. All builds that decide held at 512 MB, 1 and 2 GB, at most 446, 924 and 1,847 MB in use, and so did four without a pace (446, 903, 1,819). Four in large pieces held at 512 MB and 2 GB; **at 1 GB the kernel ended the container**.
- **Agent code in small containers on a fast machine** ends by the container's limit instead of its heap limit at times (ARM64: 3 of 5 at 200 MB, 5 of 5 at 260 MB, 3 of 5 at 384 MB), as the mark comes earlier the faster the use grows. Both name a limit, and the next step works.
- **The first version lost** four processes at 1 and 2 GB on ARM64 in CI and here with huge pages: it planned the next look for 8 MB in a millisecond. A table made before that said that it held, by luck: huge pages were off, and the moment of the start fitted.
- **What the watch costs:** 25 µs for a look on an idle machine, 0.1 to 0.4 ms when all processors are busy. In all, 0.2 to 0.6 % of a processor with 750 MB of room or more, 2.5 % with 160 MB, 8 % in the last 30 MB before the mark, on top of the 2.5 % that a waiting session takes anyway. Nothing when nothing runs, and without a limit.
- **Two sessions** in one container of 512 MB, 1 and 2 GB, one with a build that grows and one with a steady 200 to 400 MB: the first ended its build, the other lost nothing, 6 of 6. With two that grow, each ended its own, the larger first.
- **A limit that changes** under a running build: raised from 512 to 1,500 MB, a build of 700 MB went through; lowered from 1,500 to 800 MB, it was ended at 717 MB.
- **Agent code:** five bombs each at 200, 260, 300, 384 and 512 MB: all ended by the heap limit, at most 124, 183, 224, 306 and 306 MB in use, no kill by the kernel.
- **Version 1** (Debian 12, kernel 6.1) held with the first version, at 512 MB and 1 GB; not tried again.
- **128 MB for JHarness itself are too few for a long session.** Its own memory, without files: 104 to 127 MB with 100 steps, 146 MB after 450 steps with a window of 200,000 tokens, 172 MB with 1.2 MB of conversation, 224 to 393 MB with 9 to 13 MB, which is more than a million tokens. The rule still holds, as the watch then ends agent code before the heap limit does: after 100 steps, three bombs at 300 and 384 MB ended with the container's limit, and the kernel killed nothing.

## Design attack list, for the review (T017)

What somebody could try against the image, the profiles, the script, the DaemonSet and the workflow. The third column says what is meant to stop it and what was tried; **Open** marks what nobody has tried or what isn't stopped. The covers of `/proc` and the watch have their own lists above and in `docs/testing/threat-model.md` (T-72, T-77).

### Agent code

| # | Attack | Meant to stop it |
| --- | --- | --- |
| A1 | Makes a user namespace and mounts, now that the container's filter allows both | JHarness's own two filters, set before the code arrives. `escape.py` runs in the container on every pull request |
| A2 | Uses a kernel fault that only a namespace reaches | The same. If one filter has a hole, less stands behind it than on a computer with Ubuntu's restriction: the pod's profiles allow what bubblewrap needs |
| A3 | Writes `/work/.jharness`, the settings or `trusted.json` of the next run, through `api` | The file policy, as elsewhere. In a workspace pod the home is a claim that lasts, so what gets into it lasts too |
| A4 | Has the model key in the reply, so that `kubectl logs` and whatever collects logs have it | Agent code never gets it (AC-08). **Open:** whatever else the reply holds is in the cluster's logs; the guide says so |
| A5 | Fills the claim or the node's disk | **Open:** no quota of ours. An `emptyDir` counts against the pod's ephemeral storage, which the examples don't limit; the guide says how |

### A build, or anything else in the container

| # | Attack | Meant to stop it |
| --- | --- | --- |
| B1 | Mounts a kind of file system that the profile doesn't name, with any mix of flags, or a type such as `fuse./x` | AppArmor's allow list and the `deny` rule. All 65,536 mixes for `overlay`, 32 to 64 for others, on five systems. **Without AppArmor on the node nothing of ours stops it** |
| B2 | Gets the new mount API past AppArmor: `fsopen`, `open_tree`, `move_mount`, `mount_setattr` | The seccomp file doesn't allow them; `container-check.py` tries each |
| B3 | Uses the words of the profile for more than they say: a remount with `shared`, `move` or `strictatime`, a bind that isn't recursive | Only binds can be remounted, with eight named flags. On Debian 12 a plain bind is allowed too |
| B4 | Binds `/proc/sys`, `/sys` or `/proc/kcore` elsewhere to get round AppArmor's path rules | The runtime's covers go along with a recursive bind, and the kernel lets nobody take them off or make a read-only one writable. **To look at:** `hostUsers: false`, and a runtime with covers other than containerd's and Docker's |
| B5 | Signals or traces another container of the pod, or a process on the node, under the same label `jharness` | Labels are the same for all pods that use the profile, so AppArmor doesn't part them. The process namespaces do. **With `shareProcessNamespace: true` or `hostPID: true` it could signal another JHarness pod's processes of the same user** |
| B6 | Changes to another profile, or loads one | No `change_profile` rule; loading needs `MAC_ADMIN` in the first user namespace, and `/sys/kernel/security` is denied |
| B7 | Leaves something in the image's folders for the next session: `/usr/local/bin/jharness`, git's settings | Root file system read-only, files owned by root. `/tmp`, `/work` and the home last as long as their volumes |
| B8 | Gets more rights by a set-user-ID program | None is left in the image, `no_new_privs` is on. Whoever adds packages with `apt-get` brings new ones |
| B9 | Plays the init: `tini` is process 1 of the same user, so it can be signalled and stopped from outside the sandbox | Builds are in a process namespace of their own. **An MCP server isn't different**; `kubectl exec` is |
| B10 | Reads `/usr/local/share/jharness` and finds the profile's text | Public anyway |
| B11 | Reaches the browser view or another session's proxy over the pod's loopback | Builds have a network namespace of their own. Whoever may `port-forward` still needs the link's token |
| B12 | Reads the cloud's metadata address or the cluster's API from the pod | Through JHarness's proxy and its rules only. The pod itself may reach both: a network policy is the administrator's, and the guide says so |

### On the node: the script and the DaemonSet

| # | Attack | Meant to stop it |
| --- | --- | --- |
| N1 | Swaps the two files beside the script before root runs it | Whoever can write there is the script's owner. Fetching them over the network without a checksum would be the hole; the guide takes them from the image or a tag |
| N2 | A link at `/var/lib/kubelet/seccomp/jharness.json` or `/etc/apparmor.d/jharness` that leads elsewhere | The folders are root's; the script renames a new file over the name and follows no link there |
| N3 | A half-written file after a crash, loaded at the next start | Written beside it under a name with a dot, which neither the kubelet nor AppArmor's service reads, then renamed |
| N4 | The profile is taken from under running containers, which go on unconfined | `--remove` looks at every process's label and refuses. **Open:** a container that starts between the look and the removal |
| N5 | The file is right, but an older text is loaded | An install loads first and writes after; `--check` compares the files, and only the name of what is loaded. **Open:** somebody who loads another text under the same name |
| N6 | The node's parser reads more into a rule than it says, as Debian 12's does | The `deny` rule; `node-vm.sh` on Debian 12, 13 and Ubuntu 22.04 each night. **A parser of another system, or an update, is found only there** |
| N7 | Somebody who may make pods in `jharness-nodes`, or change the DaemonSet, owns every node | True, and said in the file: it reads the node's whole file system and may load profiles. A namespace of its own, no service account token |
| N8 | The image that the DaemonSet runs is replaced under its tag | Tags `X.Y.Z` aren't moved by our workflow; a digest is stronger, and the guide shows how to name it |
| N9 | A pod names the label `jharness.dev/profiles` on a node that has none of it | It doesn't start: `CreateContainerError`. Labels are the administrator's |
| N10 | Another container on the node uses the profile name `jharness` to get mounts and namespaces that its own default refuses | **Not stopped:** whoever may make pods may name any `Localhost` profile on the node, under `restricted` too. The guide says it, with an admission policy as the remedy |

### The workflow and the image's supply

| # | Attack | Meant to stop it |
| --- | --- | --- |
| W1 | A pull request pushes an image or gets the right to | `packages: write` is in one job of `release.yml`, which runs for a pushed tag only; a test holds the list of jobs that may write |
| W2 | What is pushed isn't what was tested | The tested image is saved, handed on as an artifact of the same run and pushed; its architecture, version and commit are compared. **To look at:** an artifact of the same name from a job that ran again |
| W3 | A tag is moved to another commit and the image replaced | `image-push.sh` refuses a version that is there from another commit. The label it compares was written by the same workflow |
| W4 | `latest` goes back to an older version when an old line gets a patch | `scripts/image-names.sh` moves it only for the highest tag, as the last step, after the attestation was checked. It fails when the tags can't be read or lack the version's own |
| W5 | Debian's mirror or snapshot gives other packages | Signatures are checked against the base's own keys, and their dates against `SNAPSHOT` (`containers/packages.sh`): what had run out by then is refused. **A list a few days older than the moment's passes,** as Debian's hold for a week |
| W6 | The base image is replaced | By its digest |
| W7 | Grype, k3s, QEMU's cloud images: a download runs on the runner | By checksum. Grype's database isn't, and decides whether a release goes on: a false one could hide a hole or hold a release up. Those jobs have no right to write anything |
| W8 | A hole is known, but Debian has no fix, so the release goes out with it | Meant so; the run's summary lists it |
| W9 | The first push makes a private package, and a user can't check what the release notes name | A step by hand, in `docs/releasing.md` |
| W10 | The attestation vouches for the name for both processors, and a user pulls one by its own digest | Each has its bill of materials attested; the provenance is that of the name for both. **To look at:** whether that should be three |

## Order

1. Profiles, script, container job with today's program: engine only.
2. `/proc` for children, with the suites; messages; `-p`.
3. Memory.
4. Image, pods, nodes; then the release workflow.
5. The guide, the threat model, the independent review. The user's cluster comes before the first release that claims support.

Points 1 to 3 help everybody who makes an image of their own, so they may be merged before the rest.
