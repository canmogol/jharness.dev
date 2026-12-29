# Spec 247 — JHarness in containers and Kubernetes pods, with its full sandbox

Status: Done but for the check on the user's own cluster (T018), after the first release with an image; the user accepted Q-1 to Q-4 on 2026-12-28 · Phase: Bun · Created: 2026-12-28

## Summary

In a container JHarness can run no agent code today: the container's own rules refuse the namespaces that bubblewrap needs. This spec makes it work in a pod under Kubernetes' `restricted` standard, with no privilege and no added capability. An administrator puts two profiles on each node, as a documented requirement. Beside that come an image, limits that respect the pod's memory, a guide, and plain words where a profile is missing.

It is step 1 of three. Steps 2 and 3, a sandbox that needs no profiles, wait until there is a cluster whose nodes we don't control.

| | Now | After |
| --- | --- | --- |
| Pod or container with the default profiles | No agent code. The advice is for a laptop: a `sysctl`, a profile for Ubuntu 24.04 | No agent code. The message names the missing profile and the guide; `-p` ends before it asks a model |
| Pod with both profiles | Agent code runs. git, `rg` and builds don't, as the pod allows no new `/proc`, and the reason given is wrong | Everything runs |
| Pod with less memory than JHarness's limits | The kernel ends the pod, session included | The limits fit the pod, and JHarness says so |
| A build that eats the pod's memory | The kernel ends the pod | JHarness ends the build and says so |
| How to get it there | Make an image oneself | An image and a guide |

## Roadmap items

- JHarness works in containers and Kubernetes pods with its full sandbox

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I run JHarness in a pod of my cluster, by hand or as a Job, and it can do what it does on my computer | User, 2026-12-27 |
| — | As the administrator I know what to install on each node, why, what it opens, and how to check it | User, 2026-12-27: "If that needs to be a rule, we need to document it" |
| — | When something is missing I read which thing it is, not a riddle | User, 2026-12-27 |

## Decisions

### 1. The two profiles

Both start from the default profile that the container would have anyway, and add only what bubblewrap needs. Their text is in [plan.md](plan.md#the-profiles).

| | Seccomp | AppArmor |
| --- | --- | --- |
| File | `containers/jharness.seccomp.json`, one for x86-64 and ARM64, 378 allowed names, 13 KB | `containers/jharness.apparmor`, about 45 lines, profile name `jharness` |
| Base | Docker's default at a pinned commit, as it applies without capabilities | containerd's default |
| Added | `clone` with namespace flags, `unshare`, `mount`, `umount2`, `pivot_root` | User namespaces; `pivot_root`; bind mounts, remounts of binds and changes of propagation; new mounts of `tmpfs`, `proc` and `devpts` only; signals and tracing between the profile and what is stacked on it |
| Needed on | Every node | Nodes with AppArmor (Ubuntu, Debian, most images based on them) |

- **Without AppArmor on the node** the field must be left out of the pod: Kubernetes refuses a pod that names a profile there.
- **AppArmor 3** (Ubuntu 22.04, Debian 12) knows neither `abi/4.0` nor `userns`. The install script changes those two lines there, and nothing else. Debian 12's parser also makes mount rules wider than they are written (CVE-2016-1585), so the profile denies every kind of file system but the three once more ([plan](plan.md#apparmor-3)).
- **No drift.** `scripts/seccomp-profile.py` makes the seccomp file from the pinned base and the five names; `lint` makes it again and compares the bytes. A test starts the engine and a child with each of the five left out, so that a name nobody needs any more is found. Another tries what must stay refused. The nightly run says when Docker's default has changed.
- **On the nodes:** `containers/install-node.sh`, run by whatever sets the nodes up (cloud-init, Ansible, a node image). `--check` says what is missing, `--remove` takes both away. `containers/kubernetes/node-profiles.yaml` is an example of a DaemonSet that runs the same script, for clusters whose nodes nobody logs in to; that pod is as strong as root on the node, though not `privileged`, and has a namespace of its own.
- **Nodes without the profiles.** The script prints the command that labels a node, and the examples select that label. A pod on another node doesn't start (section 5).

| Rejected | Why |
| --- | --- |
| `Unconfined` for either | Neither `baseline` nor `restricted` accepts it, and it opens all |
| `privileged`, or `CAP_SYS_ADMIN` | Refused by both standards; the capability alone doesn't even make bubblewrap work |
| All mounts allowed in AppArmor, as in our first trial | The kernel's `overlay`, `ramfs` and `binfmt_misc` could then be mounted in a user namespace. The narrower rules passed the same suites |
| Two seccomp files, one for each processor | A pod names one file, and a cluster may have nodes of both kinds |
| Only the names that JHarness uses | A user's compilers and tests use others; a list of our own would break builds in ways nobody understands |
| The Security Profiles Operator as the way | It can install the seccomp file. Its AppArmor kind only knows "all mounts or none", so its profile is wider than ours. The guide names it for clusters that have it; we don't test it |
| `procMount: Unmasked` | `restricted` refuses it |

**Versions.** Claimed is what the tests run on; the rest is named as untested.

| | Needed | Tried so far |
| --- | --- | --- |
| Kubernetes | 1.31, for `appArmorProfile` | 1.37 (k3s) |
| Nodes | Ubuntu or Debian | Ubuntu 22.04, 24.04 and 26.04, Debian 12 and 13, with Docker; Kubernetes on Ubuntu 24.04 and 26.04 and Debian 12 |
| Runtime | One with `Localhost` profiles | containerd 2.3, runc 1.6; Docker 29.1 |
| Kernel | Unprivileged user namespaces not turned off (`user.max_user_namespaces` above 0) | 7.0, with Ubuntu's restriction on and off |
| `hostUsers: false` (recommended, not needed) | Kubernetes with user namespaces (stable since 1.36), kernel 6.3, containerd 2.0 and runc 1.2; no NFS volumes | The same |
| Not tried | CRI-O, SELinux nodes, gVisor, Kata, managed clusters, rootless Docker and Podman, nodes without AppArmor | |

**Docker and Podman.** The same two files, named with `--security-opt`, with `--cap-drop ALL` and `no-new-privileges`. AppArmor's is loaded on the machine once; no setting of the Docker daemon changes. Podman as root takes the same options; it goes into the guide as untested. A container that runs as root can't start bubblewrap once its capabilities are dropped, so the image has a user of its own.

### What the profiles open

For whoever has to approve them:

| What the default keeps closed | With the profiles | What stands against it |
| --- | --- | --- |
| Making user namespaces | **Every process in the container may.** In its own namespace it has all capabilities, which reaches kernel code that is closed otherwise: mounts, network setup, packet filters. Faults in that code have led out of containers before | This is the real price. Only pods that name the profiles pay it. Keep the kernel updated, use `hostUsers: false`, and give JHarness nodes of its own where other tenants matter |
| `mount`, `pivot_root` | Inside such a namespace only; the pod itself has no capability | AppArmor allows three kinds of file system. **On a node without AppArmor all kinds** that the kernel allows there |
| Binding a file or folder to another place | Inside such a namespace, any to any: that is what bubblewrap does, for whoever starts it | AppArmor's `deny` rules, the default's too, go by path, so a bind gets round them. What keeps `/proc/kcore` and the like closed is the runtime's own covers over them, which go along with a bind; the kernel lets nobody take them off. Narrower rules for binds were tried and stop nobody, as bubblewrap itself makes the bind |
| Signals and tracing between profiles | Between `jharness` and what is stacked on it | As in the default otherwise |
| Everything else | As the default: no kernel keyring, no `bpf`, no `io_uring`, no modules | The base is the default itself |

- **Agent code can't use it.** It runs behind two filters of JHarness's own, which refuse namespaces and mounts. Builds and their tools can, as on any Linux desktop.
- **What is gained.** Agent code and builds are kept from the pod's key, home and network. Without the profiles the pod would be the only wall.
- **Less than on a computer:** the pod's process list (section 2 below).

### 2. `/proc` in a child

A pod refuses a new `/proc`, so git and builds can't start as they do elsewhere. JHarness asks for a new one first. Where that alone is refused, a child gets the container's own, read-only, with the folders of JHarness and of all processes above it covered.

**Only a container's.** A systemd service with `ProtectKernelTunables=yes`, or a container with the machine's processes (`--pid=host`), refuses a new `/proc` too, and there the shared one would hold every user's command lines. So nothing is shared where JHarness is in the machine's first process namespace, which has a fixed number in the kernel. Agent code runs there, builds don't, and the message names the cause. Nor is a `/proc` of another process namespace shared (`docker run -v /proc:/proc`): its numbers are others, so the covers would lie on the wrong entries. The right one has a single number for JHarness (`NSpid` in `/proc/self/status`).

Covers alone aren't enough: `/proc/NUMBER` answers for threads too, also for one that starts later, though no listing names it. So JHarness empties its own arguments in memory before the first such child, as it does on macOS; if that fails, no process runs. It does so first thing at its start in any process namespace but the first, as another JHarness in the container may be running a build already. For the processes above it the threads they have at that moment are covered as well (found while building).

**What the covers don't reach:** a process above JHarness that starts a thread *after* a build has started shows its arguments to that build under the new thread's number. Nothing can prevent it: a mount needs an entry to go on, and there is none yet. `tini`, `docker-init` and a shell have one thread, so with them it can't happen. A launcher written in Go, Java or Node.js has several; one that gets the prompt in its own arguments must not start JHarness directly.

A thread that ends before its cover is mounted is skipped, as nothing is left to cover. A process that ends just then stops the start, which is made again with a new list, six times at most. Then the run fails with a message of its own. A start that never happened is never taken for the program's answer: bubblewrap ends with 1 then, which `rg` and git use for "nothing found". And a program that ran is never run again, whatever it says and however it ends: that the covers are on JHarness learns from bubblewrap, over a descriptor that the program never has.

- The covers can't be taken off from inside, and Java, Node.js and git ran with them.
- **What is weaker:** a build sees which other processes run in the pod, and their command lines, so also a token in the arguments of an MCP server; the pod's network tables and lists of mounts; and, by thread numbers, JHarness's own status and limits. The environment, memory and files of others stay closed, as they belong to another user namespace. This changes row T-72 of the threat model. The prompt of `jharness -p "…"` stays hidden, also in the arguments of the init process.
- `sandbox.os` tells it as `"proc": "shared"`. The guide says it; there is no notice at each start, as nobody can do anything about it under `restricted`.
- Rejected: an empty `/proc` (Java doesn't start); refusing builds in pods; covering all other processes (one that ends between the look and the mount would stop the build).

### 3. The image

| | Choice | Why |
| --- | --- | --- |
| Base | `debian:13-slim`, by digest, moved by Dependabot | glibc, which our programs need; bubblewrap 0.12 with all we use; long support |
| In it | `jharness`, `jharness-engine`, bubblewrap, git, ripgrep, CA certificates, `tini` | What JHarness itself uses |
| Not in it | Compilers, Node.js, Java, Python | Everybody needs others. The guide shows `FROM …` with `apt-get install`, and copying a toolchain from its own image |
| Size | 776 MB on disk, 237 MB to download (measured on a trial build); our two programs are 334 MB of it | Both hold Bun; nothing to gain in the base |
| User | 1000:1000, home `/home/jharness`, folder `/work` | `runAsNonRoot` wants a number; root doesn't work |
| First process | `tini` | JHarness as process 1 would leave ended processes behind that nobody collects |
| Processors | x86-64 and ARM64, each built and tested on its own runner | No emulation |
| Where | `ghcr.io/canmogol/jharness` (Q-1) | The same account, no new secret: the workflow's own token |
| Tags | `X.Y.Z`, never moved; `X.Y` and `latest`, which move to the highest version only; `X.Y.Z-amd64` and `X.Y.Z-arm64` for one processor | The guide's examples name `X.Y.Z` |

- **Built** by the release workflow from the very archives it has tested. A trial makes and tests the image, and pushes nothing.
- **Attested** as the archives are, and the attestation is kept with the image. Its bill of materials lists the Debian packages too.
- **Scanned** by Grype, pinned by checksum. A release fails on a vulnerability rated high or critical that has a fix. The nightly run scans the newest published image and reports; the answer is a new patch release.
- Rejected: Alpine (no glibc); distroless (no git, no bubblewrap); one image with all build tools (gigabytes, and always out of date); Docker Hub (another account and secret, limits on downloads); a Helm chart (one pod needs none).

### 4. The pod

Three examples in `containers/kubernetes/`, all accepted by `restricted`, all run by the tests:

| File | What |
| --- | --- |
| `job.yaml` | One headless run: an init container clones or copies the project, then `jharness -p … --output json --max-cost …` |
| `workspace.yaml` | A pod that stays, for `kubectl exec -it … -- jharness` |
| `node-profiles.yaml` | The profiles by DaemonSet (needs a namespace that allows privileged pods) |

| Question | Answer | Why |
| --- | --- | --- |
| Writable folders | The root is read-only. `/work`, `/home/jharness` and `/tmp` are volumes | JHarness writes nowhere else; tried |
| `/work` | An `emptyDir` for a Job, a claim for a workspace. It must be writable | JHarness makes `.jharness` in it at the start, to keep builds out of it |
| Home | An `emptyDir`, or a claim when sessions should last | Trust answers and logs are there |
| `/tmp` | An `emptyDir` on disk, never `medium: Memory` | That would count as the pod's memory |
| The key | A Secret as an environment variable | Children can't read it. As a file it doesn't work: a pod's `fsGroup` makes it readable for the group, and JHarness refuses such a `secrets` file, rightly |
| Settings | A ConfigMap that an init container copies to `~/.jharness` | Mounted straight there, the folder belongs to root and JHarness can't start (tried) |
| Trust | `trusted.json` in the same ConfigMap, when a Job should build | `-p` never asks, and an untrusted project builds nothing |
| Service account | `automountServiceAccountToken: false` | JHarness never speaks to the cluster |
| Ending | SIGTERM stops the turn, the builds and the session: exit code 143, after about a second in a trial; JHarness needs at most 12 s of Kubernetes' 30 | As with a closed terminal |
| Job retries | `backoffLimit: 0` | A retry costs the model's price again |
| Terminal | `kubectl exec -it`, with `TERM` given as `env TERM=…`, as kubectl passes none on | When the connection breaks, the session **goes on** in the pod (tried); the guide says how to end it and to resume |
| Browser view | `web.port` in the settings and `kubectl port-forward` **with the same port number** | It listens on 127.0.0.1 only, and stays so; tried |

Rejected: letting the browser view listen on all addresses, and an Ingress for it: whoever has the control link approves what the agent does.

### 5. Memory

JHarness reads what the pod may use: the smallest limit from its own cgroup upwards, version 2 (`memory.max`) or 1 (`memory.limit_in_bytes`). `max`, version 1's huge number and more than the machine has mean "no limit", and all stays as it is.

With a limit L:

1. **128 MB are JHarness's own.** It held 33 to 61 MB in small sessions, 104 to 127 MB after about 100 steps, 146 MB after 450 steps with a window of 200,000 tokens, and 224 to 393 MB with a conversation of 9 to 13 MB. The figure stays all the same: a larger one would take memory from agent code in every small pod, and the watch of point 3 covers a long session.
2. **One run of agent code** gets at most L − 128 MB, but not under 64 MB, and never more than the settings say. From 384 MB on that is the usual 256 MB.
3. **The whole pod is watched** while runs or processes of JHarness are under way. When what can't be given back comes near L (a tenth is left, at least 64 MB), the run or build that holds the most is ended, with the reason. The kernel would end the whole container instead: Kubernetes sets `memory.oom.group=1`. What is watched runs with the lowest priority, so that JHarness gets its turn. Of several sessions in one pod each ends only its own, the one with the largest run first.

**Not where systemd gives each engine a limit of its own**, as on computers: the watch is off there, though builds get no limit. The same holds in an Incus or LXC container with a memory limit and a systemd user session. Not extended now; the guide says it.

Measured with five memory bombs in a row, as Docker containers, bombs in agent code only:

| Limit | Today's limits | With the rule of point 2 |
| --- | --- | --- |
| 200 MB | 5 processes killed by the kernel | none, peak 121 MB |
| 260 MB | JHarness itself killed | none, peak 178 MB |
| 300 MB | 1 process killed, which ends a pod | none, peak 226 MB |
| 384 MB | not run; none at 350 and 400 MB | none, peak 302 MB |

What JHarness says at the start:

| Limit | Notice |
| --- | --- |
| Under 384 MB | `This container may use 300 MB of memory. JHarness keeps 128 MB for itself, so agent code gets 172 MB for a run instead of 256 MB. Give it 512 MB or more, and 2 GB or more for builds.` |
| Under 192 MB | The same, and: `That is too little: the system may end JHarness in the middle of its work.` |
| Any, without systemd | In place of today's sentence on the systemd session: `Agent code has no memory limit of its own from the system here. JHarness watches it, and the container's limit of 1,024 MB holds for all of it together.` |

- Builds see the pod's limit by themselves: with 1 GB, Java chose a heap of 256 MB and Node.js 524 MB inside the sandbox.
- The guide says 1 GB for work without builds, 2 GB or more with them, and at least half a processor. With a tenth of one, a small run took 7 s instead of about one.
- Rejected: a hard limit with `RLIMIT_AS` (the engine maps 10 GB of addresses and doesn't start) or `RLIMIT_DATA` (off by a gigabyte); dividing L among all agents beforehand (three idle subagents would starve the main one); refusing to start in a small pod; asking for `singleProcessOOMKill` on the nodes (one more rule, and the kernel then picks the victim).

### 6. When something is missing

| Case | What happens | What the user reads |
| --- | --- | --- |
| The pod names a seccomp file that the node lacks | Kubernetes doesn't start it: `CreateContainerError`, "cannot load seccomp profile …" (tried) | The guide's table |
| The pod names an AppArmor profile that isn't loaded | The same: "apparmor profile not found jharness" (tried) | The guide's table |
| The pod names neither | JHarness starts, bubblewrap doesn't | Both named |
| Only seccomp named | AppArmor refuses the mounts | AppArmor's named, with the profile that holds instead |
| Only AppArmor named | Seccomp refuses the namespace | Seccomp's named |
| Both named, namespaces turned off on the node | Refused | `user.max_user_namespaces` named |
| Runs as root | Refused | "Run it as a normal user" |
| The machine's `/proc` mounted over the container's (`-v /proc:/proc`) | Nothing runs: JHarness finds neither the engine's processes nor a build's in it, to watch and to end them | The mount named |

The text, where agent code can't run:

> The agent can't run any code here, so it can't do its work: this container's seccomp and AppArmor profiles (`cri-containerd.apparmor.d`) don't let bubblewrap start. Name JHarness's own profiles in the pod or on the `docker run` line: ADDRESS of docs/containers.md

JHarness knows it is held by such profiles when a system call filter is on it already, or an AppArmor label other than `unconfined`. The advice for a computer (`sysctl`, Ubuntu's profile) comes only without either.

**Exit code.** With `-p`, where no agent code can run, JHarness ends with **2** before the first request (Q-2). Today it pays for a reply it can't use and ends with 1. A Job then shows a wrong setup apart from a failed task. The other codes stay.

### 7. Tests

| Where | When | What |
| --- | --- | --- |
| Docker on GitHub's Linux runners, x86-64 and ARM64, both profiles loaded on the runner | Every pull request with code | The image; the engine's escape and hostile suites; the security suite, the canary leak test and the tests of `test/process`; each case of section 6 that Docker can show; the memory table |
| k3s, pinned by checksum, on the same runners | Nightly, for each release and its trial | The three examples in a namespace that enforces `restricted`; a missing profile of each kind; a Job's exit codes; SIGTERM; a terminal; the browser view through `port-forward`; `memory.oom.group=1`; `install-node.sh` and the DaemonSet |
| The user's own cluster | Once before the first release that claims it, then when nodes change | `containers/check.yaml`: a pod that says what works there |

**A release may say "works in pods" only when**, inside a container with both profiles and with nothing skipped that runs on Linux outside: every case of `escape.py`, all of `hostile.py` without a cgroup (the 30 s cases too), the security suite and the leak test pass, and the k3s job is green. T-72's change is the only accepted difference.

A trial says that this can be reached. With both profiles, the bound `/proc` patched in and Docker on a 7.0 kernel: escape 288 of 289 (the missing one is known and there outside too), hostile quick cases 57 of 57, `test/security` and `test/process` 1,077 passed, 44 skipped for want of tools or macOS, 3 failed. Of the three, one looks for the old argument's text, one for the entry of process 1, and one started a program without the patch.

Rejected: kind, whose nodes are containers themselves, so AppArmor and the kubelet's folders are not those of a real node.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With both profiles, no capabilities, `no-new-privileges` and user 1000, agent code, git, `rg` and an npm build through the proxy work, in Docker and in a pod that `restricted` accepts, on x86-64 and in Docker on ARM64 |
| AC-02 | The seccomp file is what its script makes of the pinned default and the five names, byte for byte; a changed file or base fails `lint` |
| AC-03 | Without any one of the five names, the engine or a child doesn't start |
| AC-04 | Under the profiles stay refused: mounts of `overlay`, `ramfs`, `sysfs`, `cgroup2` and `binfmt_misc` in a user namespace, a mount outside one, `bpf`, `io_uring_setup`, `keyctl`, and sockets of the families the default refuses |
| AC-05 | `install-node.sh` installs both files, can run again without harm, says with `--check` what is missing (exit code 1), and removes both; it chooses the AppArmor form that the node's parser takes, and leaves AppArmor out where the node has none |
| AC-06 | Where a new `/proc` is refused, a child gets the container's, read-only; it finds nothing under the entries of JHarness and the processes above it, and can't uncover them; it can't read the environment, memory or open files of any other. Where a new one is allowed, nothing changes |
| AC-07 | `sandbox.os` says which `/proc` children get |
| AC-08 | A model key in the pod's environment can't be read by agent code or a build |
| AC-09 | The memory limit is found from cgroup version 2 and 1, with and without a cgroup namespace, also when only a level above sets it; no limit, and one above the machine's memory, change nothing |
| AC-10 | Agent code's heap limit is the smaller of the setting and L − 128 MB, at least 64 MB; the notices of section 5 come once, with the numbers |
| AC-11 | With `memory.oom.group=1` and 200, 260, 300, 384 and 512 MB, five memory bombs in agent code each end with the limit's error, the kernel kills nothing, and the next step works |
| AC-12 | A build that takes more memory than the pod has is ended with a reason that names the pod's limit; the session goes on, with 512 MB, 1 GB and 2 GB. The event of its end has the reason |
| AC-13 | Each case of section 6 in which JHarness starts gives the text named there, and advice for a computer only outside a container |
| AC-14 | With `-p`, where no agent code can run, no request goes to a model and the exit code is 2, in each output format; the terminal UI starts as before |
| AC-15 | The image runs as user 1000 with a read-only root and the three folders writable, leaves no ended process behind, passes SIGTERM on, and `jharness --version` in it is the release's |
| AC-16 | The three example files are accepted by the standard they name and do what the guide says; the Job's pod ends with JHarness's exit code: 0, 1 and 2 |
| AC-17 | SIGTERM to a pod in the middle of a run ends it with 143 within 15 s; the session's log is whole and can be resumed |
| AC-18 | The browser view opens through `kubectl port-forward` with the same port number, and listens on 127.0.0.1 only |
| AC-19 | The release workflow makes the image for both processors from the tested archives, tests and scans it; a trial pushes nothing; for a tag it pushes, attests, and `gh attestation verify oci://…` succeeds |
| AC-20 | The suites of section 7 pass inside a container on every pull request with code, and a suite that was skipped there and not outside fails the job |
| AC-21 | `docs/containers.md` has: the requirement for nodes as a rule, how to install and check it, what the profiles open, versions tried and not tried, pod fields with reasons, memory, Docker, adding build tools, and a table of messages. The user guide, `SECURITY.md`, the threat model (T-72, and a row for the profiles) and the testing docs follow |

## Questions for the user

The user accepted all four recommendations on 2026-12-28.

| # | Question | Recommended, and accepted |
| --- | --- | --- |
| Q-1 | May releases publish the image to `ghcr.io/canmogol/jharness`, for everybody? It then also distributes Debian's packages, git and bubblewrap among them, under the GPL and LGPL. After the first push you make the package public once, on GitHub | Yes. Their license texts stay in the image, and the notices say where Debian has the sources. Trials build and test the image and push nothing |
| Q-2 | May `-p` end with exit code 2, before it asks a model, wherever no agent code can run? This holds outside containers too; today it is 1, after a paid reply | Yes |
| Q-3 | Which nodes will it run on: distribution, Kubernetes version, containerd or CRI-O, AppArmor or SELinux, x86-64 or ARM64? | The first claim covers Ubuntu or Debian nodes with containerd. Other nodes are tested before they are claimed |
| Q-4 | May builds in a pod see the command lines of the pod's other processes (section 2)? | Yes: `restricted` leaves no other way, and the pod is JHarness's own. It is recorded as a decision and in the threat model |

## Earlier decisions

- **D-232 (rootless containers)** is about containers that the agent starts, not about JHarness in one. It refuses them inside LXC and Incus. Inside a pod they can't work either, as `no_new_privs` stops the helper that Podman needs; its first spec should name pods too. No conflict.
- **D-152** holds: no Docker socket in the pod; the guide says so.
- **D-226, D-227:** which sockets and folders a child sees is unchanged; the suites run in the container.
- **D-302:** agent code needs bubblewrap, and a systemd session for a hard memory limit. Unchanged; the container's limit comes on top.
- **D-095, D-137:** the image becomes a release file, and the release test gets a round with it.
- **`product/mission.md`** leaves out "remote or cloud execution": JHarness sending work elsewhere. That stays out.
- **For `decisions.md`, once confirmed:** one entry with the profiles as a requirement for nodes, the shared `/proc`, the memory rule, the image and the exit code. Article III gets a sentence: "In a container the container's own memory limit holds for JHarness and agent code together." No article is loosened.

## Out of scope

- A sandbox without the profiles (steps 2 and 3).
- A filter that keeps builds from making namespaces of their own. It would shrink the first row of "What the profiles open" everywhere, not only in pods, and may break tools that have a sandbox themselves. Worth a spec of its own.
- A Helm chart, an operator, one pod for each session, JHarness starting pods.
- SELinux policies, OpenShift's random user ids, Windows nodes.
- The browser view with plain `docker run`: a published port doesn't reach 127.0.0.1 inside.
