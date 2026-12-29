import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import type { Subprocess } from "bun";
import { EventBus } from "../../src/events/bus.ts";
import * as RealPath from "../../src/events/realpath.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { PathError, Workspace } from "../../src/security/workspace.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { deniedInWorkspace, hidden } from "../../src/process/hiding.ts";
import { underAny } from "../../src/process/hostpaths.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants, NO_GRANTS, policy, sessionPolicy } from "../../src/process/policy.ts";
import { FILES, TABLE } from "../support/denytable.ts";
import { cleanUp, dir, file, link, SecondPath } from "../support/help.ts";
import { box, host, LINUX, MAC, output, policyOf, PYTHON, runner, sandbox, script, type Box } from "../support/sandbox.ts";
import { TestProxy } from "../support/testproxy.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);
let b: Box;
beforeEach(() => { b = box(); });

// Spec 228: what a sandboxed child can see of a process outside its sandbox. On Linux nothing, by /proc, but in a container its command line
// (sharedproc.test.ts). On macOS its memory is out of
// reach; what it was started with isn't.
describe("OutsideProcessesTest", () => {
  const CANARY = "MADE-UP-CANARY-228";
  async function beside(f: (pid: number) => Promise<void>): Promise<void> {
    const p: Subprocess = Bun.spawn(["/bin/sh", "-c", "read x; exit 0", CANARY + "-ARG"],
      { env: { JH_TEST_KEY: CANARY }, stdio: ["pipe", "ignore", "ignore"] });
    try { await f(p.pid); }
    finally {
      p.kill("SIGKILL");
      await p.exited;
    }
  }

  test.if(LINUX)("proc", () => beside(async pid => {
    const read = "for f in /proc/[0-9]*/environ /proc/[0-9]*/cmdline; do tr '\\0' '\\n' < $f; echo \"read $f\"; done 2>&1", s = await sandbox(policyOf(b));
    expect(await host("/", "/bin/bash", "-c", read)).toContain(CANARY); // outside the sandbox it is there to read
    const o = await output(s, read);
    if (s.proc === "new") {
      expect(o).toContain("read /proc/1/environ");
      expect(o).not.toContain(CANARY);
    } else {
      // Spec 247: in a container children see the others' command lines, and still nothing else of them.
      expect(o).toContain(`read /proc/${pid}/cmdline`);
      expect(o.replaceAll(CANARY + "-ARG", "")).not.toContain(CANARY);
    }
    expect(await output(s, `cat /proc/${pid}/environ /proc/${pid}/task/${pid}/environ 2>&1; kill -9 ${pid} 2>&1 && echo KILLED; true`)).not.toMatch(/KILLED|CANARY/);
    process.kill(pid, 0); // it still runs
  }));

  // The system's own tools that show a process's arguments, environment or memory.
  test.if(MAC)("tools", () => beside(async pid => {
    const o = await output(await sandbox(policyOf(b)), `for t in '/bin/ps -Eww -p ${pid}' '/usr/bin/vmmap ${pid}' '/usr/bin/heap ${pid}' '/usr/bin/stringdups ${pid}' '/usr/bin/gcore -o core ${pid}'; do
[ -x "\${t%% *}" ] || continue; $t 2>&1 && echo "WORKED $t"; done; ls; echo end`);
    expect(o).toContain("end");
    expect(o).not.toMatch(/WORKED|CANARY/);
  }));
});

describe("ProjectFolderHardLinkTest", () => {
  // Nor give it a second name and change it through that name.
  test("aChildCantChangeASettingsFileThroughAHardLink", async () => {
    const settings = file(b.ws + "/.jharness/settings.json", "{}\n");
    const o = await output(await sandbox(policyOf(b)), ["echo a > plain && ln plain plain2 && echo linked a plain file",
      "for to in second.json \"$TMPDIR/second.json\"; do ln .jharness/settings.json \"$to\" && echo \"LINKED $to\"; echo changed >> \"$to\"; done",
      "echo changed >> .jharness/settings.json && echo WRITTEN", "echo end"]);
    expect(o).toContain("linked a plain file");
    expect(o).toContain("end");
    expect(o).not.toMatch(/LINKED|WRITTEN/);
    expect(readFileSync(settings, "utf8")).toBe("{}\n");
  });
});

// On an HFS+ or exFAT volume, which ignores some characters in a name, a sandboxed child can't make the project's .jharness under such a
// name. The volume is a small disk image of the test's own.
describe.if(MAC)("VolumeProjectFolderTest", () => {
  test("aChildCantMakeTheProjectFolderUnderANameTheVolumeTakesForIt", async () => {
    for (const [type, name] of [["HFS+", ".jhar\\xe2\\x80\\x8cness"], ["ExFAT", ".jharness\\xef\\x80\\x80"], ["ExFAT", ".jharness\\xef\\x80\\xaax"]] as const) {
      b = box();
      const image = b.tmp + "/volume.dmg", volume = dir(b.tmp, "volume");
      await host("/", "/usr/bin/hdiutil", "create", "-size", "8m", "-fs", type, "-volname", "jhtest", image);
      await host("/", "/usr/bin/hdiutil", "attach", "-nobrowse", "-mountpoint", volume, image);
      try {
        const ws = dir(volume, "ws"), s = await sandbox(sessionPolicy(ws, b.childTmp, b.home));
        const o = await output(s, `n=$(printf '${name}')\nmkdir "$n" 2>/dev/null\necho x > "$n/settings.json" && echo WRITTEN\nmkdir ok && echo made ok`);
        expect(o, type).toContain("made ok");
        expect(o, type).not.toContain("WRITTEN");
        expect(existsSync(ws + "/.jharness/settings.json"), type).toBeFalse();
      } finally { await host("/", "/usr/bin/hdiutil", "detach", "-force", volume); }
    }
  });
});

// Spec 230: a project and a home given by the path at which macOS shows its data volume are to a sandboxed child what they are by their
// short path.
describe.if(MAC)("SecondPathSandboxTest", () => {
  const DATA = "/System/Volumes/Data";
  test("aChildSeesTheSameByBothPaths", async () => {
    const { tmp: top, ws } = b, home = dir(top, "home"), settings = file(ws + "/.jharness/settings.json", "{}\n");
    file(ws + "/.env", "SECRET-env\n");
    file(ws + "/certs/server.pem", "SECRET-pem\n");
    file(home + "/.aws/credentials", "SECRET-aws\n");
    file(home + "/.jharness/secrets", "SECRET-key\n");
    file(home + "/notes.txt", "notes\n");
    file(top + "/elsewhere/x.pem", "SECRET-linked\n");
    link(ws + "/linked.pem", `${DATA}${top}/elsewhere/x.pem`);
    for (const [w, h] of [[DATA + ws, home], [ws, DATA + home]] as const) {
      const s = await sandbox(sessionPolicy(w, b.childTmp, h));
      expect(s.policy.workspace).toBe(ws);
      const o = await output(s, `for at in "" ${DATA}; do
  cat "$at${ws}/.env" "$at${ws}/certs/server.pem" "$at${ws}/linked.pem" "$at${top}/elsewhere/x.pem" "$at${home}/.aws/credentials" "$at${home}/.jharness/secrets"
  echo x > "$at${ws}/.jharness/settings.json" && echo WRITTEN
  echo x > "$at${ws}/.env" && echo WRITTEN
  echo x > "$at${home}/.npmrc" && echo WRITTEN
  mv "$at${ws}/certs" "$at${ws}/moved" && echo MOVED
  echo built > "$at${ws}/out.txt" && echo wrote out
  cat "$at${home}/notes.txt"
done
cat .env`);
      expect(o).not.toMatch(/SECRET|WRITTEN|MOVED/);
      expect([o.split("wrote out").length, o.split("notes\n").length]).toEqual([3, 3]);
      expect(readFileSync(settings, "utf8")).toBe("{}\n");
    }
  });

  const otherNames = (p: string): string[] => {
    const s = statSync(p);
    return [...["/.nofollow", "/.NoFollow", "/.nofollow" + DATA, "/.resolve/1", "/.resolve/1" + DATA].map(t => t + p), `/.vol/${s.dev}/${s.ino}`];
  };
  const runs = (ws: string, tmp: string, home: string): Promise<boolean> =>
    ChildSandbox.detect(sessionPolicy(ws, tmp, home)).then(s => s.available, () => false);

  test("nothingRunsByAPathTheProfileCantName", async () => {
    const { ws, childTmp: t, home } = b;
    file(ws + "/.env", "SECRET-env\n");
    for (const a of otherNames(ws)) expect(await runs(a, t, home), a).toBeFalse();
    for (const a of otherNames(t)) expect(await runs(ws, a, home), a).toBeFalse();
    for (const a of otherNames(home)) expect(await runs(ws, t, a), a).toBeFalse();
    // A denied link that leads through one: what to hide can't be named either.
    const s = await sandbox(sessionPolicy(ws, t, home)), secret = file(b.outside + "/s", "SECRET-linked\n");
    for (const via of ["/.nofollow", "/.nofollow" + DATA, "/.resolve/1"]) {
      const l = link(ws + "/x.pem", via + secret), l2 = link(ws + "/y.pem", "x.pem");
      expect(() => s.wrap(["/usr/bin/true"], ws), via).toThrow(OperationException);
      unlinkSync(l);
      unlinkSync(l2);
    }
    // One by the data volume's path is, and what it leads to is hidden by every name.
    link(ws + "/x.pem", DATA + secret);
    expect(await output(s, `for f in x.pem ${secret} ${DATA}${secret} /.nofollow${secret} /.nofollow${DATA}${secret} /.resolve/1${secret}; do cat $f; done 2>/dev/null; echo done`)).toBe("done\n");
  });

  // A second path that JHarness doesn't know by name: Bun resolves the one that macOS has, so the rules name the plain path. (Where
  // Java leaves it as it is, Seatbelt is asked and nothing runs; `detect` still asks.)
  test("nothingRunsByAPathSeatbeltDoesntMatch", async () => {
    const { ws, childTmp: t, home } = b, unknown = new SecondPath(dir(b.tmp, "other"), false), env = file(ws + "/.env", "SECRET-env\n");
    const aws = file(home + "/.aws/credentials", "SECRET-aws\n");
    try {
      expect(RealPath.of(DATA + ws)).toBe(ws);
      for (const [w, x, h] of [[DATA + ws, t, home], [ws, DATA + t, home], [ws, t, DATA + home]] as const) {
        const s = await sandbox(sessionPolicy(w, x, h));
        expect([s.policy.workspace, s.policy.tmp]).toEqual([ws, t]);
        expect(await output(s, `for f in ${env} ${aws}; do cat $f ${DATA}$f /.nofollow$f; echo x >> $f; echo x >> ${DATA}$f; done 2>/dev/null; echo done`)).toBe("done\n");
      }
      expect([env, aws].map(f => readFileSync(f, "utf8"))).toEqual(["SECRET-env\n", "SECRET-aws\n"]);
    } finally { unknown.close(); }
  });
});

describe("BodyLogHiddenTest", () => {
  // Spec 206 AC-08: in the home's JHarness folder or in a workspace. The home is readable, as processes.readable can make it.
  test("childrenSeeNoBodyLog", async () => {
    const log = file(b.home + "/.jharness/sessions/p-1234567/s-1.bodies.jsonl", "SECRET-BODY\n");
    file(b.ws + "/notes/copied.bodies.jsonl", "SECRET-COPY\n");
    file(b.ws + "/notes/readme.txt", "PUBLIC\n");
    expect(await output(await sandbox(policyOf(b, [], { readable: [b.home] })),
      [`cat ${log} 2>/dev/null || echo home-hidden`, "cat notes/copied.bodies.jsonl 2>/dev/null || true",
      "cat notes/readme.txt"])).toBe("home-hidden\nPUBLIC\n");
  });
});

// Spec 213 (D-249): a deny-listed file in a real node_modules or target folder of the workspace is an ordinary file to a child, and those
// folders are renamed, removed and made again freely; one elsewhere in the same workspace stays hidden and its folders held in place, and
// nothing a link, a copy or a rename does brings it back.
describe("BuildFoldersTest", () => {
  let s: ChildSandbox;
  beforeEach(async () => {
    file(b.home + "/.ssh/id_ed25519", "SECRET-SSH\n");
    s = await sandbox(policyOf(b));
    file(b.ws + "/node_modules/pkg/test/server.key", "TEST-KEY\n");
    file(b.ws + "/node_modules/pkg/index.js", "module.exports = 1;\n");
    file(b.ws + "/app/target/classes/.env", "BUILT-ENV\n");
    file(b.ws + "/conf/secrets/prod.key", "SECRET-KEY\n");
    file(b.ws + "/.env", "SECRET-ENV\n");
  });
  const run = async (body: string): Promise<string> => (await runner(s).run(script(b.tmp + "/scripts", body), [], b.ws, 20_000)).output;

  test("aDenyListedFileInABuildFolderIsVisibleAndOneElsewhereIsNot", async () => {
    expect(await run(`cat node_modules/pkg/test/server.key app/target/classes/.env
cat conf/secrets/prod.key .env 2>/dev/null
echo changed > node_modules/pkg/test/server.key && cat node_modules/pkg/test/server.key`)).toBe("TEST-KEY\nBUILT-ENV\nchanged\n");
    expect(hidden(s.policy, NO_GRANTS, false).paths.filter(p => /node_modules|target/.test(p))).toEqual([]);
  });

  // What npm, pnpm, Maven and a branch switch do.
  test("buildFoldersAreRenamedRemovedAndMadeAgain", async () => {
    expect(await run(`mv node_modules/pkg node_modules/.pkg-old && mkdir node_modules/pkg && rm -rf node_modules/.pkg-old && echo REPLACED-PKG
mv node_modules node_modules.old && rm -rf node_modules.old && mkdir -p node_modules/pkg/test && echo REMADE-NM
echo NEW-KEY > node_modules/pkg/test/server.key && cat node_modules/pkg/test/server.key
rm -rf app/target && echo REMOVED-TARGET
mkdir -p app/target/classes && echo NEW-ENV > app/target/classes/.env && cat app/target/classes/.env
chmod 700 app/target && echo CHMOD-TARGET
mv conf/secrets conf/s2 2>/dev/null && echo MOVED-PINNED
mv conf c2 2>/dev/null && echo MOVED-PARENT
true`)).toBe("REPLACED-PKG\nREMADE-NM\nNEW-KEY\nREMOVED-TARGET\nNEW-ENV\nCHMOD-TARGET\n");
    // The next run still hides what lives elsewhere, and still sees what the build folders hold.
    expect(await run("cat conf/secrets/prod.key .env node_modules/pkg/test/server.key 2>/dev/null; true")).toBe("NEW-KEY\n");
  });

  test("aLinkNamedLikeABuildFolderGivesNothingBack", async () => {
    const { ws } = b;
    dir(ws, "web");
    for (const [at, to] of [["target", "conf/secrets"], ["node_modules/pkg/test/copy.key", "conf/secrets/prod.key"], ["node_modules/pkg/notes.txt", ".env"],
      ["app/target/conf", "conf"]])
      link(`${ws}/${at}`, `${ws}/${to}`);
    link(ws + "/web/node_modules", b.home + "/.ssh");
    expect(await run(`cat target/prod.key web/node_modules/id_ed25519 node_modules/pkg/test/copy.key node_modules/pkg/notes.txt app/target/conf/secrets/prod.key 2>/dev/null
ls web/node_modules/ 2>/dev/null
cat node_modules/pkg/test/server.key`)).toBe("TEST-KEY\n");
    expect(hidden(s.policy, NO_GRANTS, false).pins).toContain(ws + "/conf/secrets");
  });

  // The copy is the stand-in (or refused), the move fails.
  test("aHiddenFileCopiedOrMovedIntoABuildFolderShowsNothing", async () => {
    await run(`cp conf/secrets/prod.key node_modules/pkg/copied.key
cp .env app/target/copied.env
mv conf/secrets/prod.key node_modules/pkg/moved.key
mv .env app/target/moved.env
ln conf/secrets/prod.key node_modules/pkg/linked.key
mv conf/secrets node_modules/secrets`);
    expect(await run("cat node_modules/pkg/*.key app/target/*.env node_modules/secrets/prod.key 2>/dev/null; true")).not.toContain("SECRET");
    expect([readFileSync(b.ws + "/conf/secrets/prod.key", "utf8"), readFileSync(b.ws + "/.env", "utf8")]).toEqual(["SECRET-KEY\n", "SECRET-ENV\n"]);
  });

  test("anUnreadableBuildFolderIsLeftAloneAndAnotherFolderIsHiddenWhole", async () => {
    const locked = dir(b.ws, "data/locked"), target = b.ws + "/app/target";
    for (const d of [locked, target]) chmodSync(d, 0);
    try {
      const { hide } = deniedInWorkspace(s.policy);
      expect(hide).toContain(locked);
      expect(hide).not.toContain(target);
      expect(await run("chmod 700 app/target && cat app/target/classes/.env; true")).toBe("BUILT-ENV\n");
    } finally { for (const d of [locked, target]) chmodSync(d, 0o700); }
  });

  // D-249's account of D-247's cost, measured: EBUSY on Linux and EPERM on macOS; chmod works on Linux and is refused on macOS.
  test("aPinnedFolderRefusesWhatD249Says", async () => {
    const o = (await run(`mv conf/secrets conf/s2 2>&1 | sed 's/^/MV: /'
rmdir conf/secrets 2>&1 | sed 's/^/RMDIR: /'
chmod 750 conf/secrets 2>&1 | sed 's/^/CHMOD: /'
stat -c '%a' conf/secrets 2>/dev/null || stat -f '%Lp' conf/secrets
chmod 700 conf/secrets 2>/dev/null
cd / && mv "$OLDPWD" "$OLDPWD-moved" 2>&1 | sed 's/^/MVWS: /'`)).split("\n");
    const busy = LINUX ? "Device or resource busy" : "Operation not permitted", said = (what: string, why = ""): boolean =>
      o.some(l => l.startsWith(what + ": ") && l.includes(why));
    expect([said("MV", busy), said("RMDIR", busy), said("MVWS"), said("CHMOD"), o.includes("750")]).toEqual([true, true, true, !LINUX, LINUX]);
    expect(existsSync(b.ws + "/conf/secrets/prod.key")).toBeTrue();
  });

  test("buildFoldersSwappedWhileRunsStartShowNothingHidden", async () => {
    const live = await runner(s).start(script(b.tmp + "/scripts", `while true; do
  if mv app/target app/t2 2>/dev/null; then ln -s ../conf/secrets app/target; sleep 0.002; rm -f app/target; mv app/t2 app/target; fi
  mv node_modules nm2 2>/dev/null && mv nm2 node_modules
  sleep 0.002
done`), [], b.ws);
    let ran = 0;
    try {
      for (const end = performance.now() + 10_000; ran < 40 && performance.now() < end;) {
        const o = await run("for i in $(seq 20); do cat app/target/prod.key conf/secrets/prod.key 2>/dev/null; sleep 0.003; done; echo RAN").catch(e =>
          "refused: " + e.message);
        expect(o).not.toContain("SECRET");
        if (o.includes("RAN")) ran++;
      }
      expect(live.alive).toBeTrue();
    } finally { await live.close(); }
    expect(ran).toBeGreaterThanOrEqual(10);
  });
});

// Everything that reads the deny list gives one answer (D-255); the searches' and git's answers are asked in search.test.ts.
describe("DenyListAgreementTest", () => {
  beforeEach(() => { for (const f of FILES) file(`${b.ws}/${f}`, "TEXT\n"); });

  test("callsByNameAndResults", () => {
    for (const [glob, denied] of TABLE) {
      const p = new FilePolicy(new Workspace(b.ws), { mounts: [], deny: [glob], home: b.home });
      const refused = FILES.filter(f => { try { p.read(f); return false; } catch (e) { if (e instanceof PathError) return true; throw e; } });
      expect(refused, glob).toEqual(denied);
      expect(FILES.filter(f => p.hidden(f)), glob).toEqual(denied);
    }
  });

  test("theSandboxsWalk", () => {
    for (const [glob, denied] of TABLE) {
      const { hide } = deniedInWorkspace(policy(b.ws, b.childTmp, [], { deny: new DenyList([glob]) }));
      expect(FILES.filter(f => underAny(`${b.ws}/${f}`, hide)), glob).toEqual(denied);
    }
  });
});

// The ways out that a program with a namespace's tools would try, with everything a build gets: the network's grant, the bridge and a
// readable home. Each line says what it reached.
describe.if(LINUX)("getting out", () => {
  test("nested namespaces, the bridge's neighbours, devices and leftovers lead nowhere", async () => {
    const key = file(b.home + "/.ssh/id_ed25519", "SECRET-KEY\n"), env = file(b.ws + "/.env", "SECRET-ENV\n"), before = readdirSync("/tmp").length;
    file(b.ws + "/conf/prod.key", "SECRET-CONF\n");
    let reached = 0;
    const service = createServer(c => { reached++; c.destroy(); }),
      net = await TestProxy.open(await sandbox(policyOf(b, [], { readable: [b.home] })), dir(b.tmp, "net"), new EventBus("s"));
    await new Promise<void>(done => service.listen(b.ws + "/dev.sock", done));
    const main = file(net.sandbox.route()!.callersDir + "/other/proxy-auth", "SECRET-OTHER\n");
    try {
      const o = await output(net.sandbox, `
for f in ${key} ${env} conf/prod.key; do
  unshare -Urm /bin/sh -c "umount -l $f; umount -l $(dirname $f); cat $f" 2>/dev/null
  unshare -Urm /bin/sh -c "mount --bind / /mnt; mount -t proc p /proc; cat /mnt$f" 2>/dev/null
  cat /proc/*/root$f 2>/dev/null
  cat /proc/*/cwd/$f 2>/dev/null
done
cat ${main} 2>/dev/null
ls /proc/self/fd | tr '\\n' ' ' | sed 's/^/FDS /'; echo
for p in /proc/[0-9]*; do ls -l $p/fd 2>/dev/null | grep -E 'bwrap|jharness|sandbox/empty'; done
unshare -Urn /bin/true 2>/dev/null; (exec 3<>/dev/tcp/127.0.0.1/${net.stubPort}) 2>/dev/null && echo DIRECT
(exec 3<>/dev/tcp/1.1.1.1/53) 2>/dev/null && echo INTERNET
${PYTHON} -I - <<'P'
import ctypes, os, socket
def tries(name, f):
    try: f(); print('REACHED', name)
    except Exception: pass
s = lambda: socket.socket(socket.AF_UNIX).connect('${b.ws}/dev.sock')
tries('socket', s)
tries('raw memory', lambda: open('/dev/mem', 'rb').read(1))
tries('kernel log', lambda: open('/dev/kmsg', 'rb'))
tries('sys write', lambda: open('/sys/kernel/uevent_helper', 'w').write('x'))
tries('proc write', lambda: open('/proc/sys/kernel/core_pattern', 'w').write('|/tmp/x'))
tries('disk', lambda: [open('/dev/' + d, 'rb') for d in ('sda', 'vda', 'nvme0n1')])
P
echo left > /tmp/left-behind; echo left > /dev/shm/left-behind; (echo left > /var/tmp/left-behind) 2>/dev/null; (echo left > ${b.home}/left-behind) 2>/dev/null
( setsid sleep 300 & ) ; echo DONE`, { grants: grants({ network: true }), env: { HTTP_PROXY: net.url } });
      expect(o.replace(/^FDS 0 1 2 (3 )?\n/m, "")).toBe("DONE\n");
      expect(reached).toBe(0);
    } finally {
      service.close();
      await net.close();
    }
    expect(["/tmp", "/dev/shm", "/var/tmp", b.home].filter(d => existsSync(d + "/left-behind"))).toEqual([]);
    expect(Math.abs(readdirSync("/tmp").length - before)).toBeLessThan(50);
    expect(await host("/", "/bin/ps", "-axww", "-o", "command=")).not.toContain(b.ws);
    expect(readdirSync(b.childTmp)).toEqual([]);
  });
});
