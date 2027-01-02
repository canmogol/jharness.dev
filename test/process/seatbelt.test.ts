import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants, NO_GRANTS, policy, ProxyRoute } from "../../src/process/policy.ts";
import { keychains, MACH_ALLOWED, quote, seatbeltProfile } from "../../src/process/seatbelt.ts";
import { realpathSync } from "node:fs";
import * as SessionTemp from "../../src/agent/sessiontemp.ts";
import { tempFolder } from "../../src/events/files.ts";
import * as RealPath from "../../src/events/realpath.ts";
import { cleanUp, dir, file, link } from "../support/help.ts";
import { box, MAC, output, policyOf, PYTHON, sandbox } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

/** User services a child has no use for: each acts for the user outside the sandbox. */
const OUTSIDE = ["com.apple.coreservices.launchservicesd", "com.apple.coreservices.appleevents", "com.apple.pasteboard.1", "com.apple.windowserver.active",
  "com.apple.SecurityServer", "com.apple.lsd.modifydb"];
const LOOKUP = `import ctypes, sys
libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
bp = ctypes.c_uint.in_dll(libc, 'bootstrap_port')
for name in sys.argv[1:]:
    port = ctypes.c_uint(0)
    kr = libc.bootstrap_look_up(bp, name.encode(), ctypes.byref(port))
    print(('FOUND ' if kr == 0 else 'refused %d ' % kr) + name)
`;

// With every lookup allowed, a child could ask any user service to act for it.
describe("MachServicesTest", () => {
  test("theProfileAllowsOnlyTheListedLookups", () => {
    const p = seatbeltProfile(policyOf(box()));
    expect(p).not.toContain("(allow mach-lookup)");
    expect(p.split("(allow mach-lookup").length).toBe(2);
    for (const n of MACH_ALLOWED) expect(p).toContain(`(global-name "${n}")`);
    for (const n of OUTSIDE) expect(MACH_ALLOWED).not.toContain(n as typeof MACH_ALLOWED[number]);
  });

  // The child asks launchd for each name with bootstrap_look_up, which asks the service for nothing.
  test.if(MAC)("aChildLooksUpOnlyTheListedServices", async () => {
    const b = box(), py = file(b.ws + "/lookup.py", LOOKUP), names = [...OUTSIDE, "com.apple.cfprefsd.agent", "com.apple.system.opendirectoryd.libinfo"];
    const o = (await output(await sandbox(policyOf(b)), `exec ${PYTHON} -I ${py} ${names.join(" ")}`)).split("\n");
    for (const n of OUTSIDE) expect(o.find(l => l.endsWith(" " + n))).toStartWith("refused ");
    expect(o).toContain("FOUND com.apple.cfprefsd.agent"); // a listed service stays reachable
    expect(o).toContain("FOUND com.apple.system.opendirectoryd.libinfo");
  });
});

/**
 * What macOS would answer by a profile: the last rule that names the operation and the path decides, a rule that names no path is for all of them, and what no
 * rule names is refused. Only a clone isn't, as far as the run may read and write.
 */
function judge(profile: string): (operation: string, path: string) => boolean {
  const rules = profile.split("\n").map(l => /^\((allow|deny) ((?:[a-z-]+\*?(?: |(?=\))))+)(.*)\)$/.exec(l)).filter(m => m !== null)
    .map(([, answer, operations, names]) => ({ answer: answer === "allow", operations: operations!.trim().split(" "),
      names: Array.from(names!.matchAll(/\((subpath|literal) "((?:[^"\\]|\\.)*)"\)|\(regex #"(.*?)"\)|\(.*?"\)/g),
        m => ({ kind: m[1], path: m[2]?.replace(/\\(.)/g, "$1"), like: m[3] === undefined ? null : new RegExp(m[3]) })) }));
  return (operation, path) => rules.findLast(r => r.operations.some(o => o.endsWith("*") ? operation.startsWith(o.slice(0, -1)) : o === operation)
    && (r.names.length === 0 || r.names.some(n => n.like?.test(path) || n.path === path || n.kind === "subpath" && path.startsWith(n.path + "/"))))?.answer ?? operation === "file-clone";
}
const READ = "file-read-data", WRITE = "file-write-data", MOVE = "file-write-unlink", CLONE = "file-clone";

describe("what a run may do on macOS", () => {
  test("with nothing hidden it reads all, and writes, moves and clones in its workspace and temp folder only", () => {
    const b = box(), may = judge(seatbeltProfile(policy(b.ws, b.childTmp, [])));
    for (const f of [b.ws + "/src/a.ts", b.childTmp + "/a"]) for (const op of [READ, WRITE, MOVE, CLONE]) expect(may(op, f), `${op} ${f}`).toBe(true);
    for (const f of ["/etc/hosts", b.home + "/a.txt"]) expect([READ, WRITE, MOVE].map(op => may(op, f)), f).toEqual([true, false, false]);
    for (const f of [b.ws, b.childTmp]) expect([may(WRITE, f), may(MOVE, f)], "the folder itself stays where it is").toEqual([true, false]);
    for (const f of [b.ws + "/.jharness/settings.json", b.ws + "/.jharness"]) expect([may(READ, f), may(WRITE, f), may(MOVE, f)], f).toEqual([true, false, false]);
    expect([READ, WRITE, CLONE].map(op => may(op, keychains() + "/login.keychain-db")), "the keychain").toEqual([false, false, false]);
  });

  test("what is hidden is neither read, written nor cloned, by its own path, where its link leads, or with a folder above it", () => {
    const b = box(), key = file(b.ws + "/conf/secrets/prod.key"), real = file(b.base + "/dotfiles/npmrc");
    link(b.home + "/.npmrc", real);
    dir(b.home, ".ssh");
    const may = judge(seatbeltProfile(policyOf(b, ["*.key"])));
    for (const f of [key, real, b.home + "/.npmrc", b.home + "/.ssh/id_ed25519"]) for (const op of [READ, WRITE, CLONE]) expect(may(op, f), `${op} ${f}`).toBe(false);
    for (const d of [b.ws + "/conf/secrets", b.ws + "/conf", b.ws, b.home, b.base, b.base + "/dotfiles", "/"]) expect([may(READ, d), may(CLONE, d)], d).toEqual([true, false]);
    for (const d of [b.ws + "/conf/secrets", b.ws + "/conf"]) expect([may(WRITE, d), may(MOVE, d), may(MOVE, d + "/b.txt")], d).toEqual([true, false, true]);
    for (const d of [b.ws + "/src", b.home + "/plain"]) expect(may(CLONE, d), d).toBe(true);
  });

  test("another caller's folder at the proxy stays shut, and its own is open only with the network", () => {
    const b = box(), net = dir(b.tmp, "net"), route = new ProxyRoute(4321, net + "/proxy.sock", "jharness", "x", "plugin-x"), own = route.callerDir + "/maven-settings.xml";
    for (const network of [true, false]) {
      const may = judge(seatbeltProfile(policy(b.ws, b.childTmp, []), grants({ network }), route));
      expect([READ, WRITE].map(op => may(op, own)), `network ${network}`).toEqual([network, false]);
      for (const f of [route.callersDir, route.callersDir + "/main/maven-settings.xml"]) expect([READ, WRITE, CLONE].map(op => may(op, f)), f).toEqual([false, false, false]);
      for (const d of [net, b.tmp]) expect(may(CLONE, d), d).toBe(false);
    }
  });

  test("of the sessions' folders in a temp folder it has its own temp folder and what it may write, and nothing else, whether or not it may write the rest there", () => {
    const b = box(), t = dir(b.base, "T+x.y"), session = t + "/jharness-Ab1zZ9", tmp = dir(session, "tmp"), grant = dir(session, "grant"), net = dir(session, "net"), route = new ProxyRoute(4321, net + "/proxy.sock", "jharness", "x", "plugin-x");
    for (const at of [t, realpathSync(tempFolder()), realpathSync("/tmp")]) for (const wide of [true, false]) for (const network of [true, false]) {
      const g = grants({ userTemp: wide, network, writable: [grant] }), may = judge(seatbeltProfile(policy(b.ws, tmp, []), g, route, { userTemp: wide ? t : null, hostTemp: t }));
      for (const f of [tmp + "/a", grant + "/a", b.ws + "/a"]) for (const op of [READ, WRITE, MOVE, CLONE]) expect(may(op, f), `${op} ${f}`).toBe(true);
      for (const f of [session + "/new", net + "/callers/main/x", at + "/jharness-other1", at + "/jharness-other1/tmp/a"]) for (const op of [READ, WRITE, MOVE, CLONE]) expect(may(op, f), `${op} ${f}`).toBe(false);
      for (const op of [WRITE, MOVE, CLONE]) for (const f of [session, net]) expect(may(op, f), `${op} ${f}`).toBe(false);
      expect([may("file-read-metadata", session), may("file-read-metadata", net), may(READ, session), may(READ, net)], "it is there, and what is in it isn't told").toEqual([true, true, false, false]);
      expect([may(READ, route.callerDir + "/maven-settings.xml"), may(WRITE, route.callerDir + "/maven-settings.xml")]).toEqual([network, false]);
      // Anybody else's there, also what has such a name and is none of JHarness's.
      for (const f of [t + "/SVM-1/a", t + "/jharness-notes", t + "/jharness-test-lock-Ab1zZ9/a", t + "/my-jharness-Ab1zZ9/a"]) expect([may(READ, f), may(WRITE, f), may(MOVE, f), may(CLONE, f)], f).toEqual([true, wide, wide, true]);
      for (const f of [t, at, b.base]) expect([may(READ, f), may(MOVE, f), may(CLONE, f)], f).toEqual([true, false, false]);
    }
    // What is hidden in a folder that it may write stays hidden.
    const key = file(grant + "/.npmrc"), may = judge(seatbeltProfile(policy(b.ws, tmp, [key]), grants({ writable: [grant] }), null, { hostTemp: t }));
    for (const op of [READ, WRITE, CLONE]) expect([may(op, key), may(op, grant + "/x")], op).toEqual([false, true]);
  });

  test("a folder that holds the temp folder opens no session's, be it the workspace or a grant, and a workspace in a session's folder is as any", () => {
    const b = box(), home = dir(b.base, "h"), t = dir(home, "tmp"), session = t + "/jharness-Ab1zZ9", tmp = dir(session, "tmp"), others = t + "/jharness-other1/net/x", inside = dir(tmp, "w/jharness-site");
    for (const g of [grants(), grants({ writable: [home] }), grants({ userTemp: true })]) {
      const may = judge(seatbeltProfile(policy(home, tmp, []), g, null, { hostTemp: t, userTemp: g.userTemp ? t : null }));
      for (const op of [READ, WRITE, MOVE]) expect([may(op, others), may(op, session + "/net/x"), may(op, tmp + "/x"), may(op, home + "/x")], op).toEqual([false, false, true, true]);
      for (const f of [others, home, t]) expect(may(CLONE, f), f).toBe(false);
    }
    // One temp folder that lies in the other, and is the workspace or a grant itself.
    const sub = dir(b.tmp, "sub"), within = dir(sub, "jharness-Cd2yY8/tmp");
    for (const [ws, g] of [[sub, grants()], [b.ws, grants({ writable: [sub] })]] as const) {
      const may = judge(seatbeltProfile(policy(ws, within, []), g, null, { hostTemp: sub }));
      for (const op of [READ, WRITE, CLONE]) expect([sub + "/jharness-other1/net/x", sub + "/jharness-Cd2yY8/net/x", within + "/x", sub + "/x"].map(f => may(op, f)), op).toEqual([false, false, true, true]);
    }
    const nested = (g = grants(), hideWorkspace = false): ReturnType<typeof judge> => judge(seatbeltProfile(policy(inside, b.childTmp, []), g, null, { hostTemp: t, hideWorkspace }));
    expect([READ, WRITE].map(op => nested()(op, inside + "/a"))).toEqual([true, true]);
    expect([READ, WRITE].map(op => nested(grants({ noWorkspace: true }))(op, inside + "/a")), "only read").toEqual([true, false]);
    expect([READ, WRITE].map(op => nested(grants({ noWorkspace: true }), true)(op, inside + "/a"))).toEqual([false, false]);
    // With no folder of its own there it still opens nothing.
    const none = judge(seatbeltProfile(policy(b.ws, b.childTmp, []), grants(), null, { hostTemp: t }));
    expect([none(READ, others), none(READ, t + "/a"), none(WRITE, t + "/a"), none(WRITE, b.home + "/a")]).toEqual([false, true, false, false]);
  });

  test("a session's folder is one that the profile knows", async () => {
    const b = box(), made = SessionTemp.create();
    try {
      const may = judge(seatbeltProfile(policy(b.ws, b.childTmp, []))), d = realpathSync(made.dir);
      for (const f of [d, d + "/net/x", d + "/tmp/x"]) expect([may(READ, f), may(WRITE, f), may(CLONE, f)], f).toEqual([false, false, false]);
    } finally { await made.close(); }
  });

  test("a run without the workspace neither reads nor clones it", () => {
    const b = box(), may = judge(seatbeltProfile(policy(b.ws, b.childTmp, []), grants({ noWorkspace: true }), null, { hideWorkspace: true }));
    for (const op of [READ, WRITE, CLONE]) expect([b.ws, b.ws + "/a.ts"].map(f => may(op, f)), op).toEqual([false, false]);
    expect([may(CLONE, b.tmp), may(READ, b.tmp + "/other"), may(WRITE, b.childTmp + "/a")]).toEqual([false, true, true]);
  });

  test("a path that can stand for any other names nothing in a profile, but for the run's own open files", () => {
    RealPath.forTests({ top: "/", volume: "/no-volume", same: () => false, key: () => null });
    try {
      const b = box();
      for (const p of ["/.vol/16777220/2", "/.nofollow/etc", "/.file/id=6571367.1"]) {
        expect(() => quote(p), p).toThrow(OperationException);
        expect(() => seatbeltProfile(policy(b.ws, b.childTmp, []), { ...NO_GRANTS, writable: [p] }), p).toThrow(`the OS sandbox can't name ${p}; use its plain path`);
      }
      expect(quote("/dev/fd/3")).toBe('"/dev/fd/3"');
    } finally { RealPath.forTests(null); }
  });
});
