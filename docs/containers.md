# JHarness in containers and Kubernetes pods

JHarness runs in a container with its full sandbox: agent code in its locked process, git, `rg` and builds in bubblewrap. A container's default rules don't let bubblewrap start, so this has a requirement for the machine. It holds for the versions after 0.0.7.

| You want | Read |
| --- | --- |
| To set nodes up | [The requirement for nodes](#the-requirement-for-nodes), [what the profiles open](#what-the-profiles-open) |
| One task as a Job, or a pod to work in | [Kubernetes](#kubernetes) |
| A container on your own machine | [Docker](#docker) |
| Compilers and build tools in it | [Your build tools](#your-build-tools) |
| To know why it doesn't start | [When something is missing](#when-something-is-missing) |

## The requirement for nodes

**Every node (or Docker machine) that runs JHarness has these two profiles from [`containers/`](../containers):**

| Profile | Where it goes | Needed on |
| --- | --- | --- |
| `jharness.seccomp.json` | `/var/lib/kubelet/seccomp/jharness.json` | Every node |
| `jharness.apparmor` | `/etc/apparmor.d/jharness`, and loaded | Nodes with AppArmor: Ubuntu, Debian and most images based on them |

The node must also allow user namespaces: `user.max_user_namespaces` above 0, as it is by default.

### Install them

The script and the two files are in the image, of the same version, and in [`containers/`](../containers) at the version's tag:

```sh
docker create --name jh ghcr.io/canmogol/jharness:X.Y.Z && docker cp jh:/usr/local/share/jharness/. ~/jharness-profiles && docker rm jh
sudo ~/jharness-profiles/install-node.sh            # install, or bring up to date
sudo ~/jharness-profiles/install-node.sh --check    # says what is missing, and ends with 1 then
sudo ~/jharness-profiles/install-node.sh --remove   # takes both away
```

- **Run it from what sets your nodes up:** cloud-init, Ansible, a node image. It asks nothing of the network and restarts nothing. Running it again changes nothing.
- It asks the node's AppArmor for its version, and writes the form that this version takes. AppArmor 3 (Ubuntu 22.04, Debian 12) needs two lines changed: **don't copy the file there by hand.** On a node without AppArmor it installs the seccomp file alone.
- What is in `/etc/apparmor.d` is loaded again at each start of the node.
- `--remove` refuses while a container runs under the profile, as its processes would go on without one.
- Where the kubelet's folder is another, add `--kubelet FOLDER`. In `node-profiles.yaml` change it in the three places marked `# kubelet`: the command, the mount and the volume.

**Nobody logs in to your nodes?** [`containers/kubernetes/node-profiles.yaml`](../containers/kubernetes/node-profiles.yaml) runs the same script on each node by a DaemonSet. Its pod reads the node's whole file system and may load AppArmor profiles, so it is as strong as root on the node. It has a namespace of its own; let nobody but administrators use that. It writes two folders; the file's head says from which versions on all else of the node's is read-only for it.

**Clusters with the Security Profiles Operator** can install the seccomp file with it. Its AppArmor kind only knows "all mounts or none", which is wider than this profile. We don't test it.

### Label them

```sh
kubectl label node NAME jharness.dev/profiles=1
```

The examples ask for this label, so a pod waits for a node that has the profiles instead of failing on one that hasn't.

**Nodes with taints.** To keep nodes for JHarness alone: `kubectl taint node NAME jharness.dev/only=1:NoSchedule`. The DaemonSet and the examples tolerate this taint and no other. For your own taints, control-plane nodes' too, add them to `tolerations` in the DaemonSet and in the pods; without that such a node gets neither.

## Kubernetes

Kubernetes 1.31 or later. The examples go with a namespace that enforces the `restricted` standard:

| File | What it is |
| --- | --- |
| [`job.yaml`](../containers/kubernetes/job.yaml) | One headless run: it clones a project, does a task and ends |
| [`workspace-storage.yaml`](../containers/kubernetes/workspace-storage.yaml), [`workspace.yaml`](../containers/kubernetes/workspace.yaml) | A pod that stays, to work in by hand, and what outlives it |
| [`node-profiles.yaml`](../containers/kubernetes/node-profiles.yaml) | The profiles on each node |

Put your version in the place of `X.Y.Z`; a digest (`ghcr.io/canmogol/jharness@sha256:…`) is stronger still. Make the key once: `kubectl create secret generic jharness --from-literal=anthropic="$ANTHROPIC_API_KEY"`.

| Field | Why |
| --- | --- |
| `seccompProfile`, `appArmorProfile`: `Localhost` | The two profiles. Leave `appArmorProfile` out on nodes without AppArmor: Kubernetes refuses the pod there |
| `runAsUser: 1000`, `fsGroup: 1000` | The image's user. As root bubblewrap can't start |
| `hostUsers: false` | Recommended: the pod's user is nobody on the node then. It needs Kubernetes 1.36 (or the feature turned on), kernel 6.3, containerd 2.0 and runc 1.2, and no NFS volumes. Leave it out elsewhere |
| `readOnlyRootFilesystem: true` | JHarness writes only to `/work`, `/home/jharness` and `/tmp`, which are volumes |
| `/work` | An `emptyDir` for a Job, a claim for a workspace. JHarness makes a folder `.jharness` in the project |
| `/home/jharness` | Settings, trust answers and session logs. A claim when sessions should last |
| `/tmp` | An `emptyDir` on disk. With `medium: Memory` it would count as the pod's memory |
| The project in a folder below `/work` | The volume itself belongs to root, and git works in no folder of another user's |
| Settings from a ConfigMap, copied by an init container | Mounted straight at `~/.jharness`, the folder would belong to root, and JHarness couldn't start |
| `trusted.json` in it | `-p` asks nobody, and a project that isn't trusted builds nothing. Leave it out for a project whose code must not run |
| `network.rules` in it | `-p` asks nobody here either: name the hosts that builds may load from |
| The key as an environment variable | Agent code and builds can't read it. As the file `secrets` it doesn't work: `fsGroup` makes it readable for the group, and JHarness refuses such a file |
| `automountServiceAccountToken: false` | JHarness never speaks to the cluster |
| `backoffLimit: 0` | Another try costs the model's price again |

**Add yourself, where it matters:** a NetworkPolicy, as the pod may reach what your cluster lets it reach (JHarness's rules hold for what runs in JHarness); a limit for `ephemeral-storage`; and nodes of their own, next to other tenants' work. Don't mount Docker's socket, and don't use `hostPID`, `hostNetwork` or `shareProcessNamespace`.

### A Job

```sh
kubectl apply -f job.yaml
kubectl wait --for=condition=Initialized pod -l job-name=jharness --timeout=5m    # the project is cloned
kubectl logs -f job/jharness
kubectl delete job jharness                                                       # before the next one
```

- **A Job can't be changed or started again.** The next one needs the first deleted, or a name of its own; else kubectl says "field is immutable".
- **`Init:Error`** means that the init container failed, mostly the clone: `kubectl logs job/jharness -c prepare` has git's words. `kubectl wait` says nothing of it for its whole 5 minutes, so look at `kubectl get pods` when it takes long. A private repository needs credentials there.
- **Its pod ends with JHarness's code:** 0 done, 1 failed or stopped early, 2 a wrong setup (no model was asked), 143 ended from outside.
- `kubectl logs job/jharness` has the result as one JSON object. The cluster keeps such logs: what the agent says is in them.
- What it changed goes away with the `emptyDir`. Use a claim, or let the task end in something that leaves the pod.
- **The end of a pod** (`kubectl delete`, a drained node, `activeDeadlineSeconds`) stops the run, its builds and the session in order. JHarness needs at most 12 of the 30 seconds that Kubernetes gives. The log is whole; with a claim for the home, `--resume` goes on.

### A workspace

```sh
kubectl apply -f workspace-storage.yaml    # once: the claims
kubectl apply -f workspace.yaml
kubectl exec -it jharness -- git clone https://github.com/OWNER/PROJECT.git /work/project
kubectl exec -it jharness -- env TERM="$TERM" jharness --cwd /work/project
```

- **To end the pod:** `kubectl delete -f workspace.yaml`. Projects and sessions stay in the claims, and applying it again goes on with them.
- **What deletes your projects and sessions:** `kubectl delete -f workspace-storage.yaml`, or deleting the namespace. Push your work first.

- `env TERM=…` is there because kubectl passes no terminal type on.
- **When the connection breaks, the session goes on in the pod**, and nobody can get back into it. End it with the command in the file's head, then start again with `--resume`.
- **The browser view:** `"web": {"port": 7341}` in the settings, `kubectl port-forward pod/jharness 7341:7341`, then `/view`. Take the same number on both sides, as the view answers only to its own address. It listens on 127.0.0.1 in the pod and stays so: whoever has the control link approves what the agent does, so don't put an Ingress before it.
- Deleting the pod ends the sessions in it first; the example's `preStop` sees to that.

## Docker

**1. The profiles, once on this machine.** Take them from the image into a folder of their own, not into a project:

```sh
docker create --name jh ghcr.io/canmogol/jharness:X.Y.Z
docker cp jh:/usr/local/share/jharness/. ~/jharness-profiles
docker rm jh
sudo ~/jharness-profiles/install-node.sh
```

Keep the folder: `docker run` reads the seccomp file from it each time. The AppArmor profile is loaded now, and at each start of the machine. The copy of the seccomp file below `/var/lib/kubelet`, and the script's last line on a label, are for Kubernetes.

**2. The model, once.** The home is a volume, `jharness-home`, which keeps the settings and the sessions. Put a model into its settings; without one JHarness says "no model selected" and ends:

```sh
docker run --rm -i -v jharness-home:/home/jharness --entrypoint sh ghcr.io/canmogol/jharness:X.Y.Z \
  -c 'mkdir -p ~/.jharness && cat > ~/.jharness/settings.json' <<'EOF'
{
  "model": "claude",
  "models": {
    "claude": {"provider": "anthropic", "model": "claude-opus-5-6", "apiKeyEnv": "ANTHROPIC_API_KEY"}
  }
}
EOF
```

**3. In a project's folder,** with the key in the environment (`export ANTHROPIC_API_KEY=…`):

```sh
docker run --rm -it --cap-drop ALL --security-opt no-new-privileges \
  --security-opt seccomp="$HOME/jharness-profiles/jharness.seccomp.json" --security-opt apparmor=jharness \
  -m 2g -e ANTHROPIC_API_KEY -v "$PWD:/work" -v jharness-home:/home/jharness ghcr.io/canmogol/jharness:X.Y.Z
```

For a run without a terminal leave `-it` out and add, at the end, `-p "Explain this project"`.

- No setting of Docker's daemon changes. On a machine without AppArmor leave `apparmor=jharness` out.
- **Files belong to user 1000,** the image's. `id -u` says yours. With another number take a folder of yours for the home, `mkdir -p ~/jharness-home`, and in steps 2 and 3 `--user "$(id -u):$(id -g)" -v ~/jharness-home:/home/jharness` in place of `-v jharness-home:/home/jharness`.
- **Ctrl-Z does nothing here,** as no shell could go on with JHarness afterwards. Started from a shell in the container (`--entrypoint bash`) it stops as elsewhere, and `fg` brings it back. While it is stopped, nobody watches the memory.
- The browser view can't be reached: a published port doesn't lead to the container's 127.0.0.1.
- Podman as root takes the same options; we don't test it. Rootless Docker and Podman are untested too.

## The image

`ghcr.io/canmogol/jharness`, for x86-64 and ARM64.

| | |
| --- | --- |
| In it | Debian 13, `jharness` and `jharness-engine`, bubblewrap, git, ripgrep, CA certificates, `tini` as the first process |
| Not in it | Compilers and build tools |
| User | 1000:1000, home `/home/jharness`, folder `/work` |
| Tags | `X.Y.Z` never moves. `X.Y` and `latest` go to the newest. `X.Y.Z-amd64` and `X.Y.Z-arm64` name one processor's |
| Licenses | Each Debian package's text in `/usr/share/doc`, JHarness's in `/usr/share/doc/jharness`. [Where the sources are](../THIRD-PARTY-NOTICES.md#the-container-image) |

Check that it was built by this repository's release workflow, and see what is in it:

```sh
gh attestation verify oci://ghcr.io/canmogol/jharness:X.Y.Z --repo canmogol/jharness.dev \
  --signer-workflow canmogol/jharness.dev/.github/workflows/release.yml --source-ref refs/tags/vX.Y.Z
gh attestation verify oci://ghcr.io/canmogol/jharness:X.Y.Z-amd64 --repo canmogol/jharness.dev --predicate-type https://cyclonedx.org/bom --format json
```

**Known vulnerabilities.** Debian doesn't mend every known hole at once, and some never. So the image has packages with known vulnerabilities, rated high and critical among them, for which Debian has no fix yet; git brings most of them, with curl's library and Perl.

- **What stops a release:** one that is rated high or critical and has a fix. What has no fix is listed and goes out.
- **The list:** in the summary of the release's run on GitHub, as of that day. For today, with [Grype](https://github.com/anchore/grype): `grype ghcr.io/canmogol/jharness:X.Y.Z`, and `--only-fixed` for those with a fix.
- **After a release** the newest image is looked at every night. When a fix comes out, the answer is a new patch release; an image that is out never changes.

### Your build tools

Build on the image: with `apt-get` as root, or by copying a toolchain from its own image. [`containers/build-tools.Dockerfile`](../containers/build-tools.Dockerfile) shows both:

```dockerfile
FROM node:26-trixie-slim AS node
FROM ghcr.io/canmogol/jharness:X.Y.Z
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 libatomic1 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
USER 1000:1000
```

- **An image of your own from scratch** needs glibc (Debian or Ubuntu, not Alpine), both programs side by side, `bubblewrap`, `git`, `ripgrep`, `ca-certificates`, and an init such as `tini` (or `docker run --init`), which collects ended processes. Set `LANG=C.UTF-8` in it, or the terminal shows a question mark for each letter outside ASCII. The profiles are tested with the bubblewrap versions named [below](#tried-and-not-tried); another may need more than they allow.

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

Both are the container's default with only what bubblewrap needs added: five system calls (`clone` with namespaces, `unshare`, `mount`, `umount2`, `pivot_root`), and in AppArmor user namespaces, `pivot_root` and the mounts below. Whoever approves them should know:

| What | Meaning |
| --- | --- |
| **Every process in the container may make user namespaces** | In its own namespace it has all capabilities, which reaches parts of the kernel that are closed otherwise. Faults there have led out of containers before. Keep the kernel updated, use `hostUsers: false`, and give JHarness nodes of its own where other tenants matter. On Ubuntu 26.04 nodes, with `kernel.apparmor_restrict_unprivileged_userns=1` as by default, a pod with `hostUsers: false` gives such rights to bubblewrap alone; on 24.04 it doesn't |
| Mounts | Only inside such a namespace. AppArmor allows `tmpfs`, `proc`, `devpts` and bind mounts; on a node without AppArmor, all kinds that the kernel allows there |
| **Any pod may name them** | A profile on a node is there for each pod that names it, also in a `restricted` namespace. Where that matters, let an admission policy say who may |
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
| The pod stays at `Pending`, "didn't match Pod's node affinity/selector" | No node has the label `jharness.dev/profiles=1` |
| The same, "had untolerated taint" | The node's taint isn't in the pod's `tolerations` |
| The pod stays at `CreateContainerError`, "apparmor profile not found jharness" | The node hasn't loaded the AppArmor profile: `install-node.sh --check` there |
| The same, "cannot load seccomp profile …" | The node lacks the seccomp file |
| The pod ends with `Init:Error` | The init container failed, mostly the clone: `kubectl logs job/jharness -c prepare` |
| "this container's seccomp … profile doesn't let bubblewrap start" | The pod or the `docker run` line doesn't name JHarness's profiles |
| "this machine lets nobody make user namespaces" | `user.max_user_namespaces` or `kernel.unprivileged_userns_clone` is 0 on the node |
| "bubblewrap can't start as root in this container" | Run it as a normal user |
| "the /proc here is another process namespace's" | The machine's `/proc` is mounted over the container's; leave it out |
| "bubblewrap can't mount a /proc of its own" | `hostPID: true` or `--pid=host`; leave it out |
| "a program above JHarness starts and ends processes or threads so fast …" | Start JHarness from an init or a shell instead |
| "This container may use … MB of memory. JHarness keeps 128 MB for itself …" | The limit is below 384 MB; see [Memory](#memory) |
| "… was ended: this container may use … MB of memory …" | A build or run took too much; see [Memory](#memory) |
| "no model selected" | The settings name no model: [step 2 under Docker](#docker), or the ConfigMap |

In the first five cases JHarness doesn't start at all. Where no agent code can run, as in the next four, `jharness -p` ends with exit code 2 before it asks a model. In the two after them JHarness says at its start that git, builds and other programs can't run, and refuses each with that message; searches go on without `rg`.

**Crash dumps.** JHarness sets the engine's core limit to 1, with which the kernel makes no dump. A container that is started with a core limit of 0 (`--ulimit core=0`) can't go up to 1. If `/proc/sys/kernel/core_pattern` on the node starts with `|`, as on Ubuntu, a crashed engine's memory then still goes to that program on the node. So leave the limit as it is by default.

## Tried and not tried

| | |
| --- | --- |
| Nodes, with the profiles and their script | Ubuntu 22.04 (kernel 5.15, AppArmor 3.0), 24.04 (6.8, 4.0) and 26.04 (7.0, 5.0); Debian 12 (6.1, 3.0) and 13 (6.12, 4.1); each with Docker, x86-64. Debian 12 and 13 and Ubuntu 22.04 again every night |
| Kubernetes | 1.37 (k3s) with containerd 2.3, on Ubuntu 24.04, x86-64 and ARM64: the three examples and `check.yaml`, every night and for each release. On Debian 12 and Ubuntu 26.04, x86-64, by hand on 28 December 2026; on Debian 12 without `hostUsers: false`, as its kernel is 6.1 |
| The sandbox's own test suites | In a Docker container on Ubuntu 24.04, x86-64 and ARM64, for every pull request |
| bubblewrap | 0.12, which is in the image; 0.9 and 0.11. 0.6 (Ubuntu 22.04's own) works, but JHarness doesn't come to an end of its start where the machine's `/proc` is mounted over the container's |
| **Not tried** | Kubernetes older than 1.37, though 1.31 should do; Kubernetes on Debian 13 or Ubuntu 22.04 nodes; nodes without AppArmor; CRI-O; SELinux nodes; gVisor and Kata; managed clusters (GKE, EKS, AKS); rootless Docker; Podman; NFS volumes; Windows nodes |

**On your own cluster** [`containers/check.yaml`](../containers/check.yaml) says what works: a Job that needs no key and asks no model. Each line of its log begins with `ok`, `MISS` or `note`. Its head says how to run it.
