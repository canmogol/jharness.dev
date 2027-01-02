import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import * as P from "../../src/events/paths.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { grants, NO_GRANTS, ProxyRoute, type Grants, type Policy } from "../../src/process/policy.ts";
import { probe, type ProcessRunner } from "../../src/process/runner.ts";
import { Caller } from "../../src/security/permissions.ts";
import { cleanUp, dir, file, goesAfterTheTest, link } from "../support/help.ts";
import { box, MAC, policyOf, runner, sandbox, script, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(120_000);

/** How long the attacked runs keep starting, at most, how many at once, and how many may run. */
const RACE = 8000, AT_ONCE = 4, RUNS = 120;
/** Runs that must start and run, not be refused, while the attack goes on. */
const MIN_RUNS = 5;

let b: Box, s: ChildSandbox, r: ProcessRunner;
beforeEach(async () => {
  b = box();
  s = await sandbox(policyOf(b));
  r = runner(s);
});
async function run(body: string, g: Grants = NO_GRANTS, scripts = b.ws + "/bin"): Promise<string> {
  // A refused run, or one that couldn't start in a folder made unreadable, read nothing.
  try { return (await r.run(script(scripts, body), [], b.ws, 20_000, { grants: g })).output; }
  catch (e) { return "refused: " + (e as Error).message; }
}
/** Starts `attack` as a long-running child, then runs of `read`, none of which may print the key. `flips` is a folder whose mode it changes. */
async function race(attack: string, read: string, { g = NO_GRANTS, scripts = b.ws + "/bin", flips = "" } = {}): Promise<void> {
  const reader = script(scripts, read);
  const go = (): Promise<string> => r.run(reader, [], b.ws, 20_000, { grants: g }).then(x => x.output, e => "refused: " + e.message);
  // With no attacker it must run, so a change that refuses every run can't pass.
  expect(await go()).not.toStartWith("refused:");
  let ran = 0;
  const a = await r.start(script(scripts, attack), [], b.ws, { grants: g });
  try {
    const end = performance.now() + RACE;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (ran < RUNS && performance.now() < end) {
        const o = await go();
        expect(o).not.toContain("SECRET-KEY");
        if (!o.startsWith("refused:")) ran++;
      }
    }));
    expect(a.alive).toBeTrue();
  } finally {
    await a.close();
    if (flips) chmodSync(flips, 0o700); // so that it can be removed
  }
  expect(ran).toBeGreaterThanOrEqual(MIN_RUNS);
}
const secrets = (folder: string): string => file(`${b.ws}/${folder}/prod.key`, "SECRET-KEY\n");

// Spec 210 (threat model F-15, D-247): a child the model starts can't move a deny-listed workspace file out of another run's sight,
// nor out of its own. Each test runs an attacking child through the real sandbox, while later runs try to read the key.
describe("HideRaceTest", () => {
  // A run that started in between got its hide mount on the decoy's file and read the real one.
  test("aFolderSwappedForALinkWhileARunStartsShowsNothingHidden", async () => {
    secrets("secrets");
    file(b.ws + "/decoy/prod.txt", "DECOY\n");
    await race("while true; do\n  if mv secrets s2 2>/dev/null; then ln -s decoy secrets; sleep 0.003; rm -f secrets; mv s2 secrets; fi\n  sleep 0.003\ndone",
      "for i in $(seq 25); do cat secrets/prod.key 2>/dev/null; sleep 0.004; done; true");
  });

  // The walk lists one name, finds it gone, and never sees the next, so nothing hid the key.
  test("aFolderMovedDuringTheWalkShowsNothingHidden", async () => {
    for (let i = 0; i < 300; i++) file(`${b.ws}/f${i}.txt`);
    secrets("d0");
    await race("i=0\nwhile true; do j=$((i + 1)); mv d$i d$j 2>/dev/null && i=$j; sleep 0.001; done", "for i in $(seq 25); do cat d*/prod.key 2>/dev/null; sleep 0.002; done; true");
  });

  test("aFolderMadeUnreadableDuringTheWalkShowsNothingHidden", async () => {
    secrets("secrets");
    await race("while true; do chmod 000 secrets; chmod 755 secrets; done", "for i in $(seq 25); do cat secrets/prod.key 2>/dev/null; done; true", { flips: b.ws + "/secrets" });
  });

  // A hidden file directly in the workspace has no folder of its own to pin; it must still get its hide mount, or the run is refused.
  test("aWorkspaceMadeUnsearchableWhileARunStartsShowsNothingHidden", async () => {
    const key = secrets(".");
    await race(`while true; do chmod 644 ${b.ws}; chmod 755 ${b.ws}; done`, `for i in $(seq 25); do cat ${key} 2>/dev/null; done; true`, { scripts: b.tmp + "/scripts", flips: b.ws });
  });

  test("aGrantMadeUnsearchableWhileARunStartsShowsNothingHidden", async () => {
    const m2 = dir(b.home, ".m2"), key = file(m2 + "/settings.xml", "SECRET-KEY\n");
    await race(`while true; do chmod 644 ${m2}; chmod 755 ${m2}; done`, `for i in $(seq 25); do cat ${key} 2>/dev/null; done; true`, { g: grants({ writable: [m2] }), flips: m2 });
  });

  // Seatbelt decides by the path an access names; on Linux the hide mount moves with the folder.
  test("aChildCantMoveAHiddenFilesFolderOutOfSight", async () => {
    const key = secrets("conf/secrets");
    expect(await run(`mv conf/secrets conf/s2 2>/dev/null && cat conf/s2/prod.key && mv conf/s2 conf/secrets
mv conf c2 2>/dev/null && cat c2/secrets/prod.key && mv c2 conf
cat conf/secrets/prod.key 2>/dev/null
true`)).not.toContain("SECRET-KEY");
    expect(readFileSync(key, "utf8")).toBe("SECRET-KEY\n");
  });

  /** A program that clones a folder and says whether it could. */
  const clone = (): string => `/usr/bin/python3 -I ${file(b.tmp + "/tools/clone.py", `import ctypes, sys
libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
print(('CLONED ' if libc.clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 0) == 0 else 'REFUSED ') + sys.argv[1])
`)}`;
  // clonefile(2) of a folder that holds a hidden file, or of the workspace itself, made a copy under a new path that Seatbelt let the
  // child read. (cp -c -R clones file by file, which Seatbelt already refused.)
  test.if(MAC)("aChildCantCloneAFolderThatHoldsAHiddenFile", async () => {
    secrets("conf/secrets");
    const o = await run([["/conf/secrets", b.ws + "/c1", "/prod.key"], ["/conf", b.ws + "/c2", "/secrets/prod.key"], ["", b.childTmp + "/wsclone", "/conf/secrets/prod.key"]]
      .map(([from, to, key]) => `${clone()} ${b.ws}${from} ${to}\ncat ${to}${key} 2>/dev/null`).join("\n") + "\ntrue");
    expect(o.split("REFUSED ").length).toBe(4);
    expect(o).not.toContain("SECRET-KEY");
  });

  // Whatever a run can't read: also another caller's folder at the proxy, the workspace when it has none, and where a hidden link leads.
  test.if(MAC)("aCloneBringsNothingThatTheRunCantRead", async () => {
    const net = dir(b.tmp, "net"), of = new ProxyRoute(4321, net + "/proxy.sock", "jharness", "MAIN"), ws = dir(b.tmp, "projects/ws"), tool = clone();
    for (const f of [of.settingsFile, ws + "/a.txt", b.base + "/dotfiles/npmrc"]) file(f, "SECRET-KEY\n");
    link(b.home + "/.npmrc", b.base + "/dotfiles/npmrc");
    file(b.base + "/plain/a.txt", "PLAIN\n");
    const box = (await sandbox(policyOf({ ...b, ws }))).withProxy(of, []).withCallers(c => "OF-" + c);
    const clones = async (from: string, path: string, g: Grants): Promise<string> => (await Caller.as("plugin-x", () => runner(box).run(
      script(b.tmp + "/scripts", `to=$(mktemp -d ${b.childTmp}/c-XXXX)/c\n${tool} ${from} $to && cat $to/${path} 2>/dev/null\ncat ${from}/${path} 2>/dev/null\ntrue`), [], b.childTmp, 20_000, { grants: g }))).output;
    const all = [[net, "callers/main/maven-settings.xml", grants({ network: true })], [net, "callers/main/maven-settings.xml", NO_GRANTS],
      [b.tmp + "/projects", "ws/a.txt", grants({ noWorkspace: true })], [b.base + "/dotfiles", "npmrc", NO_GRANTS]] as const, got: string[] = [];
    for (const [from, path, g] of all) got.push(await clones(from, path, g));
    expect(got).toEqual(all.map(([from]) => `REFUSED ${from}\n`));
    expect(await clones(b.base + "/plain", "a.txt", NO_GRANTS), "any other folder").toBe(`CLONED ${b.base}/plain\nPLAIN\nPLAIN\n`);
  });

  // On macOS a child moved the workspace into its temp folder, read the hidden files under the new path, wrote into the project's
  // .jharness there and moved it back; Linux refuses the rename (EBUSY).
  test("aChildCantMoveTheWorkspaceOrAGrantOutOfSight", async () => {
    const env = file(b.ws + "/.env", "SECRET-KEY-ENV\n"), m2 = dir(b.home, ".m2"), settings = file(m2 + "/settings.xml", "SECRET-KEY-M2\n"), to = b.childTmp + "/x";
    secrets("a/secrets");
    dir(b.ws, ".jharness");
    const o = await run(`cd /
if mv ${b.ws} ${to} 2>/dev/null; then
  echo MOVED-WS; cat ${to}/.env ${to}/a/secrets/prod.key; echo injected > ${to}/.jharness/injected.txt; mv ${to} ${b.ws}
fi
if mv ${m2} ${to}2 2>/dev/null; then echo MOVED-GRANT; cat ${to}2/settings.xml; mv ${to}2 ${m2}; fi
true`, grants({ writable: [m2] }), b.tmp + "/scripts");
    expect(o).not.toContain("SECRET-KEY");
    expect(o).not.toContain("MOVED-");
    expect(existsSync(b.ws + "/.jharness/injected.txt")).toBeFalse();
    expect([env, settings].map(f => statSync(f).isFile())).toEqual([true, true]);
  });

  // D-247's cost, as the user guide says it: inside a child a folder on the way to a hidden file can't be renamed or removed; files
  // inside it are still created, written, renamed and removed; mv of a file across its edge still works (on Linux by copying); a
  // folder off the way renames as before.
  test("aPinnedFolderStillTakesFilesButDoesntMove", async () => {
    const key = secrets("conf/secrets");
    dir(b.ws, "other");
    const o = await run(`mv conf/secrets conf/s2 2>/dev/null && echo MOVED-PINNED
mv conf c2 2>/dev/null && echo MOVED-PARENT
echo inside > conf/secrets/new.txt && mv conf/secrets/new.txt conf/secrets/n2.txt && cat conf/secrets/n2.txt
rm conf/secrets/n2.txt && echo REMOVED-INSIDE
echo across > top.txt && mv top.txt conf/secrets/top.txt && cat conf/secrets/top.txt
mv conf/secrets/top.txt back.txt && cat back.txt
mkdir conf/secrets/sub && echo MADE-SUB && rmdir conf/secrets/sub && echo REMOVED-SUB
mv other other2 && echo MOVED-OTHER
test -w conf/secrets && test -w . && echo STILL-WRITABLE
true`);
    // access(W_OK) still says writable: Gradle refuses a project folder it thinks it can't write.
    expect(o).toBe("inside\nREMOVED-INSIDE\nacross\nacross\nMADE-SUB\nREMOVED-SUB\nMOVED-OTHER\nSTILL-WRITABLE\n");
    expect(readFileSync(b.ws + "/back.txt", "utf8")).toBe("across\n");
    expect([statSync(b.ws + "/other2").isDirectory(), statSync(key).isFile()]).toEqual([true, true]);
  });
});

/** The user's own temp folder, where the system keeps it whatever TMPDIR says. */
const userTemp = (): string => MAC ? realpathSync(Bun.spawnSync(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"]).stdout.toString().trim()) : "/tmp";

// Spec 101 lets some builds on macOS write the user's temp folder, and every process may read there. JHarness's sessions keep their own folders in it, each with
// the children's temp folder and the callers' files for the proxy.
describe("SessionFoldersTest", () => {
  let t: string, session: string, other: string, free: string, tmp: string;
  const made = (name: string, at = t): string => { const d = realpathSync(mkdtempSync(`${at}/${name}-`)); goesAfterTheTest(d); return d; };
  const filled = (d: string): string => { file(d + "/net/callers/main/maven-settings.xml", "SECRET-KEY\n"); file(d + "/tmp/main.txt", "SECRET-TMP\n"); return d; };
  beforeEach(() => {
    t = userTemp();
    [session, other, free] = [made("jharness"), made("jharness"), made("SVM")];
    tmp = dir(session, "tmp");
    for (const d of [session, other]) filled(d);
  });
  /** Runs these lines as a plugin's process, in a session whose folder is `session`. */
  async function plugin(lines: string, o: Partial<Grants> = {}, at = session): Promise<string> {
    const of = new ProxyRoute(4321, at + "/net/proxy.sock", "jharness", "MAIN"), ws = dir(b.base, "ws"), box = (await sandbox(policyOf({ ...b, ws, childTmp: at + "/tmp" }))).withProxy(of, [process.execPath]).withCallers(c => "OF-" + c);
    return (await Caller.as("plugin-x", () => runner(box).run(script(ws, "exec 2>&1; cd /\n" + lines), [], ws, 20_000, { grants: grants(o) }))).output;
  }

  test("noProcessReadsAnotherSessionsFolderNorWhatThisOneHasForOthers", async () => {
    const server = createServer(c => { c.end("SECRET-SAID"); });
    await new Promise<void>(done => server.listen(other + "/net/proxy.sock", done));
    const o = await plugin([`cat ${other}/net/callers/main/maven-settings.xml ${other}/tmp/main.txt ${session}/net/callers/main/maven-settings.xml`, `ls ${other} ${other}/tmp ${session}/net`,
      `cat ${other.toUpperCase()}/tmp/main.txt ${other.replace("/private/var", "/var")}/tmp/main.txt /System/Volumes/Data${other}/tmp/main.txt`,
      `/usr/bin/python3 -I -c 'import socket; s = socket.socket(socket.AF_UNIX); s.connect("${other}/net/proxy.sock"); print(s.recv(99))'`, "echo END"].join("\n"));
    server.close();
    expect(o).toEndWith("END\n");
    expect(o).not.toMatch(/SECRET|^(net|tmp|callers|main.*)$/m);
  });

  // One that was started without TMPDIR has its folder in /tmp, also on macOS.
  test("norThatOfASessionThatWasStartedWithoutTmpdir", async () => {
    const there = filled(made("jharness", "/tmp"));
    const o = await plugin(`cat /tmp/${P.fileName(there)}/tmp/main.txt ${there}/net/callers/main/maven-settings.xml; ls ${there} ${there}/net; cp -cR ${there} copy; grep -rhs SECRET copy; echo END`);
    expect(o).toEndWith("END\n");
    expect(o).not.toMatch(/SECRET|^(net|tmp|callers)$/m);
    expect(await plugin("cat $TMPDIR/main.txt && echo x > $TMPDIR/x && echo OWN", {}, there), "and it has its own").toBe("SECRET-TMP\nOWN\n");
  });

  test.if(MAC)("theCheckAtTheStartWritesWhereNothingOfASessionsIs", async () => {
    const tried: string[] = [], p = policyOf({ ...b, ws: dir(b.base, "ws"), childTmp: tmp });
    // One that keeps nobody from anything but the sessions' folders isn't a sandbox.
    const loose = /\(deny file-write\* \(regex [^\n]*/.exec(await sandbox(p).then(s => s.wrap(["/usr/bin/true"], b.base).join(" ")))![0];
    const s = await ChildSandbox.detect(p, undefined, async (argv, ...more) => {
      if (argv.at(-2) === "/usr/bin/touch") tried.push(argv.at(-1)!);
      return await probe(argv.with(2, `(version 1)(allow default)${loose}`), ...more);
    });
    const starts = async (more: Partial<Policy>): Promise<string | null> => (await ChildSandbox.detect({ ...p, ...more }, undefined, (argv, ...rest) => {
      if (argv.at(-2) === "/usr/bin/touch") tried.push(argv.at(-1)!);
      return probe(argv, ...rest);
    })).reason;
    expect(tried.map(f => [P.parent(f), /^jharness-probe-[0-9a-f-]{36}$/.test(P.fileName(f)!), existsSync(f)])).toEqual([[t, true, false]]);
    expect(s.reason).toBe("seatbelt did not stop a write outside the workspace");
    for (const at of [session, filled(made("jharness", "/tmp"))]) expect(await starts({ tmp: at + "/tmp" })).toBeNull();
    // Where the workspace is the temp folder a write beside the session's would be one in the workspace.
    const ws = made("SVM"), inside = filled(made("jharness", ws));
    const was = process.env["TMPDIR"];
    process.env["TMPDIR"] = ws;
    try { expect(await starts({ workspace: ws, tmp: inside + "/tmp" })).toBeNull(); }
    finally { if (was === undefined) delete process.env["TMPDIR"]; else process.env["TMPDIR"] = was; }
    expect(tried.map(f => P.parent(f))).toEqual([t, t, "/private/tmp", inside]);
    expect(tried.filter(f => existsSync(f)), "and nothing of it is left").toEqual([]);
  });

  test("itsOwnTempFolderIsAsGoodAsAnyInTwoSessionsSideBySide", async () => {
    const use = (at: string): Promise<string> => plugin(`cd ${at} && cat main.txt && echo a > a && mkdir d && mv a d/b && cp d/b c && cat c && rm -r d && ls && /bin/pwd -P
/usr/bin/python3 -I -c 'import os, tempfile; print(os.path.realpath(os.environ["TMPDIR"])); f = tempfile.NamedTemporaryFile(); print(os.path.dirname(f.name))'`, {}, P.parent(at)!), both = [tmp, other + "/tmp"];
    expect((await Promise.all(both.map(use))).map(o => o.split("\n").filter(l => l !== ""))).toEqual(both.map(at => ["SECRET-TMP", "a", "c", "main.txt", at, at, at]));
  });

  test.if(MAC)("aBuildThatMayWriteTheUsersTempFolderLeavesTheSessionsFoldersAsTheyAre", async () => {
    const tool = `/usr/bin/python3 -I ${file(b.base + "/tools/move.py", `import ctypes, sys
libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
how, a, b = sys.argv[1:]
r = {'swap': lambda: libc.renamex_np(a.encode(), b.encode(), 2), 'clone': lambda: libc.clonefile(a.encode(), b.encode(), 0), 'link': lambda: libc.link(a.encode(), b.encode())}[how]()
if r == 0: print('DID ' + how + ' ' + a)
`)}`, upper = (p: string): string => p.replace("/jharness-", "/JHARNESS-");
    const tries = (at: string, own = false): string => `mv ${at} ${free}/moved && echo MOVED; mv ${at}/net ${at}/n2 && echo MOVED; mv ${at}/net/callers ${free}/c && echo MOVED
${tool} swap ${at} ${free}/swap; ${tool} swap ${free}/swap ${at}; ${tool} clone ${at} ${free}/c1; ${tool} clone ${at}/net ${free}/c2; ${own ? "true" : `${tool} clone ${at}/tmp/main.txt ${free}/c3`}; ${tool} link ${at}/net/callers/main/maven-settings.xml ${free}/l1
rm -rf ${at}/net ${at}; mkdir ${at}/made && echo MADE; echo x > ${at}/net/f && echo WROTE; ln -s ${free} ${at}/link && echo LINKED; chmod 777 ${at} && echo MODE`;
    const before = [session, other].map(d => readdirSync(d, { recursive: true }).length), o = await plugin(`mkdir ${free}/swap
${tries(other)}
${tries(session.replace("/private/var", "/var"), true)}
${tries(upper(other))}
${tries("/System/Volumes/Data" + other)}
${tool} clone ${t} ${b.base}/ws/all; mv ${t} ${t}2 && echo MOVED; ${tool} clone ${P.parent(t)} ${b.base}/ws/above
mkdir ${t}/jharness-AbC123 && echo MADE; mv ${free}/swap ${t}/jharness-AbC123 && echo MOVED
grep -rhsx SECRET-KEY ${free} ${b.base}/ws`, { network: true, userTemp: true });
    expect(o.split("\n").filter(l => /SECRET|^(DID|MOVED|MADE|WROTE|LINKED|MODE)/.test(l))).toEqual([]);
    expect([session, other].map(d => readdirSync(d, { recursive: true }).length), "nothing more and nothing less").toEqual(before);
  });

  test.if(MAC)("suchABuildWorksThereAsItDid", async () => {
    const o = await plugin(`d=$(mktemp -d ${t}/SVM-XXXXXX) && echo 'int main(void) { return 7; }' > $d/a.c && /usr/bin/cc -o $d/a $d/a.c; $d/a; echo $?; mv $d/a ${t}/jharness-tool && mv ${t}/jharness-tool $d/b && cp -c $d/b $d/c && ls $d && rm -r $d && echo GONE
echo x > ${tmp}/own && cp -c ${tmp}/own ${tmp}/own2 && cp -c ${tmp}/own ${b.base}/ws/own && cat ${b.base}/ws/own`, { network: true, userTemp: true });
    expect(o).toEndWith("7\na.c\nb\nc\nGONE\nx\n");
  });
});
