# JHarness in containers and Kubernetes pods

JHarness runs in a container with its full sandbox: agent code in its locked process, git, `rg` and builds in bubblewrap. A container's default rules don't let bubblewrap start, so this has a requirement. It holds for the version after 0.0.7; an image, scripts for the nodes and memory limits that follow the container's are still to come (spec 247).

## The requirement for nodes

**Every node (or Docker machine) that runs JHarness has these two profiles from [`containers/`](../containers):**

| Profile | Where it goes | Needed on |
| --- | --- | --- |
| `jharness.seccomp.json` | Kubernetes: `/var/lib/kubelet/seccomp/jharness.json`. Docker: any path, named on the command line | Every node |
| `jharness.apparmor` | `/etc/apparmor.d/jharness`, loaded with `sudo apparmor_parser -r /etc/apparmor.d/jharness` | Nodes with AppArmor: Ubuntu, Debian and most images based on them |

- AppArmor 3 (Ubuntu 22.04, Debian 12) doesn't know the profile's `abi <abi/4.0>,` and `userns,`. There write `abi <abi/3.0>,` and leave out the `userns,` line.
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
```

## Docker

```sh
docker run --rm -it --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=jharness.seccomp.json \
  --security-opt apparmor=jharness -e ANTHROPIC_API_KEY -v "$PWD:/work" -w /work YOUR-IMAGE jharness
```

The container runs as the image's user, which must not be root; else add `--user 1000:1000`. That user must be able to write the folder.

## Your image

It needs glibc (Debian or Ubuntu, not Alpine), `jharness` and `jharness-engine` side by side, `bubblewrap`, `git`, `ripgrep`, `ca-certificates`, and your build tools. Run it as a normal user, not as root, and start JHarness through an init such as `tini` (or `docker run --init`), which collects ended processes. An init or a shell is also the right parent for the prompt's sake: see [below](#what-is-weaker-than-on-a-computer).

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

In the first two cases JHarness doesn't start at all. Where no agent code can run, as in the next four, `jharness -p` ends with exit code 2 before it asks a model. In the last two JHarness says at its start that git, builds and other programs can't run, and refuses each with that message; searches go on without `rg`.

**Crash dumps.** JHarness sets the engine's core limit to 1, with which the kernel makes no dump. A container that is started with a core limit of 0 (`--ulimit core=0`) can't go up to 1. If `/proc/sys/kernel/core_pattern` on the node starts with `|`, as on Ubuntu, a crashed engine's memory then still goes to that program on the node. So leave the limit as it is by default.

## Tried and not tried

| | |
| --- | --- |
| Tried | Kubernetes 1.37 (k3s) with containerd 2.3, and Docker 29.1, on Ubuntu with kernel 7.0, x86-64; bubblewrap 0.9, 0.11 and 0.12. The sandbox's test suites run in a Docker container on Ubuntu 24.04, x86-64 and ARM64, for every pull request |
| Not tried | CRI-O, SELinux nodes, gVisor, Kata, managed clusters, rootless Docker, Podman, Windows nodes |
