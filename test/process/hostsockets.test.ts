import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import { createServer } from "node:net";
import type { Subprocess } from "bun";
import { bubblewrapArgs, BWRAP } from "../../src/process/bubblewrap.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { isSocket, TMP, userHome } from "../../src/process/hostpaths.ts";
import { HostSockets, parse, RUN, runtimeFolders, visible } from "../../src/process/hostsockets.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants, NO_GRANTS, ProxyRoute } from "../../src/process/policy.ts";
import { probe, type RunOptions } from "../../src/process/runner.ts";
import { cleanUp, dir, file, link } from "../support/help.ts";
import { box, LINUX, output, policyOf, procOf, PYTHON, sandbox, until, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

let b: Box, helper: Subprocess | null = null;
beforeEach(() => { b = box(); });
afterEach(async () => {
  helper?.kill("SIGKILL");
  await helper?.exited;
  helper = null;
});

const SERVE = `import os, socket, sys
keep = []
for spec in sys.argv[1:]:
    kind, path = spec.split(':', 1)
    s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM if kind == 'dgram' else socket.SOCK_STREAM)
    if kind == 'abstract':
        s.bind('\\0' + path)
    elif kind == 'rel':
        os.chdir(os.path.dirname(path))
        s.bind(os.path.basename(path))
    elif kind == 'renamed':
        s.bind(path + '.tmp')
        os.rename(path + '.tmp', path)
    else:
        s.bind(path)
    if kind != 'dgram':
        s.listen(8)
    keep.append(s)
print('ready', flush=True)
sys.stdin.read()
`;
/**
 * Starts the host-side helper, through `prefix` (another namespace). Each spec is KIND:PATH: stream and dgram bind PATH as given, rel
 * binds its file name from inside its folder (so the kernel records a relative path), renamed binds a temporary name and renames it to
 * PATH (as ssh's control sockets do), abstract binds the abstract name PATH.
 */
async function serve(specs: string[], prefix: string[] = []): Promise<void> {
  const p = Bun.spawn([...prefix, PYTHON, "-I", file(b.tmp + "/serve.py", SERVE), ...specs], { stdio: ["pipe", "pipe", "inherit"], env: {} });
  helper = p;
  const { value } = await p.stdout.getReader().read();
  expect(Buffer.from(value ?? []).toString()).toBe("ready\n");
}

/** The child's side: for each path (or @name), OPEN when a stream, datagram or seqpacket connect succeeds. */
const CONNECT = `import os, socket, sys
for p in sys.argv[1:]:
    ok = False
    for ty in (socket.SOCK_STREAM, socket.SOCK_DGRAM, socket.SOCK_SEQPACKET):
        s = socket.socket(socket.AF_UNIX, ty)
        try:
            if p.startswith('@'):
                s.connect('\\0' + p[1:])
            else:
                os.chdir(os.path.dirname(p))
                s.connect(os.path.basename(p))
            ok = True
            break
        except OSError:
            pass
        finally:
            s.close()
    print(('OPEN ' if ok else 'closed ') + p)
`;
/** Which of the paths a child connects to; it is told them in a file, as an argument would bring its folder into the root. */
async function connected(s: ChildSandbox, paths: string[], o?: RunOptions, args?: string[]): Promise<string[]> {
  file(b.ws + "/connect.py", CONNECT.replace("sys.argv[1:]", JSON.stringify(paths)));
  const lines = (await output(s, `exec ${PYTHON} -I connect.py`, o, args)).trim().split("\n");
  expect(lines.map(l => l.replace(/^(OPEN|closed) /, ""))).toEqual(paths);
  return lines.filter(l => l.startsWith("OPEN ")).map(l => l.slice(5));
}
/** A short alias under the test's /tmp folder, for socket paths past the 108-byte limit. */
const alias = (name: string, target: string): string => link(b.tmp + "/" + name, target);
const plain = (): Promise<ChildSandbox> => sandbox(policyOf(b));
/** Spec 197: a sandbox whose children also see the test's folders, so spec 194's covers inside allowed folders keep the sockets out. */
const seeing = (): Promise<ChildSandbox> => sandbox(policyOf(b, [], { readable: [b.base] }));
const ELSEWHERE = [BWRAP, "--die-with-parent", "--bind", "/", "/", "--dev", "/dev"];

// A read-only bind doesn't stop connect(), so the session bus, the system bus, container engines and agent sockets were reachable. The
// host-side sockets here are made by a small Python helper, so stream, datagram, abstract and relative-path sockets can all be tested.
describe.if(LINUX)("HostSocketsTest", () => {
  test("socketsBoundOutsideTheSandboxAreNotConnectable", async () => {
    const s = await seeing(), run = dir(b.home, ".docker/run"), h = alias("h", run), o = alias("o", b.outside);
    await serve([`stream:${h}/docker.sock`, `stream:${o}/svc.sock`, `dgram:${o}/log.sock`, `stream:${b.ws}/dev.sock`]);
    expect(await connected(s, [run + "/docker.sock", b.outside + "/svc.sock", b.outside + "/log.sock", b.ws + "/dev.sock"])).toEqual([]);
  });

  // Bound by a relative path, so the kernel's list can't place it: only emptying the folder keeps it out.
  test("aSocketInARuntimeFolderIsNotConnectable", async () => {
    const s = await seeing(), run = dir(b.base, "run"), bus = dir(run, "user/1000") + "/bus", py = file(b.ws + "/connect.py", CONNECT);
    await serve(["rel:" + bus]);
    // Without the rule the child reaches it, so the test means something.
    for (const [rule, says] of [[HostSockets.NONE, "OPEN "], [new HostSockets([run], []), "closed "]] as const) {
      const argv = [...bubblewrapArgs(s.policy, b.ws, NO_GRANTS, null, { sockets: rule, proc: procOf(s) }), "--", PYTHON, "-I", py, bus];
      expect((await probe(argv, b.ws, 30_000)).output).toBe(says + bus + "\n");
    }
  });

  // The kernel's list names it by the old name.
  test("aRenamedSocketIsCoveredToo", async () => {
    const s = await seeing();
    await serve([`renamed:${alias("o", b.outside)}/ctl.sock`]);
    expect(await connected(s, [b.outside + "/ctl.sock"])).toEqual([]);
  });

  // Bun reads its name as another file's, so nothing could be bound over it.
  test("a socket in reach whose name isn't UTF-8 refuses the run", async () => {
    const s = await seeing(), raw = (folder: string): Buffer => Buffer.concat([Buffer.from(folder + "/"), Buffer.from([0xff, 0x2e, 0x73])]);
    await serve([`stream:${b.ws}/a.sock`, `stream:${b.tmp}/b.sock`]);
    renameSync(b.tmp + "/b.sock", raw(b.tmp)); // out of a child's sight
    expect(await connected(s, [b.ws + "/a.sock"])).toEqual([]);
    renameSync(b.ws + "/a.sock", raw(b.ws));
    await expect(output(s, "true")).rejects.toThrow(/isn't valid Unicode/);
  });

  test("theProxySocketIsLetThroughAndTooManyFailClosed", () => {
    const proxy = "/srv/s/proxy.sock", yes = (): boolean => true;
    const hs = new HostSockets(["/run"], [proxy, "/srv/s/other.sock", "/run/user/1/bus", "/tmp/x.sock", "/tmp/ws/dev.sock"]);
    expect(hs.covered(["/run", TMP], ["/tmp/ws"], [proxy], undefined, yes)).toEqual(["/srv/s/other.sock", "/tmp/ws/dev.sock"]);
    const many = new HostSockets([], Array.from({ length: 2001 }, (_, i) => `/srv/many/s${i}.sock`));
    expect(() => many.covered([], [], [], undefined, yes)).toThrow(OperationException);
    expect(() => many.covered([], [], [], undefined, yes)).toThrow(/runs nothing/);
  });

  test("onlySocketsInTheRootAreCovered", () => {
    const u = "/home/u", hs = new HostSockets(["/run"], [u + "/.docker/run/docker.sock", u + "/.local/share/x.sock", "/var/lib/incus/unix.socket", u + "/ws/dev.sock",
      u + "/.local/share/hidden/y.sock"]);
    expect(hs.covered(["/run", TMP, u + "/.local/share/hidden"], [u + "/ws"], [], ["/usr", "/etc", u + "/.local"], () => true)).toEqual([u + "/.local/share/x.sock", u + "/ws/dev.sock"]);
    expect([visible("/srv/x.sock", [], [], ["/usr"]), visible("/srv/x.sock", [], [])]).toEqual([false, true]);
  });

  test("parsesTheKernelsListing", () => {
    expect(parse(`Num       RefCount Protocol Flags    Type St Inode Path
0000000000000000: 00000002 00000000 00010000 0001 01 22710 /run/user/1000/bus
0000000000000000: 00000002 00000000 00000000 0002 01 13090 /run/systemd/notify
0000000000000000: 00000003 00000000 00000000 0001 03 31204
0000000000000000: 00000002 00000000 00010000 0001 01 17020 @/tmp/.X11-unix/X0
0000000000000000: 00000002 00000000 00010000 0001 01 17021 relative.sock
0000000000000000: 00000002 00000000 00010000 0001 01 17022 /home/u/a folder/with space.sock
`)).toEqual(["/home/u/a folder/with space.sock", "/run/systemd/notify", "/run/user/1000/bus"]);
  });

  test("theRuntimeFolders", () => {
    expect(runtimeFolders()).toEqual(lstatSync("/var/run").isSymbolicLink() ? [RUN] : [RUN, "/var/run"]);
  });

  // Spec 197 (F-08 to F-11): a socket outside the folders a child's root is built from isn't there, whatever the host's listing says.

  // One the listing can't place, and one moved to another folder after binding, which it names where it was bound.
  test("relativeAndMovedSocketsAreNotConnectable", async () => {
    const s = await plain(), rel = dir(b.outside, "rel") + "/r.sock", from = dir(b.outside, "from"), to = dir(b.outside, "to");
    await serve(["rel:" + rel, `stream:${alias("o", b.outside)}/from/m.sock`]);
    renameSync(from + "/m.sock", to + "/m.sock");
    expect(await connected(s, [rel, to + "/m.sock"])).toEqual([]);
  });

  test("aSocketBoundAfterTheChildStartedIsNotConnectable", async () => {
    const s = await plain(), late = b.outside + "/late.sock";
    file(b.ws + "/retry.py", `import os, socket, time
open('started', 'w').close()
d, n = os.path.split('${late}')
end = time.time() + 15
while time.time() < end and not os.path.exists('bound'):
    time.sleep(0.05)
os.path.isdir(d) and os.chdir(d)
s = socket.socket(socket.AF_UNIX)
try:
    s.connect(n)
    print('OPEN')
except OSError:
    print('closed')
`);
    const child = output(s, `exec ${PYTHON} -I retry.py`);
    // Bound only once the child is running inside the sandbox, so the socket can't be in the listing it started with.
    await until("the child", () => existsSync(b.ws + "/started"), 25_000);
    await serve([`stream:${alias("o", b.outside)}/late.sock`]);
    file(b.ws + "/bound");
    expect(await child).toBe("closed\n");
  });

  test("aSocketBoundInAnotherNetworkNamespaceIsNotConnectable", async () => {
    const s = await plain();
    await serve([`stream:${alias("o", b.outside)}/ns.sock`], [...ELSEWHERE, "--unshare-net"]);
    expect(await connected(s, [b.outside + "/ns.sock"])).toEqual([]);
  });

  // A trusted project's tool file can't bring a host folder into a run's root, through an environment value or an argument that is one
  // absolute path; the model's field values can't either. The user's own may, which shows the socket is there to reach. No listing shows
  // it. (Which values are whose is asked in the build tools' tests.)
  test("aProjectsToolFileCantWidenTheRoot", async () => {
    const s = await plain(), sock = b.outside + "/ns.sock", env = { APP_DIR: b.outside };
    await serve([`stream:${alias("o", b.outside)}/ns.sock`], [...ELSEWHERE, "--unshare-net"]);
    expect(await connected(s, [sock], { env, grants: grants({ confined: { args: [], env: ["APP_DIR"] } }) })).toEqual([]);
    expect(await connected(s, [sock], { grants: grants({ confined: { args: [b.outside], env: [] } }) }, [b.outside])).toEqual([]);
    expect(await connected(s, [sock], { env })).toEqual([sock]);
    expect(await connected(s, [sock], {}, [b.outside])).toEqual([sock]);
  });

  // By a program that sees the folder at another path (another mount namespace, a bind mount).
  test("aSocketBoundThroughAnotherMountIsNotConnectable", async () => {
    const s = await plain(), mnt = dir(b.tmp, "mnt");
    await serve([`stream:${mnt}/m.sock`], [...ELSEWHERE, "--bind", b.outside, mnt]);
    expect(isSocket(b.outside + "/m.sock")).toBeTrue();
    expect(await connected(s, [b.outside + "/m.sock"])).toEqual([]);
  });

  // The real session bus, system bus, container engines and agents, wherever this machine has them.
  test("theMachinesOwnServiceSocketsAreNotConnectable", async () => {
    const run = `/run/user/${process.getuid!()}`;
    const known = [run + "/bus", "/run/dbus/system_bus_socket", "/var/run/dbus/system_bus_socket", "/var/run/docker.sock", "/run/docker.sock", "/run/containerd/containerd.sock",
      "/run/podman/podman.sock", run + "/podman/podman.sock", run + "/docker.sock", "/run/libvirt/libvirt-sock", run + "/libvirt/libvirt-sock", "/run/snapd.socket",
      "/run/snapd-snap.socket", "/run/systemd/private", "/run/systemd/notify", "/run/systemd/io.systemd.Manager", run + "/systemd/private", run + "/systemd/notify",
      run + "/gnupg/S.gpg-agent", run + "/gnupg/S.gpg-agent.ssh", run + "/openssh_agent", run + "/keyring/ssh", run + "/wayland-0", run + "/pulse/native", run + "/pipewire-0",
      "/run/polkit/agent-helper.socket", "/run/tailscale/tailscaled.sock", "/var/lib/incus/unix.socket", "/var/lib/lxd/unix.socket", "/var/snap/lxd/common/lxd/unix.socket",
      userHome() + "/.docker/run/docker.sock"].filter(isSocket);
    if (known.length > 0) expect(await connected(await plain(), known)).toEqual([]);
  });

  // Empty but for NixOS's system links and the resolver's file, so the next service there is gone too.
  test("runIsEmptyButForTheSystemLinks", async () => {
    const names = (await output(await plain(), "ls -A /run")).split("\n").filter(Boolean);
    expect(names.filter(n => !["current-system", "booted-system", "wrappers", "opengl-driver", "opengl-driver-32", "systemd"].includes(n))).toEqual([]);
  });

  test("aHostAbstractSocketIsOutOfReach", async () => {
    const name = "jharness-test-" + crypto.randomUUID(), s = await plain();
    await serve(["abstract:" + name]);
    expect(readFileSync("/proc/net/unix", "utf8")).toContain("@" + name);
    expect(await connected(s, ["@" + name])).toEqual([]);
  });

  // A scan of every socket a child can see (all of /, but /proc, /sys and /dev) finds none it can connect to but the proxy's.
  test("aScanFromInsideFindsOnlyTheProxySocket", async () => {
    const s = await plain(), sock = dir(b.tmp, "net") + "/proxy.sock", proxy = createServer(c => c.destroy());
    await new Promise<void>(done => proxy.listen(sock, done));
    try {
      const py = file(b.ws + "/scan.py", `import os, socket, stat
for root, dirs, files in os.walk('/', onerror=lambda e: None):
    if root in ('/proc', '/sys', '/dev'):
        dirs[:] = []
        continue
    for f in files + dirs:
        p = os.path.join(root, f)
        try:
            if not stat.S_ISSOCK(os.lstat(p).st_mode):
                continue
        except OSError:
            continue
        for ty in (socket.SOCK_STREAM, socket.SOCK_DGRAM, socket.SOCK_SEQPACKET):
            c = socket.socket(socket.AF_UNIX, ty)
            try:
                os.chdir(os.path.dirname(p))
                c.connect(os.path.basename(p))
                print('OPEN ' + p)
                break
            except OSError:
                pass
            finally:
                c.close()
print('DONE')
`);
      const argv = bubblewrapArgs(s.policy, b.ws, grants({ network: true }), new ProxyRoute(4321, sock, "jharness", "TOKEN"), { proc: procOf(s) });
      expect(await probe([...argv, "--", PYTHON, "-I", py], b.ws, 600_000)).toEqual({ exitCode: 0, output: `OPEN ${sock}\nDONE\n` });
    } finally { proxy.close(); }
  }, 620_000);
});
