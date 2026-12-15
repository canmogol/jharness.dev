# Spike: rootless containers and Compose, Linux and macOS

Research only. No product code, no spec, no decision. The question behind it is D-152's rejected
**Docker** row: can the agent build and run containers and Compose projects through a rootless
runtime started by `ProcessRunner`, with egress only through the JHarness proxy?

Date: 2026-12-15. Machines: a disposable x86-64 VM and a disposable arm64 VM (both Ubuntu 24.04),
and a standard (non-admin) macOS user. All were removed afterwards.

## Verdict

| OS | Verdict |
| --- | --- |
| Linux | **A spec is possible.** Rootless Podman runs *inside* the bubblewrap sandbox with full subordinate ID ranges, egress only through the proxy bridge, hidden files still hidden, and a real Compose project (app + Postgres) works end to end. It needs one new piece: a small helper that sets up a nested user namespace (see Q1). |
| macOS | **A spec is possible, with Podman machine** (a Linux VM, no admin rights) whose user-space network process `gvproxy` runs under a Seatbelt profile that only lets it connect to the proxy port: the VM and its containers then reach nothing else, the VM sees only the workspace, ports publish on 127.0.0.1. Apple's `container` is **possible later** (good isolation and no admin needed, but its pulls can't authenticate to the proxy, container names need `sudo`, and its XPC service would need closing off, open question 1). Docker Desktop is **not possible** (licence, admin install). |

## Versions

| Item | Linux x86-64 VM | Linux arm64 VM | macOS |
| --- | --- | --- | --- |
| OS | Ubuntu 24.04.5, kernel 6.8.0-155 | Ubuntu 24.04, kernel 6.8.0-51 | macOS 27.2.1 (Apple silicon) |
| `kernel.apparmor_restrict_unprivileged_userns` | 1 | 1 | – |
| Podman | 4.9.3 (Ubuntu package) | 4.9.3 | 6.2.1 (pkg contents, not installed) |
| podman-compose | 1.0.6 | – | – |
| bubblewrap | 0.9.0, AppArmor profile from the user guide | 0.9.0, same profile | – |
| crun, netavark, aardvark-dns, slirp4netns | 1.14.1, Ubuntu's, Ubuntu's, 1.2.1 | Ubuntu's | – |
| Apple `container` | – | – | 1.7.1 (pkg contents, not installed) |
| Java for the real `ProxyBridge` | OpenJDK 25.0.5 | – | – |

The first Linux attempt used an Incus *system container* with `security.nesting=true`. It
distorts the result: inside it, even bubblewrap's own child could not write a `uid_map` for a nested
user namespace (`unshare -Ur` failed inside bwrap, while the same command works in a VM), because
the container is itself a user namespace under its host's AppArmor namespace. All Linux results
below come from real VMs. Users running JHarness inside LXC/Incus containers would hit the same
wall; that is an environment limit, not a design one.

## Linux

The sandbox arguments are the real ones: `PrintArgs.java` calls
`ChildSandbox.bubblewrapArgs(...)` from the worktree's compiled classes for a policy with a
workspace, a session temp folder, `~/.ssh` and `~/.config/gh` present, a deny-listed `.env` in the
workspace, one writable cache folder (`~/.cache/jh-containers`) and the network grant. The output
is in `bwrap-args-childsandbox.txt`. The proxy bridge is the real
`dev.jharness.process.ProxyBridge` class from the worktree. The egress proxy is a stand-in
(`standin-proxy.py`): an HTTP CONNECT/absolute-form proxy on a Unix socket with Basic credentials
and a host allow list that logs every request; `EgressProxy` itself was not run.

### Q1. Podman inside the bubblewrap sandbox

**1a. As ChildSandbox builds it today (`--unshare-all`): no.**

```
$ bwrap <ChildSandbox args> -- podman run --rm --network=none alpine id
running `/usr/bin/newuidmap 13 0 1001 1 1 165536 65536`: newuidmap: write to uid_map failed: Operation not permitted
```

bubblewrap always sets no-new-privs (`NoNewPrivs: 1` inside), so the setuid `newuidmap` runs
without privilege, and bwrap's own user namespace maps only the user's UID anyway.

**1b. Single-UID mapping inside the sandbox: runs, but too limited.** Hiding `/etc/subuid` and
`/etc/subgid` (`--ro-bind /dev/null /etc/subuid`) makes Podman fall back to "rootless single
mapping". With `vfs` and `ignore_chown_errors=true` an image pull through the proxy bridge and
`alpine id` work (`uid_map: 0 1001 1`). But any image that changes user fails:

```
$ ... podman run -e POSTGRES_PASSWORD=pw postgres:17-alpine
chown: /var/lib/postgresql/data: Invalid argument
$ ... podman run --userns=keep-id --user 1001:1001 postgres:17-alpine
Error: ... container ID 0 cannot be mapped to a host ID
```

Postgres, Redis, MySQL and most official server images drop root to their own user at start, so
single-UID is not enough for Compose.

**1c. Full ID range inside the sandbox: works, with a nested user namespace.** The chain
(`chain.sh`):

1. `podman unshare` (outside bubblewrap, so `newuidmap` works) creates Podman's rootless user
   namespace **A**: `0 → user`, `1..65536 → /etc/subuid range`.
2. bubblewrap runs inside A with ChildSandbox's binds, but `--unshare-ipc --unshare-pid
   --unshare-net --unshare-uts --unshare-cgroup-try` instead of `--unshare-all`, so it doesn't
   create a single-UID user namespace of its own. Plus `--dev-bind /dev/net/tun /dev/net/tun`.
3. The real `ProxyBridge` (127.0.0.1:18080 inside → the proxy's Unix socket).
4. `userns-mapper.py` forks a child into a new user + mount namespace **B** and writes B's maps
   from A (`0 0 1` and `1 1 65536`; one line per parent extent, or the kernel refuses). No setuid
   binary is involved, so no-new-privs doesn't matter.
5. Podman in "root" mode inside B (`inner-podman-full.sh`): store under the tool's cache folder,
   run state in bubblewrap's private `/tmp`, native overlay.

B matters. Root of A inside bubblewrap keeps every capability over bubblewrap's mount namespace
and can simply unmount the tmpfs that hides `~/.ssh`. In B those mounts are locked:

```
== root of A inside bwrap (no B):
/home/spike/.ssh umount2 rc 0 unmounted -> ['id_test']
== root of B:
/home/spike/.ssh umount2 rc -1 Invalid argument -> []
== ChildSandbox default (unshare-all):
/home/spike/.ssh umount2 rc -1 Operation not permitted -> []
```

Inside B: `uid_map 0 0 1 / 1 1 65536`, `NoNewPrivs: 1`, `~/ws/.env` unreadable, `/usr` and `~`
read-only, the workspace writable, direct network `curl rc=6`. Podman there:

```
$ chain.sh inner-podman-full.sh info
overlay rootless=true net=netavark crun idmap=[{0 0 1} {1 1 65536}]
$ chain.sh inner-podman-full.sh run --rm --network=none -e POSTGRES_PASSWORD=pw postgres:17-alpine
... LOG:  database system is ready to accept connections
```

The same chain on the arm64 VM (`lima-check.sh`): Postgres ready, the hidden folder can't be
unmounted from B (`Invalid argument`), direct network `rc=6`.

Notes for a spec:

- The helper in step 4 is new code. In the spike it is Python; JHarness can't `unshare` from its
  multi-threaded JVM or native image, so it needs a single-threaded helper process (a tiny static
  helper shipped next to `jharness`, as `jharness-model-helper` is, or a `jharness __userns` mode
  that forks before any thread starts; to be worked out).
- Step 1 runs `podman unshare` outside the OS sandbox. Its argv is fixed by JHarness and it execs
  bubblewrap at once, but it is a deviation from "every child runs in the OS sandbox" and needs
  the constitution check (Article IV/V) to say so.
- Podman needs: `/run/systemd` covered with a tmpfs inside B (or netavark starts aardvark-dns
  through `systemd-run --user` and DNS fails), the resolver file kept (`/etc/resolv.conf` points
  into `/run/systemd/resolve` on Ubuntu), `XDG_RUNTIME_DIR` and every Podman path moved off the
  read-only home, `http_proxy = false` in `containers.conf` (Podman otherwise copies its own proxy
  variables, credentials included, into every container), and a clean store when the run folders
  change (Podman pins `tmp_dir` in its database).
- Containers live only as long as the run: `--die-with-parent` and the PID namespace kill them
  when it ends. `compose up -d` therefore needs a long-lived, session-scoped run (like a
  `serves` run, D-126), and `ps`/`logs`/`down` must run in that same run, not in new ones.
- Image layers are owned by subordinate IDs; clean-up from the host needs `podman unshare rm -rf`.

**If Podman ran beside the sandbox instead of inside it:** a container escape (runtime or kernel
bug) would land as the user, or a subordinate ID, in the host's mount and network namespaces: the
whole home readable (secrets included), the home's dot-files writable, and the network open. Inside
the chain it lands as root of B: the sandbox's read-only, secret-hiding view and a network with only
the bridge. That is the reason to prefer the chain.

### Q2. Network: egress only through the proxy

The sandbox's network namespace holds only loopback, where the bridge listens. Everything Podman
creates for networking (slirp4netns, the rootless netns, rootlessport) runs inside that namespace,
so it can't reach out except through the bridge. Results inside the chain:

| From | Test | Result |
| --- | --- | --- |
| Podman itself | pull with `HTTPS_PROXY=http://u:p@127.0.0.1:18080` | works; proxy log `ALLOW CONNECT registry-1.docker.io:443`, `auth.docker.io`, `production.cloudfront.docker.com` |
| Podman itself | pull before `cloudfront.docker.com` was allowed | `Forbidden`; log `DENY CONNECT production.cloudfront.docker.com:443`: Podman honours the proxy and has no other way out |
| `--network=host` container or build | `nc 1.1.1.1 443` | blocked ("host" is the sandbox's namespace) |
| `--network=host` container or build | `apk update` with the proxy at `127.0.0.1:18080` | works; log `ALLOW CONNECT dl-cdn.alpinelinux.org:443` |
| slirp4netns or user-network container | direct HTTP(S), TCP to 1.1.1.1 | blocked |
| slirp4netns or user-network container | proxy at `10.0.2.2:18080` (`allow_host_loopback=true`) | reachable; allowed host `ALLOW`, other host `403` |
| any container | another loopback port of the VM (`10.0.2.2:22`) | closed: the sandbox's loopback is private |
| pasta | `--network=pasta` | refuses to start: "No routable interface" (there is none); use slirp4netns |

Published ports: `-p 127.0.0.1:5432:5432` listens inside the sandbox's namespace (checked with
`pg_isready` there). The host reaches it through the bridge's existing `--serve` mode (D-126): host
`127.0.0.1:15432` (socat, standing in for `PortForward`) → serve socket → bridge → `127.0.0.1:5432`
→ Postgres. Nothing listens on the host's own interfaces. The bridge serves one port per run today;
Compose projects publish several.

**Compose demo** (`compose-demo/`: an app built from `alpine` + `psql`, and `postgres:17-alpine`,
on the project's default network), run with `podman-compose` inside the chain:

```
CONTAINER ID  IMAGE                                 COMMAND          STATUS         PORTS                     NAMES
e6ea2155e955  docker.io/library/postgres:17-alpine  postgres         Up 20 seconds  127.0.0.1:5432->5432/tcp  compose-demo_db_1
cf75382937ad  localhost/compose-demo_app:latest     /bin/sh /run.sh  Up 19 seconds                            compose-demo_app_1
app logs: INSERT 0 1 / app: direct internet blocked / app: direct tcp blocked
host-test via serve socket: 1 rows by app (try 1)
```

The app found Postgres by its service name (aardvark-dns), wrote a row, and could not reach the
internet directly; the host-side test read the row through the published port.

### Q3. Compose

| Tool | Long-running socket? | Result |
| --- | --- | --- |
| `podman-compose` 1.0.6 (Python) | no: it runs `podman` commands; `--podman-path` points it at the wrapper | worked (above). Ignores `build.network`, so the build ran as a separate `podman build --network=host` |
| `podman compose` | delegates to `podman-compose` or `docker-compose` | same as the one it runs |
| `docker compose` (v2) | yes: needs the Docker API, i.e. `podman system service` | not run |

`podman system service` is a daemon-like process, but inside the chain it would sit in the same
sandbox and user namespace as Podman: whoever can reach its socket gets exactly what the Podman CLI
gives, no more, and the socket would be inside the run's private `/tmp`. The difference from Docker
is that nothing outside the run can reach it and it holds no host root. It still adds a moving part
and a long-lived API surface for no gain over `podman-compose`, so the spike recommends no socket.

**Checking a compose file before start.** `hostile-compose/compose.yaml` sets `privileged`,
`network_mode: host`, `pid`/`ipc: host`, `cap_add`, `devices`, `security_opt`, `userns_mode: host`,
binds of `/`, `${HOME}/.ssh`, a Podman socket and a relative `../../`, through a YAML anchor and
merge key. `podman-compose config` resolves the anchors and the `${HOME}` interpolation and prints
YAML (not JSON), but it **leaves `../../` relative**, keeps the `x-` key, and is its own partial
reading of the Compose spec (`docker compose config --format json` is the canonical normaliser, but
it is Go code outside the sandbox's tool list). So a check can't trust a tool's normalised output
alone. Options for a spec: JHarness parses the Compose file itself (YAML → model, refusing
anchors/`extends`/`include` it doesn't understand), checks every field against an allow list, and
runs the services by generating its own typed `podman` commands (no compose tool at all); or it
runs `podman-compose config` and still resolves paths itself. The first is more work and safer.

What the sandbox gives even if the check is skipped (`evil-run.sh`: `--privileged --network=host
--pid=host -v /:/host` inside the chain):

```
ssh dir: (empty means hidden)
cat: can't open '/host/home/spike/ws/.env': Permission denied
touch: /host/home/spike/x: Read-only file system
touch: /host/etc/x: Read-only file system
workspace writable
direct tcp blocked
processes visible: 12
umount: can't unmount /host/home/spike/.ssh: Invalid argument
```

"Host" in every option means the sandbox, not the computer. The check is still needed (a bind of
`/` gives the container the sandbox's whole read-only view; see also open question 1), but the sandbox is the backstop.

### Q4. Filesystem

- **Bind mounts** can only see what the sandbox sees: the workspace writable, the rest of `/`
  read-only, the hidden files empty or unreadable. A check should still refuse every bind source
  that doesn't resolve inside the workspace, and refuse sockets.
- **Image store** in its own folder: `~/.cache/jh-containers/full/storage` (overlay), 8.4 MB for
  alpine, the session's run state in the private `/tmp`. The user's own Podman store
  (`~/.local/share/containers`) is never touched or shared. Layer files belong to subordinate IDs.
- **Hidden files**: a container sees the home only through a bind; through `-v /:/host` it saw
  `.ssh` empty and `.env` unreadable (above).

## Q5. macOS

All tests ran as the standard (non-admin) user. Nothing was installed: each `.pkg` was unpacked
with `pkgutil --expand-full` into a folder in the user's home and run from there. Both packages are
signed and notarised; both install only system-wide (Podman: `enable_localSystem` to `/opt`;
`container`: `install-location="/usr/local" auth="root"`), so a normal install needs an admin.

### Podman machine (Podman 6.2.1, applehv: vfkit + gvproxy)

`mac-podman-env.sh` points Podman at the unpacked binaries (`helper_binaries_dir`) and keeps every
Podman path in the spike folder. `podman machine init --volume <workspace>:<workspace>` and
`machine start` work without admin (Fedora CoreOS 45, kernel 7.2.11, 2 CPUs, 2 GiB).

- **Mounts.** Podman's default shares are `/Users`, `/private` and `/var/folders`, i.e. the whole
  home. With `--volume` the VM's only virtiofs mount is the workspace; `/Users/<user>` inside the VM
  shows just the path down to it.
- **Egress, as shipped:** open. `VM direct https: 200`, `container direct tcp: OPEN`. gvproxy is
  a user process that opens the VM's connections on the Mac.
- **Egress, gvproxy under Seatbelt** (`gvproxy.sb`: allow default, deny `network-outbound` to any
  IP, allow `localhost:<proxy port>`; a wrapper in `helper_binaries_dir` runs gvproxy through
  `sandbox-exec`, `mac-podman-net.sh`):

  | Test (inside the VM unless noted) | Result |
  | --- | --- |
  | direct HTTPS, direct TCP from a container | blocked (`000`, `container direct tcp: blocked`) |
  | NTP and other UDP | blocked (gvproxy log: `dial udp …:123: connect: operation not permitted`) |
  | proxy at `host.containers.internal:<port>`, allowed / denied host | `401` from the registry / refused; log `ALLOW` / `DENY` |
  | `podman pull` with `HTTPS_PROXY=http://u:p@host.containers.internal:<port>` | works; every request in the proxy log (Go sends the URL's credentials) |
  | other Mac loopback ports (a 127.0.0.1 web server, sshd) | blocked; only the proxy port is reachable |
  | `podman run -p 127.0.0.1:15432:5432 postgres` | gvproxy listens on `127.0.0.1:15432` on the Mac; the Mac's client got Postgres's answer |

- **Isolation.** A container escape lands as root of the VM (the VM user has passwordless sudo):
  it sees the workspace share and a network that leads only to the proxy. A VM escape
  (Virtualization.framework or vfkit bug) lands as the user in `vfkit`, which the spike did not
  confine; wrapping vfkit in Seatbelt too (files: its disk, EFI store and the workspace; no network)
  is the obvious hardening and was not tried.
- **Sockets the Mac keeps open.** The Podman CLI on macOS is always a client of the API service in
  the VM, forwarded to a Unix socket under the user's temp folder, plus an SSH port on loopback with
  a key in Podman's data folder. Any process of the user can drive the VM through them. JHarness's
  own children must not reach them: today's Seatbelt profile allows no Unix-socket connects, but a
  run with D-050's `loopback` grant (Gradle) can reach the SSH port, and the key file would have to
  be on the hidden list.
- **Compose** was not run on macOS. `podman-compose` drives the remote CLI the same way as on
  Linux; it needs Python on the Mac (or JHarness's own translator, see Q3).

### Apple `container` 1.7.1 (a VM per container, macOS 26+)

`container system start --install-root <unpacked pkg> --app-root … --log-root …` works without
admin: the API server and its helpers run as the user's launchd agents; vmnet creates the NAT
network (`192.168.64.0/24`) without root. The default kernel download and the `vminit` image pull
failed on this Mac's network (the HTTP client tries IPv6 addresses that have no route and times
out, where curl falls back); the kernel was installed from a curl download (`kernel set --tar`) and
`vminit` loaded from an OCI archive. That is this network, not the tool.

| Test | Result |
| --- | --- |
| default network | `direct-tcp OPEN` (vmnet NAT in the kernel; no user process to confine) |
| `network create --internal` (host-only) | direct TCP blocked; containers reach each other by IP |
| proxy on the host-only gateway (`192.168.128.1`) | works (`apk update` through it, log `ALLOW CONNECT dl-cdn.alpinelinux.org:443`); the gateway address exists only while a container on that network runs, so JHarness would need a listener there |
| Mac services from the host-only network | anything listening on all addresses, sshd included, is reachable through the gateway; 127.0.0.1-only services are not |
| DNS on the host-only network | none (`nslookup` times out); container names need `sudo container system dns create` |
| `-v <workspace>:/ws` | virtiofs, read-write; nothing else of the Mac is visible (`/Users` absent) |
| `-p 127.0.0.1:18085:8080` | listens on 127.0.0.1 on the Mac; works |
| image pulls with `https_proxy` set for `system start` | the image helper honours it (all 21 requests reached the proxy) but sends no credentials: `HTTPClientError.proxyAuthenticationRequired` |
| its API | an XPC service of the user's launchd domain; see open question 1 |

Isolation is better than Podman machine's (a VM per container, no shared Linux kernel), but egress
control has three gaps: the default network is open NAT (JHarness would have to make sure only
internal networks are ever used), pulls can't carry the proxy's credentials, and the Mac's
all-address services are reachable. Compose doesn't exist for it. Possible later, if the proxy
accepts the image helper some other way and open question 1 is settled for it.

### Not tested

| Option | Why not | What is known |
| --- | --- | --- |
| Docker Desktop (incl. Enhanced Container Isolation) | needs a GUI first run and acceptance of the Docker Subscription Service Agreement; the app goes in `/Applications`; ECI and its container proxy settings are Business-tier only | paid licence for larger companies; JHarness can't require it |
| Lima / colima | out of time; same shape as Podman machine | with a user-mode network (a host user process) it could be confined like gvproxy; with `vzNAT` (kernel NAT) it can't |

### macOS table

| Option | Isolation | Egress only through the proxy | Mounts limited to the workspace | Admin needed | Verdict |
| --- | --- | --- | --- | --- | --- |
| Podman machine + gvproxy under Seatbelt | one Linux VM per session; containers share its kernel | yes (tested), pulls with credentials | yes, with `--volume` (default shares the home) | no (unpacked binaries); the official pkg needs admin | **spec possible** |
| Podman machine as shipped | same | no: direct internet from VM and containers | default shares the home | as above | not acceptable |
| Apple `container` | a VM per container | only on `--internal` networks with a JHarness listener on the gateway; pulls fail with credentials | yes | no (unpacked); the pkg needs admin; DNS names need `sudo` | possible later |
| Docker Desktop | VM; ECI on Business tier | not as a user: proxy settings and air-gapped containers are Business features | configurable | install and licence | not possible |
| Lima / colima | VM | likely, with user-mode networking (untested) | configurable | no | untested alternative |

## Linux table

| Option | Isolation | Egress only through the proxy | Mounts limited to the workspace | Admin needed | Verdict |
| --- | --- | --- | --- | --- | --- |
| Podman, full ID range, inside bubblewrap (chain of Q1c) | container in user namespace B, inside the OS sandbox | yes (tested): the sandbox's network has only the bridge | the sandbox's view: workspace writable, secrets hidden, rest read-only | no (Podman, uidmap, slirp4netns, bubblewrap from the distribution; /etc/subuid ranges, which `useradd` adds) | **spec possible** |
| Podman, single UID, inside bubblewrap | same | yes | same | no | too limited (images that switch user fail) |
| Podman beside the sandbox | container only | no: pasta/slirp4netns use the host's network | only by checking | no | not acceptable |
| Rootless Docker / nerdctl + rootless containerd | a daemon per user (dockerd or containerd + RootlessKit) | the daemon connects itself; would need the same netns trick plus a long-running daemon | by checking | no | not tested; no advantage over daemonless Podman |
| Docker (rootful) | daemon socket is root-equivalent | no | no | yes | rejected (D-152) |

## Q6. Residual risks and size

**Linux (best design: the chain).**

- *Kernel attack surface.* Root of B holds every capability inside its own user, mount and network
  namespaces (Podman needs them), so the kernel code that unprivileged user namespaces expose
  (nftables/iptables in the rootless netns, overlayfs, mount APIs) is reachable. Kernel bugs there
  (e.g. 2024's nf_tables use-after-free) turn into host root. This is why Ubuntu restricts user
  namespaces; JHarness would rely on the same per-binary AppArmor allowance it already asks for
  bubblewrap (Podman's profile ships with Ubuntu's `apparmor` package). crun's default seccomp
  profile covers containers, not Podman or the helper.
- *A runtime escape* (crun, conmon, netavark) lands as root of B: the sandbox's read-only,
  secret-hiding view, no network but the bridge, the workspace writable.
- *What the sandbox shows that it shouldn't:* see open question 1; the chain's bubblewrap
  arguments must also cover `/run/user/<uid>`.
- *Not covered by the spike:* memory/CPU/PID limits. With `cgroup_manager = "cgroupfs"` and no
  delegated cgroup inside bubblewrap, `--memory` and `--pids-limit` probably can't be enforced;
  limits would have to come from outside (a systemd scope, or `prlimit` on the whole run).

**macOS (best design: Podman machine with gvproxy confined).**

- A container escape lands as root of the VM; the VM reaches only the workspace share and the
  proxy port.
- A VM escape lands as the user in vfkit, unconfined unless vfkit is wrapped too.
- The machine's API socket and SSH port are open to every process of the user.
- One VM per session costs at least 2 GiB of RAM and a ~1 GB image download on first use.

**Rough size of the eventual work.**

| Piece | Size |
| --- | --- |
| Linux: user-namespace helper (single-threaded, shipped or a `jharness` mode) and its tests | M |
| Linux: a "container host" run kind in `ChildSandbox`/`ProcessRunner` (no `--unshare-user`, `/dev/net/tun`, `/run/user` hidden, several served ports), session-scoped and long-lived, killed at session end | M |
| Typed operations in the `api` facade (pull, build, compose up/down/ps/logs, run), events, limits, image store and clean-up | M |
| Compose: own parser, allow-list check, translation to typed Podman commands (or podman-compose plus checks) | L (M with podman-compose) |
| macOS: getting Podman binaries without admin, machine lifecycle per session, gvproxy (and vfkit) Seatbelt wrappers, forwarding the proxy | L |
| Security tests for every rule above, JVM and native (Article X) | M |

About three to four specs: Linux runtime, Compose, macOS, plus the constitution and decision
changes.

## Open questions for the user

1. **Two existing-sandbox findings were reported to the lead separately**, not in this public file.
   Both must be settled before any container work: the container chain inherits them.
2. **`podman unshare` outside the OS sandbox.** The chain needs Podman's rootless user namespace
   to be created before bubblewrap (no-new-privs blocks `newuidmap` inside). Its argv is fixed and
   it execs bubblewrap at once. Acceptable as an Article IV exception?
3. **A second helper binary** (Article I): the nested-user-namespace step needs a single-threaded
   process. Ship a small helper next to `jharness`, or find a way to do it in a `jharness` mode?
4. **Compose support depth.** JHarness's own Compose parser and translator (safer, more work) or
   `podman-compose` from the user's system plus a check of the resolved file?
5. **macOS: where Podman comes from.** The official pkg needs an admin. Options: the user installs
   Podman (once, with admin), or JHarness downloads Red Hat's signed binaries into its cache (no
   admin, but JHarness then distributes a VM stack). And is one VM per session (≥ 2 GiB) acceptable
   on 16 GB machines?
6. **Apple `container` later?** Its isolation is the best on macOS. It would need the proxy to
   accept the image helper's unauthenticated connections (or Apple adding proxy credentials) and
   `sudo` once for container names.
7. **Linux in LXC/Incus containers** can't run the chain (nested user-namespace maps fail there).
   Acceptable to refuse containers in that environment?

## Files

| File | What |
| --- | --- |
| `PrintArgs.java` | prints ChildSandbox's real bubblewrap argv |
| `bwrap-args-childsandbox.txt` | that argv for the test policy (network grant) |
| `chain.sh`, `userns-mapper.py`, `inner-podman-full.sh` | the full-range chain of Q1c |
| `inner-podman.sh` | the single-UID attempt of Q1b |
| `standin-proxy.py` | the stand-in egress proxy (Unix socket or TCP) |
| `try-umount.py` | the unmount test |
| `net-test.sh`, `evil-run.sh` | network and privileged-container tests |
| `compose-demo/` | the app + Postgres Compose project and its driver |
| `hostile-compose/compose.yaml` | the file for the config check |
| `lima-check.sh` | the arm64 confirmation |
| `PrintSeatbelt.java` | prints ChildSandbox's real Seatbelt profile |
| `macos/mac-podman-env.sh`, `macos/gvproxy.sb`, `macos/mac-podman-net*.sh` | Podman machine tests, gvproxy under Seatbelt |
| `macos/mac-container-test*.sh`, `macos/mac-pull-proxy.sh` | Apple `container` tests |
