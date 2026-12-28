# JHarness in containers and Kubernetes pods

JHarness runs in a container with its full sandbox: agent code in its locked process, git, `rg` and builds in bubblewrap. A container's default rules don't let bubblewrap start, so this has a requirement. It holds for the version after 0.0.7; an image and scripts for the nodes are still to come (spec 247).

## The requirement for nodes

**Every node (or Docker machine) that runs JHarness has these two profiles from [`containers/`](../containers):**

| Profile | Where it goes | Needed on |
| --- | --- | --- |
| `jharness.seccomp.json` | Kubernetes: `/var/lib/kubelet/seccomp/jharness.json`. Docker: any path, named on the command line | Every node |
| `jharness.apparmor` | `/etc/apparmor.d/jharness`, loaded with `sudo apparmor_parser -r /etc/apparmor.d/jharness` | Nodes with AppArmor: Ubuntu, Debian and most images based on them |

- AppArmor 3 (Ubuntu 22.04, Debian 12) doesn't know the profile's `abi <abi/4.0>,` and `userns,`. A form for it is still to come: with only those two lines changed, bubblewrap doesn't start on Debian 12.
- Everything in `/etc/apparmor.d` is loaded again when the node starts.
- The node must allow user namespaces: `cat /proc/sys/user/max_user_namespaces` gives more than 0.
- To check: `sudo aa-status | grep jharness` names the profile, and the pod below starts.

## Kubernetes

These fields go with the namespace's `restricted` standard. They need Kubernetes 1.31 or later.

```yaml
spec:
  automountServiceAccountToken: false
  hostUsers: false            # recommended; leave it out where the nodes can't
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile: {type: Localhost, localhostProfile: jharness.json}
    appArmorProfile: {type: Localhost, localhostProfile: jharness}   # not on nodes without AppArmor
  containers:
  - name: jharness
    image: YOUR-IMAGE
    securityContext:
      allowPrivilegeEscalation: false
      capabilities: {drop: [ALL]}
    resources: {requests: {cpu: 500m, memory: 2Gi}, limits: {memory: 2Gi}}
```

## Docker

```sh
docker run --rm -it --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=jharness.seccomp.json \
  --security-opt apparmor=jharness -m 2g -e ANTHROPIC_API_KEY -v "$PWD:/work" -w /work YOUR-IMAGE jharness
```

The container runs as the image's user, which must not be root; else add `--user 1000:1000`. That user must be able to write the folder.

## Your image

It needs glibc (Debian or Ubuntu, not Alpine), `jharness` and `jharness-engine` side by side, `bubblewrap`, `git`, `ripgrep`, `ca-certificates`, and your build tools. Run it as a normal user, not as root, and start JHarness through an init such as `tini` (or `docker run --init`), which collects ended processes. An init or a shell is also the right parent for the prompt's sake: see [below](#what-is-weaker-than-on-a-computer).

## Memory

Give the container **1 GB for work without builds, 2 GB or more with them**, and at least half a processor. Past its limit the system ends a process of its choice, and in a pod the whole container with the session in it. So JHarness keeps all of it below the limit:

| | |
| --- | --- |
| Agent code | A run may use what is left beside 128 MB for JHarness, never more than the settings say (256 MB for the main agent) and at least 64 MB. Below 384 MB JHarness says so at its start |
| Everything together | While something runs JHarness looks at what is in use. When less than a tenth of the limit is left, or less than 64 MB, it ends the run or build that holds the most. Its result, the event `memory.stopped` and the screen say why; the session goes on |
| What counts | What programs hold, and files in the sandbox's `/tmp`, which lie in memory. Files read from the disk don't: the system gives them up by itself |

- **Builds should fit.** Java and Node.js see the container's limit by themselves. Lower the number of parallel jobs before you raise the limit.
- **It isn't a wall.** JHarness has to look, choose and kill in time. A program that does nothing but take memory, more than 10 GB a second, can still be faster in a container of any size, above all with one processor or less.
- **A build that grows very fast may end a little early,** with 10 to 40 MB left that would still have fitted. Java with `-XX:+AlwaysPreTouch` is one, on nodes where huge pages are on `always`.
- **Builds go last.** Where JHarness watches the memory, all that it runs has the lowest priority (`nice` 19), so that JHarness gets its turn. That counts only inside the container; its share of the node stays the same.
- **Several sessions in one container** each end only what they run themselves, and the one with the largest run goes first.
- An MCP server that was ended stays away until the next session; a language server starts once more.
- **Not with systemd inside.** Where JHarness finds a systemd user session, as on a computer and in most Incus and LXC containers, agent code gets a limit of its own from systemd, and JHarness doesn't watch the rest. A build can then use up the limit of the container, or of the session, and the system ends what it chooses.
- When other programs in the container hold the memory, JHarness ends nothing, as that wouldn't help, and says so.
- JHarness itself takes 50 to 150 MB, and up to 400 MB with a conversation of a million tokens.
- Without a limit nothing of this happens. The event `memory.limit` at a session's start says what was found.

## What the profiles open

Both are the container's default with only what bubblewrap needs added. Whoever approves them should know:

| What | Meaning |
| --- | --- |
| **Every process in the container may make user namespaces** | In its own namespace it has all capabilities, which reaches parts of the kernel that are closed otherwise. Faults there have led out of containers before. Keep the kernel updated, use `hostUsers: false`, and give JHarness nodes of its own where other tenants matter |
| Mounts | Only inside such a namespace. AppArmor allows `tmpfs`, `proc`, `devpts` and bind mounts; on a node without AppArmor, all kinds that the kernel allows there |
| Bind mounts, of anything to anywhere | AppArmor's `deny` rules go by path, the default profile's too, so a bind gets round them. `/proc/kcore` and the like stay closed because the runtime mounts its own covers over them, which nobody in the container can take off. So don't turn those off (`procMount: Unmasked`, `systempaths=unconfined`) |

Agent code can't use any of it: it runs behind two filters of JHarness's own.

## What is weaker than on a computer

A pod refuses a new `/proc`, so git and builds see the container's own, read-only. A build can then read:

- which other processes run in the container, and their command lines. Give an MCP server its token as an environment variable, not in `args`;
- the container's network tables and lists of mounts.

It can't read the environment, memory or open files of other processes, nor the prompt of `jharness -p "…"`: JHarness empties its own arguments, and covers the entries of the processes that started it. One thing is left. **If a program that has the prompt in its own arguments starts JHarness, and starts a new thread later, a build that runs by then can read those arguments.** `tini`, `docker-init` and a shell have one thread, so with them it can't happen. A launcher in Go, Java or Node.js should take the prompt from its environment or a file, not from its arguments.

`/proc` is read-only there, so a build that sets up user namespaces of its own (some test browsers and build sandboxes) will probably fail.

The event `sandbox.os` says `"proc": "shared"` where this holds. With the machine's own processes in sight (`hostPID: true`, `--pid=host`), or its `/proc` mounted over the container's (`-v /proc:/proc`), JHarness never shares `/proc`: git and builds don't run then, and with the mounted one agent code doesn't either.

## When something is missing

| What you see | Cause |
| --- | --- |
| The pod stays at `CreateContainerError`, "cannot load seccomp profile …" | The node lacks the seccomp file |
| The same, "apparmor profile not found jharness" | The node hasn't loaded the AppArmor profile |
| "this container's seccomp … profile doesn't let bubblewrap start" | The pod or the `docker run` line doesn't name JHarness's profiles |
| "this machine lets nobody make user namespaces" | `user.max_user_namespaces` or `kernel.unprivileged_userns_clone` is 0 on the node |
| "bubblewrap can't start as root in this container" | Run it as a normal user |
| "the /proc here is another process namespace's" | The machine's `/proc` is mounted over the container's; leave it out |
| "bubblewrap can't mount a /proc of its own" | `hostPID: true` or `--pid=host`; leave it out |
| "a program above JHarness starts and ends processes or threads so fast …" | Start JHarness from an init or a shell instead |
| "This container may use … MB of memory. JHarness keeps 128 MB for itself …" | The limit is below 384 MB; see [Memory](#memory) |
| "… was ended: this container may use … MB of memory …" | A build or run took too much; see [Memory](#memory) |

In the first two cases JHarness doesn't start at all. Where no agent code can run, as in the next four, `jharness -p` ends with exit code 2 before it asks a model. In the two after them JHarness says at its start that git, builds and other programs can't run, and refuses each with that message; searches go on without `rg`.

**Crash dumps.** JHarness sets the engine's core limit to 1, with which the kernel makes no dump. A container that is started with a core limit of 0 (`--ulimit core=0`) can't go up to 1. If `/proc/sys/kernel/core_pattern` on the node starts with `|`, as on Ubuntu, a crashed engine's memory then still goes to that program on the node. So leave the limit as it is by default.

## Tried and not tried

| | |
| --- | --- |
| Tried | Kubernetes 1.37 (k3s) with containerd 2.3, and Docker 29.1, on Ubuntu with kernel 7.0, x86-64; bubblewrap 0.9, 0.11 and 0.12. The sandbox's test suites run in a Docker container on Ubuntu 24.04, x86-64 and ARM64, for every pull request |
| Not tried | CRI-O, SELinux nodes, gVisor, Kata, managed clusters, rootless Docker, Podman, Windows nodes |
