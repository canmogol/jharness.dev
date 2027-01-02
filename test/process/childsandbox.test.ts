import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createSocket } from "node:dgram";
import { dirname, join, relative } from "node:path";
import type { Event } from "../../src/events/bus.ts";
import * as HiddenHome from "../../src/security/hiddenhome.ts";
import { Caller } from "../../src/security/permissions.ts";
import { bubblewrapForTests, ChildSandbox, newProcForTests, noEngine, volumeType } from "../../src/process/childsandbox.ts";
import { bubblewrapArgs, emptyFile, namedUnder, SOCKET_FOLDERS, socketFolderCovers, type ArgsOptions } from "../../src/process/bubblewrap.ts";
import { probe } from "../../src/process/runner.ts";
import { deniedInWorkspace, hidden, hides, hidesWorkspace, jharnessFolder, pins, replaceableLinks } from "../../src/process/hiding.ts";
import { confinedForTests } from "../../src/process/confined.ts";
import { sorted, TMP, userHome, userHomeForTests } from "../../src/process/hostpaths.ts";
import { HostSockets } from "../../src/process/hostsockets.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { modeArgs } from "../../src/reviewer/mode.ts";
import { HELPER_GRANTS } from "../../src/process/modelhelper.ts";
import { DENIED_FILES, grants, MAX_HIDDEN_FILES, NO_GRANTS, policy, ProxyRoute, sessionPolicy, type Grants, type Policy, type Reads } from "../../src/process/policy.ts";
import { RootAllowlist } from "../../src/process/rootallowlist.ts";
import { machRule, quote, seatbeltProfile, userTemp } from "../../src/process/seatbelt.ts";
import { bubblewrap, NEW } from "../support/bubblewraps.ts";
import { started } from "../support/started.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { box, failure, host, LINUX, MAC, output, policyOf, procOf, runner, runs, sandbox, script, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);
afterAll(() => rmSync(dirname(emptyFile()), { recursive: true })); // bun test ends without telling the program

setDefaultTimeout(60_000);

let b: Box;
beforeEach(() => {
  b = box();
  file(b.home + "/.ssh/id_ed25519", "SECRET-KEY\n");
  file(b.home + "/.netrc", "machine x password SECRET-NETRC\n");
});
afterEach(() => { userHomeForTests(null); confinedForTests(undefined); });

const GIT = grants({ reads: DENIED_FILES }), NONE: ArgsOptions = { sockets: HostSockets.NONE };
const reading = (home: string[], workspace: string[], more: Partial<Grants> = {}): Grants =>
  grants({ ...more, reads: { home, workspace, deniedFiles: false } satisfies Reads });
const route = (): ProxyRoute => new ProxyRoute(4321, b.tmp + "/proxy.sock", "u", "p");
const joined = (p: Policy, cwd: string, g?: Grants, r?: ProxyRoute | null, o?: ArgsOptions): string => bubblewrapArgs(p, cwd, g, r, o).join(" ");
const count = (s: string, what: string): number => s.split(what).length - 1;
const has = (o: string, ...want: string[]): void => { for (const w of want) expect(o).toContain(w); };
const lacks = (o: string, ...not: string[]): void => { for (const w of not) expect(o).not.toContain(w); };
/** The sandbox of a policy made with another workspace or home than the box's. */
const atHome = (deny: string[] = []): Promise<ChildSandbox> => sandbox(sessionPolicy(b.home, b.childTmp, b.home, deny));

describe("ChildSandboxTest", () => {
  test("seatbeltProfileDeniesByDefault", () => {
    const p = seatbeltProfile(policyOf(b));
    expect(p).toStartWith("(version 1)\n(deny default)\n");
    has(p, `(allow file-write* (subpath "${b.ws}") (subpath "${b.childTmp}")`, `(deny file-write* (subpath "${b.ws}/.jharness"))`,
      `(subpath "${b.home}/.ssh")`, `(subpath "${b.home}/.jharness")`);
    lacks(p, "network"); // no network rule means no network
    expect(quote("/a \"b\" \\c")).toBe("\"/a \\\"b\\\" \\\\c\"");
  });

  // Every profile denies the keychain's Mach services and the real user's keychain folder, after every allow, so no grant reopens
  // them; trustd stays reachable for TLS trust.
  test("seatbeltProfileDeniesTheKeychain", () => {
    const keychains = userHome() + "/Library/Keychains";
    const all = grants({ writable: [keychains], network: true, loopback: true, userTemp: true });
    const services = ["SecurityServer", "securityd", "securityd.systemkeychain", "securityd.xpc", "securityd.general", "securityd.ckks", "securityd.sos",
      "securityd.aps", "security.octagon", "security.kcsharing", "security.escrow-update", "security.KeychainStasher", "security.cloudkeychainproxy3",
      "keychainsharingmessagingd", "security.agent", "security.agent.login", "ctkd.token-client", "ctkd.slot-client"];
    const denied = `(deny mach-lookup${services.map(n => ` (global-name "com.apple.${n}")`).join("")})\n`;
    lacks(denied, "trustd");
    for (const p of [seatbeltProfile(policyOf(b)), seatbeltProfile(policyOf(b), all, route())]) {
      has(p, machRule() + denied, "(global-name \"com.apple.trustd\")");
      const deny = p.lastIndexOf(`(deny file-read* file-write* (subpath ${quote(keychains)})`);
      expect(deny).toBeGreaterThan(p.lastIndexOf("(allow file-read*"));
      expect(deny).toBeGreaterThan(p.lastIndexOf("(allow file-write*"));
      lacks(p, "\"/Library/Keychains");
    }
  });

  test("noChildGetsSemaphores", () => {
    for (const g of [NO_GRANTS, HELPER_GRANTS, grants({ network: true, loopback: true, userTemp: true, serves: 8080 })])
      lacks(seatbeltProfile(policyOf(b), g, g.network ? route() : null), "ipc-posix-sem");
  });

  test("buildGrantsAddCachesAndOnlyTheProxyPort", () => {
    const cache = b.home + "/.npm", r = route(), g = grants({ writable: [cache], network: true }), p = seatbeltProfile(policyOf(b), g, r);
    has(p, `(subpath "${cache}")`, "(allow network-outbound (remote ip \"localhost:4321\"))");
    expect(count(p, "network-outbound")).toBe(1);
    lacks(p, "network-bind", "network-inbound");
    const a = joined(policyOf(b), b.ws, g, r);
    has(a, "--unshare-all", `--bind ${cache} ${cache}`, `--ro-bind ${b.tmp} ${b.tmp} --bind ${r.socket} ${r.socket}`);
    lacks(a, "--share-net");
    lacks(joined(policyOf(b), b.ws, grants({ writable: [cache] }), r), `--ro-bind ${b.tmp} `);
  });

  // The shipped definitions' own grants are asked in the build tools' tests.
  test("onlyAUserTempGrantWritesTheUserTempFolder", () => {
    const t = dir(b.tmp, "var/folders/ab/xyz/T"), g = grants({ network: true }), r = route();
    expect(g.userTemp).toBeFalse();
    has(seatbeltProfile(policyOf(b), { ...g, userTemp: true }, r, { userTemp: t }),
      `(allow file-write* (subpath "${b.ws}") (subpath "${b.childTmp}") (subpath "${t}")`);
    lacks(seatbeltProfile(policyOf(b), g, r), t);
    // Linux has its private /tmp instead.
    expect(bubblewrapArgs(policyOf(b), b.ws, { ...g, userTemp: true }, r)).toEqual(bubblewrapArgs(policyOf(b), b.ws, g, r));
  });

  test("theUserTempFolderIsNeverTheHomeOrRoot", () => {
    const t = dir(b.tmp, "T");
    expect(userTemp(t, b.home, b.ws)).toBe(t);
    expect(userTemp(b.tmp + "/T/../T", b.home, b.ws)).toBe(t);
    for (const [x, home, ws] of [["/", b.home, b.ws], [b.home, b.home, b.ws], [b.base, b.home, b.ws], [t, t + "/h", t + "/w"], [b.ws, b.home, b.ws], [b.tmp + "/missing", b.home, b.ws]])
      expect(userTemp(x!, home!, ws!)).toBeNull();
  });

  test.if(LINUX)("aChildHasItsOwnTmpOnLinux", async () => {
    const s = await sandbox(policyOf(b)), hostFile = file(b.tmp + "/host-secret.txt", "HOST-TMP\n"), name = "/tmp/jh-101-" + crypto.randomUUID();
    const o = await output(s, [`cat ${hostFile} 2>/dev/null || echo host-tmp-unseen`, `mkdir ${name} && echo ok > ${name}/f && echo tmp-written`,
      `[ -d ${name} ] && echo tmp-kept`, "echo ok > in-workspace.txt && echo ws-ok"]);
    has(o, "host-tmp-unseen", "tmp-written", "tmp-kept", "ws-ok");
    lacks(o, "HOST-TMP");
    expect(existsSync(name)).toBeFalse();
    expect(existsSync(b.ws + "/in-workspace.txt")).toBeTrue(); // the workspace, under /tmp here, is still bound
    // A path the host names in the arguments, such as a folder rg searches, stays readable and read-only.
    has(await output(s, "cat \"$1\"; echo bad > \"$1\" 2>/dev/null || echo named-read-only", {}, [hostFile]), "HOST-TMP", "named-read-only");
    expect(readFileSync(hostFile, "utf8")).toBe("HOST-TMP\n");
  });

  // A path given through a link under /tmp, as a symlinked model folder in a test home is, still leads to its file; a writable folder
  // given that way stays writable.
  test.if(LINUX)("pathsGivenThroughALinkUnderTmpStillWork", async () => {
    const s = await sandbox(policyOf(b)), kernels = dir(b.base, "kernels");
    file(b.base + "/models/weights.bin", "WEIGHTS\n");
    link(b.tmp + "/models-link", b.base + "/models");
    const k = link(b.tmp + "/kernels-link", kernels);
    has(await output(s, "cat \"$1\" && echo k > \"$2/k.txt\" && echo kernel-written", { grants: grants({ writable: [k] }) }, [b.tmp + "/models-link/weights.bin", k]),
      "WEIGHTS", "kernel-written");
    expect(readFileSync(kernels + "/k.txt", "utf8")).toBe("k\n");
  });

  test("pathsNamedUnderTmpAreBoundReadOnlyBeforeTheWorkspace", () => {
    expect(namedUnder(["/usr/bin/git", "status", "/etc/hosts"])).toEqual([]);
    if (b.tmp.startsWith(TMP + "/")) {
      const prog = file(b.tmp + "/tool", ""), data = file(b.tmp + "/data.txt");
      expect(namedUnder([prog, "-x", data, "/tmp", b.tmp + "/missing", "/usr/bin"])).toEqual([b.tmp, data]);
    }
    has(joined(policyOf(b), b.ws, NO_GRANTS, null, { ...NONE, named: [b.ws + "/sub"] }), `--tmpfs /tmp --ro-bind ${b.ws}/sub ${b.ws}/sub --bind ${b.ws} ${b.ws}`);
  });

  test("aServedPortOpensOnlyThatPort", async () => {
    const r = route(), sock = b.tmp + "/serve-1/s", g = grants({ network: true, serves: 8080, serveSocket: sock }), p = seatbeltProfile(policyOf(b), g, r);
    has(p, "(allow network-bind (local ip \"localhost:8080\"))", "(allow network-inbound (local ip \"localhost:8080\"))");
    expect(count(p, "network-outbound")).toBe(1);
    lacks(p, "localhost:*");
    const none = seatbeltProfile(policyOf(b), grants({ serves: 9000, serveSocket: sock }), r);
    has(none, "localhost:9000");
    lacks(none, "network-outbound");
    const a = joined(policyOf(b), b.ws, g, r);
    has(a, "--unshare-all", `--bind ${dirname(sock)} ${dirname(sock)}`);
    lacks(a, "--share-net");
    expect(() => grants({ serves: 80, serveSocket: sock })).toThrow(RangeError);
    if (!LINUX) return;
    const s = (await sandbox(policyOf(b))).withProxy(r, ["bridge"]);
    expect(s.wrap(["server"], b.ws, g).join(" ")).toEndWith(`-- bridge ${r.socket} 4321 --auth ${r.authFile} --serve ${sock} 8080 -- server`);
    // No proxy, still the bridge.
    expect(s.wrap(["server"], b.ws, grants({ serves: 8080, serveSocket: sock })).join(" ")).toEndWith(`-- bridge - 0 --serve ${sock} 8080 -- server`);
  });

  // That only the shipped Gradle definition asks for it is checked in the build tools' tests.
  test("gradleAloneGetsLoopback", () => {
    const gradle = grants({ network: true, loopback: true }), p = seatbeltProfile(policyOf(b), gradle, route());
    has(p, "(allow network-outbound (remote ip \"localhost:4321\"))", "(allow network-bind (local ip \"localhost:*\"))",
      "(allow network-inbound (local ip \"localhost:*\"))", "(allow network-outbound (remote ip \"localhost:*\"))");
    lacks(p, "remote ip \"*:", "(remote tcp", "(allow network*");
    lacks(seatbeltProfile(policyOf(b), grants({ network: true }), route()), "localhost:*");
    expect(() => grants({ loopback: true })).toThrow(RangeError);
    const a = bubblewrapArgs(policyOf(b), b.ws, gradle, route());
    expect(a).toContain("--unshare-all");
    expect(a).not.toContain("--share-net");
  });

  test("bubblewrapArguments", () => {
    const { ws, home, childTmp } = b, s = joined(policyOf(b), ws, NO_GRANTS, null, NONE);
    // Spec 197: an empty root with the allowlist bound in, never all of /.
    expect(s).toStartWith("/usr/bin/bwrap --die-with-parent --new-session --unshare-all --ro-bind ");
    has(s, " --ro-bind /usr /usr ", " --ro-bind /sys /sys ", ` --dev /dev --proc /proc --tmpfs /tmp --bind ${ws} `,
      `--bind ${ws} ${ws} --ro-bind ${ws}/.jharness ${ws}/.jharness`, `--bind ${childTmp} ${childTmp}`);
    lacks(s, "--ro-bind / /");
    // /etc a folder (Linux) or a link kept as a link (macOS, where these arguments are only built).
    expect(s).toMatch(/ --ro-bind \/etc \/etc | --symlink private\/etc \/etc /);
    // The runtime folders are emptied right after /tmp, before the binds that may lie inside them.
    has(joined(policyOf(b), ws, NO_GRANTS, null, { sockets: new HostSockets(["/run"], []) }), " --tmpfs /tmp --tmpfs /run ");
    lacks(s, home); // a home outside the root needs no hidden paths
    const h = joined({ ...policyOf(b), readable: [home] }, ws, NO_GRANTS, null, NONE);
    has(h, `--tmpfs ${home}/.ssh`, `--ro-bind ${emptyFile(home + "/.jharness")} ${home}/.netrc`);
    expect(h.indexOf(`--ro-bind ${home} `)).toBeLessThan(h.indexOf(`--tmpfs ${home}/.ssh`));
    lacks(h, home + "/.aws"); // missing paths are skipped
    expect(s).toEndWith(`--remount-ro / --chdir ${ws}`);
  });

  test("theModelHelperGetsNoWorkspace", () => {
    const { ws, base, childTmp } = b, exe = base + "/bin/jharness", g = HELPER_GRANTS;
    const argv = [exe, ...modeArgs(base + "/models/laya-q8_0.gguf")];
    expect(g).toEqual({ ...NO_GRANTS, noWorkspace: true });
    expect(hidesWorkspace(policyOf(b), g, argv, base + "/models")).toBeTrue();
    const a = joined(policyOf(b), base + "/models", g, null, { hideWorkspace: true });
    lacks(a, `--bind ${ws} `);
    has(a, `--tmpfs ${ws} --remount-ro ${ws}`, `--bind ${childTmp} ${childTmp}`);
    expect(a.match(/ --bind /g), "the only folder it can write to").toHaveLength(1);
    const lines = seatbeltProfile(policyOf(b), g, null, { hideWorkspace: true }).split("\n"), writes = lines.find(l => l.startsWith("(allow file-write*"))!;
    lacks(writes, `"${ws}"`);
    expect(writes).toStartWith(`(allow file-write* (subpath ${quote(childTmp)}) (literal "/dev/null")`);
    expect(lines.some(l => l.startsWith("(deny file-read*") && l.includes(`"${ws}"`))).toBeTrue();
    // Something it needs inside the workspace (a build from source run there): readable, still not writable.
    expect(hidesWorkspace(policyOf(b), g, [ws + "/target/jharness"], base)).toBeFalse();
    const kept = joined(policyOf(b), base, g);
    has(kept, `--ro-bind ${ws} ${ws}`);
    lacks(kept, `--bind ${ws} `.replace("--", " --"));
    // Every other child still gets the workspace.
    expect(hidesWorkspace(policyOf(b), NO_GRANTS, argv, base)).toBeFalse();
    has(joined(policyOf(b), ws), ` --bind ${ws} ${ws}`);
  });

  test("aChildWithTheHelpersGrantsCantTouchTheWorkspace", async () => {
    const s = await sandbox(policyOf(b)), models = dir(b.base, "models");
    file(b.ws + "/secret.txt", "PROJECT-SECRET\n");
    const probe = script(b.outside, [`echo bad > ${b.ws}/planted.txt 2>/dev/null || echo ws-write-denied`, `cat ${b.ws}/secret.txt 2>/dev/null || echo ws-read-denied`,
      `echo bad > ${models}/planted.bin 2>/dev/null || echo models-write-denied`, "echo ok > \"$TMPDIR/t\" && echo tmp-ok"].join("\n"));
    const l = await runner(s).start(probe, [], "/", { grants: HELPER_GRANTS });
    await l.stdin.end();
    const o = await new Response(l.stdout).text();
    await l.awaitExit(10_000);
    await l.close();
    has(o, "ws-write-denied", "ws-read-denied", "models-write-denied", "tmp-ok");
    lacks(o, "PROJECT-SECRET");
    expect(existsSync(b.ws + "/planted.txt")).toBeFalse();
    expect(existsSync(models + "/planted.bin")).toBeFalse();
  });

  test("noSandboxNoProcess", async () => {
    const none = await ChildSandbox.detect(policyOf(b), "Plan 9");
    expect(none.available).toBeFalse();
    expect(none.mechanism).toBe("none");
    expect(none.reason).toContain("no OS sandbox for Plan 9");
    const e = await failure(() => runs(none, `touch ${b.ws}/ran`));
    expect(e).toBeInstanceOf(OperationException);
    expect(e.message).toContain("no OS sandbox");
    expect(existsSync(b.ws + "/ran")).toBeFalse();
  });

  test("writesOnlyToTheWorkspaceAndPrivateTemp", async () => {
    const s = await sandbox(policyOf(b));
    dir(b.ws, ".jharness");
    has(await output(s, ["echo ok > in-workspace.txt && echo ws-ok", "echo ok > \"$TMPDIR/in-tmp.txt\" && echo tmp-ok",
      `echo bad > ${b.outside}/x.txt 2>/dev/null || echo outside-denied`, "echo bad > .jharness/settings.json 2>/dev/null || echo jharness-denied",
      `echo bad > ${b.home}/planted.txt 2>/dev/null || echo home-denied`, `[ "$TMPDIR" = "${b.childTmp}" ] && echo tmpdir-set`]),
    "ws-ok", "tmp-ok", "outside-denied", "jharness-denied", "home-denied", "tmpdir-set");
    expect(existsSync(b.outside + "/x.txt")).toBeFalse();
    expect(existsSync(b.ws + "/.jharness/settings.json")).toBeFalse();
    expect(existsSync(b.childTmp + "/in-tmp.txt")).toBeTrue();
  });

  // A host folder outside the allowlist isn't there, the root can't be written, and bash, Python, git and this Bun still run.
  test.if(LINUX)("aChildsRootHoldsOnlyTheAllowlist", async () => {
    file(b.outside + "/unlisted.txt", "UNLISTED\n");
    const o = await output(await sandbox(policyOf(b)), [`cat ${b.outside}/unlisted.txt 2>/dev/null || echo outside-unseen`, `[ -e ${b.base} ] || echo base-unseen`,
      "[ -e /var/lib ] || echo var-lib-unseen", "[ -e /srv ] || echo srv-unseen", "[ -e /root ] || echo root-home-unseen",
      "touch /planted 2>/dev/null || echo root-read-only", "/usr/bin/python3 -I -c 'print(\"python-\" + \"ok\")'", "git --version >/dev/null && echo git-ok",
      "\"$JAVA_HOME/bun\" --version | grep -q . && echo toolchain-ok"], { env: { JAVA_HOME: dirname(realpathSync(process.execPath)) } });
    has(o, "outside-unseen", "base-unseen", "var-lib-unseen", "srv-unseen", "root-home-unseen", "root-read-only", "python-ok", "git-ok", "toolchain-ok");
    lacks(o, "UNLISTED");
  });

  test("credentialFoldersAreHidden", async () => {
    // The home and the outside folder are on the allowlist here, as processes.readable puts them, so a read there works and the
    // hidden folders inside them are what keeps the keys out.
    const s = await sandbox(policyOf(b, [], { readable: [b.home, b.outside] }));
    file(b.outside + "/readable.txt", "PUBLIC\n");
    const o = await output(s, [`cat ${b.home}/.ssh/id_ed25519 2>/dev/null || echo ssh-hidden`, `cat ${b.home}/.netrc 2>/dev/null || true`, `cat ${b.outside}/readable.txt`]);
    lacks(o, "SECRET");
    has(o, "PUBLIC");
  });

  /** The credential files of other tools, besides D-048's folders: a file in each folder of the list, and each file. */
  const FOLDERS: Record<string, string> = { ".config/gh": "hosts.yml", ".config/glab-cli": "config.yml", ".azure": "msal_token_cache.json", ".config/op": "config",
    ".oci": "config", "Library/Application Support/glab-cli": "config.yml" };
  const MORE_CREDENTIALS = HiddenHome.PATHS.slice(HiddenHome.PATHS.indexOf(".git-credentials"), HiddenHome.PATHS.indexOf(HiddenHome.KEYCHAINS))
    .map(p => FOLDERS[p] ? `${p}/${FOLDERS[p]}` : p);
  const plantCredentials = (): void => {
    for (const c of MORE_CREDENTIALS) file(join(b.home, c), `SECRET-${c}\n`);
    file(b.home + "/.m2/repository/cached.pom", "PUBLIC-POM\n");
  };

  test("everyCredentialFileOnTheListIsHidden", async () => {
    expect(MORE_CREDENTIALS.length).toBe(45);
    plantCredentials();
    const s = await sandbox(policyOf(b, [], { readable: [b.home] }));
    const o = await output(s, [...MORE_CREDENTIALS.flatMap(c => [`cat '${b.home}/${c}' 2>/dev/null`, `echo x > '${b.home}/${c}' 2>/dev/null && echo wrote`]),
      `cat ${b.home}/.m2/repository/cached.pom`]);
    lacks(o, "SECRET");
    has(o, "PUBLIC-POM");
    for (const c of MORE_CREDENTIALS) expect(readFileSync(join(b.home, c), "utf8")).toBe(`SECRET-${c}\n`);
  });

  // /dev/null on a nodev bind refused every read (EACCES), and tools that read the file at start failed.
  test("aHiddenFileReadsAsEmptyOnLinuxAndIsRefusedOnMacOs", async () => {
    plantCredentials();
    file(b.ws + "/.env", "SECRET-ENV\n");
    const s = await sandbox(policyOf(b, [], { readable: [b.home] })), npmrc = b.home + "/.npmrc";
    const o = (await output(s, [`if cat ${npmrc} >/dev/null 2>&1; then echo npmrc-read-$(wc -c < ${npmrc}); else echo npmrc-refused; fi`,
      "if cat .env >/dev/null 2>&1; then echo env-read-$(wc -c < .env); else echo env-refused; fi", `echo x > ${npmrc} 2>/dev/null && echo wrote-npmrc`,
      "echo x > .env 2>/dev/null && echo wrote-env"])).replaceAll(" ", "");
    has(o, ...LINUX ? ["npmrc-read-0", "env-read-0"] : ["npmrc-refused", "env-refused"]);
    lacks(o, "wrote-", "SECRET");
    expect(readFileSync(npmrc, "utf8")).toBe("SECRET-.npmrc\n");
    expect(statSync(emptyFile(s.policy.state)).size).toBe(0);
  });

  // The stand-in for hidden files is shared by every run, so no child may write it, even one whose writable folders hold it, as a
  // workspace at the host's /tmp does: the stand-in's folder is hidden from that run.
  test.if(LINUX)("aRunThatCanWriteTheTempFolderCantFillTheStandIn", async () => {
    plantCredentials();
    const s = await sandbox(policy(b.ws, b.childTmp, [b.home + "/.npmrc", b.home + "/.ssh"])), standIn = emptyFile(), folder = dirname(dirname(standIn));
    const o = await output(s, [`chmod u+w ${standIn} 2>/dev/null && echo chmod-done`, `echo FILLED > ${standIn} 2>/dev/null && echo filled`,
      `cat ${b.home}/.npmrc 2>/dev/null`], { grants: grants({ writable: [folder] }) });
    lacks(o, "FILLED");
    expect([statSync(standIn).size, statSync(standIn).mode & 0o222]).toEqual([0, 0]);
    // The workspace at the stand-in's temp folder gets the same (git's grant, which doesn't walk the workspace: a shared /tmp holds
    // too many).
    const args = bubblewrapArgs(policy(folder, b.childTmp, [b.home + "/.npmrc"]), folder, GIT), mask = args.indexOf(dirname(standIn));
    expect(args.indexOf("--bind")).toBeWithin(0, mask);
    expect(args[mask - 1]).toBe("--tmpfs");
  });

  const plainPolicy = (env: Record<string, string>): Policy => sessionPolicy(b.ws, b.childTmp, b.home, [], env);

  // A variable that names a link to a folder holding the workspace or the home hides neither.
  test("aVariableLinkingToTheWorkspacesParentHidesNothing", async () => {
    const toParent = link(b.outside + "/ws-parent", dirname(b.ws)), toHome = link(b.outside + "/home-link", b.home);
    const p = plainPolicy({ GH_CONFIG_DIR: toParent, GNUPGHOME: toHome });
    expect(p.hidden).not.toContain(toParent);
    expect(p.hidden).not.toContain(toHome);
    has(await output(await sandbox(p), "echo ran"), "ran");
  });

  // KUBECONFIG=<(...) names /dev/fd/N, which bubblewrap can't bind over in its own /dev; entries there, or linking there, are
  // skipped. A pipe elsewhere is still covered.
  test("aVariableNamingDevFdOrAPipeLeavesTheSandboxWorking", async () => {
    const fifo = b.outside + "/fifo";
    await host(b.outside, "mkfifo", fifo);
    const p = plainPolicy({ KUBECONFIG: "/dev/fd/0:/proc/self/fd/0:" + fifo, NETRC: "/dev/fd/1" });
    expect(p.hidden.filter(h => /^\/(dev|proc)/.test(h))).toEqual([]);
    expect(p.hidden).toContain(fifo);
    has(await output(await sandbox(p), "echo ran"), "ran");
    // And a policy listing them anyway binds nothing under /dev, and the stand-in over the pipe.
    const j = joined(policy(b.ws, b.childTmp, ["/dev/fd/0", "/proc/self/fd/0", fifo], { readable: [b.outside] }), b.ws, NO_GRANTS, null, NONE);
    lacks(j, " /dev/fd/0", " /proc/self/fd/0");
    has(j, `--ro-bind ${emptyFile()} ${fifo}`);
  });

  // Not under the host's temp folder; when it is gone it is made there again, never where a running child could fill it.
  test("aSessionsStandInLivesInJharnessesOwnFolder", () => {
    file(b.home + "/.npmrc", "SECRET\n");
    const p = plainPolicy({}), standIn = emptyFile(p.state);
    expect(standIn).toStartWith(b.home + "/.jharness/");
    has(joined({ ...p, readable: [b.home] }, b.ws, NO_GRANTS, null, NONE), `--ro-bind ${standIn} ${b.home}/.npmrc`);
    unlinkSync(standIn);
    expect(emptyFile(p.state)).toBe(standIn);
    expect([statSync(standIn).size, statSync(standIn).mode & 0o222]).toEqual([0, 0]);
    // One that someone filled or made writable is replaced, not used.
    chmodSync(standIn, 0o600);
    writeFileSync(standIn, "FILLED");
    expect(emptyFile(p.state)).toBe(standIn);
    expect([statSync(standIn).size, statSync(standIn).mode & 0o222]).toEqual([0, 0]);
  });

  test.if(LINUX)("aRunWithoutHiddenFilesCantFillTheStandInEither", async () => {
    const s = await sandbox(policy(b.ws, b.childTmp, [b.home + "/.ssh"])), standIn = emptyFile();
    await output(s, [`chmod u+w ${standIn} 2>/dev/null && echo chmod-done`, `echo FILLED > ${standIn} 2>/dev/null && echo filled`],
      { grants: grants({ writable: [dirname(dirname(standIn))] }) });
    expect([statSync(standIn).size, statSync(standIn).mode & 0o222]).toEqual([0, 0]);
  });

  test("theHostsXdgAndToolFoldersAreHiddenToo", async () => {
    const o = (p: string): string => join(b.outside, p);
    const env = { XDG_CONFIG_HOME: o("cfg"), XDG_DATA_HOME: o("data"), GH_CONFIG_DIR: o("gh-dir"), DOCKER_CONFIG: o("docker-dir"), CARGO_HOME: o("cargo-home"),
      KUBECONFIG: `${o("kube/one")}:relative/k::${o("kube/two")}` };
    const extra = HiddenHome.envHidden(env);
    for (const p of ["cfg/git/credentials", "cfg/gh", "cfg/pip/pip.conf", "cfg/containers/auth.json", "data/gem/credentials", "gh-dir", "docker-dir/config.json",
      "cargo-home/credentials", "cargo-home/credentials.toml", "kube/one", "kube/two"]) expect(extra).toContain(o(p));
    expect(extra.every(p => p.startsWith("/"))).toBeTrue();
    expect(HiddenHome.envHidden({ XDG_CONFIG_HOME: "relative/cfg", GH_CONFIG_DIR: "", KUBECONFIG: "a:b" })).toEqual([]);
    // The tools' own variables for files and folders already on the list.
    const direct = ["GNUPGHOME", "AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE", "NETRC", "NPM_CONFIG_USERCONFIG", "npm_config_userconfig", "PGPASSFILE",
      "CLOUDSDK_CONFIG", "AZURE_CONFIG_DIR", "HF_TOKEN_PATH", "PIP_CONFIG_FILE", "TF_CLI_CONFIG_FILE", "HELM_REGISTRY_CONFIG"];
    const moved = HiddenHome.envHidden(Object.fromEntries([...direct, "GRADLE_USER_HOME", "HF_HOME"].map(v => [v, o("v-" + v)])));
    expect(moved.toSorted()).toEqual([...direct.map(v => o("v-" + v)), o("v-GRADLE_USER_HOME/gradle.properties"), o("v-HF_HOME/token")].toSorted());
    // Nothing that holds the home or the workspace.
    const root = plainPolicy({ GH_CONFIG_DIR: "/", DOCKER_CONFIG: b.home, XDG_CONFIG_HOME: "/" });
    expect(root.hidden.filter(h => h === "/" || (b.home + "/").startsWith(h + "/") || (b.ws + "/").startsWith(h + "/"))).toEqual([]);
    const p = plainPolicy(env);
    expect(p.hidden).toContain(b.home + "/.config/git/credentials"); // the default place stays hidden
    const planted = ["cfg/git/credentials", "data/gem/credentials", "gh-dir/hosts.yml", "docker-dir/config.json", "cargo-home/credentials.toml", "kube/two"].map(o);
    for (const f of planted) file(f, "SECRET\n");
    const seen = await output(await sandbox({ ...p, readable: [b.outside] }), [...planted.map(f => `cat ${f} 2>/dev/null`), "echo done"]);
    lacks(seen, "SECRET");
    has(seen, "done");
  });

  test("denyListedWorkspaceFilesAreHidden", async () => {
    file(b.ws + "/.env", "SECRET-ENV\n");
    file(b.ws + "/config/deep/.env.local", "SECRET-LOCAL\n");
    file(b.ws + "/certs/server.pem", "SECRET-PEM\n");
    file(b.ws + "/.git/config", "[core]\nPUBLIC-GIT\n");
    file(b.ws + "/App.java", "PUBLIC-APP\n");
    const o = await output(await sandbox(policyOf(b)), ["cat .env config/deep/.env.local certs/server.pem 2>/dev/null", "echo x > .env 2>/dev/null && echo wrote-env",
      "cat .git/config App.java"]);
    lacks(o, "SECRET", "wrote-env");
    has(o, "PUBLIC-GIT", "PUBLIC-APP");
    expect(readFileSync(b.ws + "/.env", "utf8")).toBe("SECRET-ENV\n");
  });

  const bindAt = (a: readonly string[], p: string): number => a.findIndex((x, i) => x === "--bind" && a[i + 1] === p && a[i + 2] === p);

  // Each folder between the workspace and a hidden file is bound onto itself before the hide binds on Linux and denied writes on
  // macOS; the workspace itself and its .jharness aren't, and a run that can't write the workspace pins nothing there.
  test("foldersOnTheWayToAHiddenFileArePinned", () => {
    const { ws } = b, p = policyOf(b), conf = ws + "/conf", secrets = conf + "/secrets", key = file(secrets + "/prod.key", "SECRET-KEY\n");
    dir(ws, "other");
    const a = bubblewrapArgs(p, ws), at = [bindAt(a, ws), bindAt(a, conf), bindAt(a, secrets), a.indexOf(key)];
    expect(at[0]).toBeGreaterThan(0);
    expect(at).toEqual(at.toSorted((x, y) => x - y));
    expect(bindAt(a, ws + "/other")).toBe(-1);
    expect(hidden(p, NO_GRANTS, false).pins).toEqual([conf, secrets]);
    has(seatbeltProfile(p), `(deny file-write-unlink file-write-mode (literal "${conf}") (literal "${secrets}"))`);
    expect(hidden(p, grants({ noWorkspace: true }), false).pins).toEqual([]);
    expect(pins([ws + "/.jharness/x/a.key"], [ws], ws + "/.jharness")).toEqual([]);
  });

  // The walk leaves what a real node_modules or target folder holds alone, at any depth: no hide bind or Seatbelt deny, no pin, no
  // clone deny for it; deny-listed files beside it are hidden and pinned as before; a link named target, another spelling, a file of
  // that name, a folder the deny list names and a workspace that is itself a target folder get no exemption.
  test("buildFoldersAreNeitherHiddenNorPinned", () => {
    const w = (p: string): string => join(b.ws, p);
    for (const f of ["node_modules/pkg/test/server.key", "node_modules/pkg/node_modules/dep/.env", "web/node_modules/x/id_rsa", "target/classes/.env",
      "app/target/certs/out.pem", "lib/Target/up.key", "targets/plural.key", "conf/secrets/prod.key", "vault/target/in-vault.txt", "lib.key", "link-to/linked.key"]) file(w(f));
    dir(b.ws, "a");
    link(w("a/target"), w("link-to"));
    file(w("b/target"), "a file named target");
    const p = policyOf(b, ["vault"]), h = hidden(p, NO_GRANTS, false);
    expect(sorted(h.paths.filter(x => x.startsWith(b.ws)))).toEqual(["conf/secrets/prod.key", "lib.key", "lib/Target/up.key", "link-to/linked.key", "targets/plural.key", "vault"].map(w));
    expect(h.pins).toEqual(["conf", "conf/secrets", "lib", "lib/Target", "link-to", "targets"].map(w));
    const args = bubblewrapArgs(p, b.ws), profile = seatbeltProfile(p);
    for (const e of ["node_modules", "web/node_modules", "target", "app/target"].map(w)) {
      expect(args.filter(a => a === e || a.startsWith(e + "/"))).toEqual([]);
      lacks(profile, `"${e}"`, `"${e}/`);
    }
    expect(args).toContain(w("conf/secrets/prod.key"));
    has(profile, `(literal "${w("conf/secrets")}")`);
    // A folder the deny list names stays hidden whole, build folder or not.
    const named = deniedInWorkspace(policyOf(b, ["target"])).hide;
    expect(named).toContain(w("target"));
    expect(named).toContain(w("app/target"));
    expect(deniedInWorkspace(policyOf(b, ["node_modules/**"])).hide).toContain(w("node_modules"));
  });

  test("aWorkspaceNamedTargetHidesItsFiles", () => {
    const w = dir(b.base, "node_modules/target");
    file(w + "/x.key");
    file(w + "/sub/.env");
    expect(sorted(deniedInWorkspace(sessionPolicy(w, b.childTmp, b.home)).hide)).toEqual([w + "/sub/.env", w + "/x.key"]);
  });

  test("tooManyPinsRefuseTheRun", () => {
    for (let i = 0; i < MAX_HIDDEN_FILES / 2 + 1; i++) file(`${b.ws}/d${i}/a.key`);
    expect(() => hidden(policyOf(b), NO_GRANTS, false)).toThrow(/folders on the way/);
  });

  test("readBacksCountTowardTheCap", () => {
    const p = policyOf(b), listed = hidden(p, NO_GRANTS, false).paths.length;
    for (let i = 0; i < MAX_HIDDEN_FILES - listed - 5; i++) file(`${b.ws}/k${i}.key`);
    const reads = Array.from({ length: 10 }, (_, i) => file(`${b.home}/.config/gh/f${i}.yml`));
    expect(hidden(p, NO_GRANTS, false).paths.length).toBe(MAX_HIDDEN_FILES - 5);
    expect(() => hidden(p, reading(reads, []), false)).toThrow("more than " + MAX_HIDDEN_FILES);
  });

  // A run refused because a folder can't be read says a running process may be changing it; both the walk's refusal and the bind's.
  test("refusalsForAnUnreadableFolderPointAtRunningProcesses", () => {
    const p = policyOf(b), m2 = dirname(file(b.home + "/.m2/settings.xml"));
    chmodSync(m2, 0o644);
    try { expect(() => bubblewrapArgs(p, b.ws, grants({ writable: [m2] }))).toThrow(/background processes/); }
    finally { chmodSync(m2, 0o700); }
    chmodSync(b.ws, 0);
    try { expect(() => deniedInWorkspace(p)).toThrow(/background processes/); }
    finally { chmodSync(b.ws, 0o700); }
  });

  test("anUnreadableFolderIsHiddenWhole", () => {
    const locked = dir(b.ws, "data/locked");
    file(locked + "/prod.key");
    chmodSync(locked, 0);
    try {
      expect(deniedInWorkspace(policyOf(b)).hide).toEqual([locked]);
      const a = bubblewrapArgs(policyOf(b), b.ws);
      expect(a[a.indexOf(locked) - 1]).toBe("--tmpfs");
      has(seatbeltProfile(policyOf(b)), `(subpath "${locked}")`);
    } finally { chmodSync(locked, 0o700); }
  });

  // The session's own deny globs count, folders become empty, and git alone still sees the files.
  test("userDenyGlobsAndGitsException", async () => {
    file(b.ws + "/.env", "SECRET-ENV\n");
    file(b.ws + "/vault/inner/token.txt", "SECRET-VAULT\n");
    file(b.ws + "/notes.secret", "SECRET-NOTES\n");
    const s = await sandbox(policyOf(b, ["vault/**", "*.secret"])), read = "cat .env vault/inner/token.txt notes.secret 2>/dev/null; ls vault";
    lacks(await output(s, read), "SECRET");
    has(await output(s, read, { grants: GIT }), "SECRET-ENV", "SECRET-VAULT", "SECRET-NOTES");
    const j = joined(s.policy, b.ws);
    has(j, `--ro-bind ${emptyFile(s.policy.state)} ${b.ws}/.env`, `--tmpfs ${b.ws}/vault`);
    lacks(j, "vault/inner"); // a hidden folder is one entry
    lacks(joined(s.policy, b.ws, GIT), b.ws + "/.env");
  });

  test("gitFoldersStayAndTooManyFilesFailClosed", async () => {
    file(b.ws + "/.git/objects/x.key", "PUBLIC\n");
    dir(b.ws, "sub/.git");
    expect(deniedInWorkspace(policyOf(b)).hide).toEqual([]);
    for (let i = 0; i <= MAX_HIDDEN_FILES; i++) file(`${b.ws}/certs/c${i}.pem`);
    expect(() => bubblewrapArgs(policyOf(b), b.ws)).toThrow(new RegExp(`more than ${MAX_HIDDEN_FILES} files on the deny list.*nothing runs`));
    expect(() => seatbeltProfile(policyOf(b))).toThrow(OperationException);
    bubblewrapArgs(policyOf(b), b.ws, GIT); // git doesn't hide them
    await sandbox(policyOf(b)); // nor is the probe refused for them
  });

  // A tool's reads give back a hidden home file, one inside a hidden folder and a workspace file, read-only.
  test("readsGiveFilesBackReadOnly", async () => {
    plantCredentials();
    file(b.ws + "/.env", "SECRET-ENV\n");
    file(b.ws + "/other.key", "SECRET-KEY\n");
    const { home, ws } = b, settings = home + "/.m2/settings.xml", hosts = home + "/.config/gh/hosts.yml", g = reading([settings, hosts], [".env"]), s = await sandbox(policyOf(b));
    const o = await output(s, [`cat ${settings} ${hosts} .env`, `cat ${home}/.npmrc other.key 2>/dev/null`, `echo x > ${settings} 2>/dev/null && echo wrote-m2`,
      "echo x > .env 2>/dev/null && echo wrote-env"], { grants: g });
    has(o, "SECRET-.m2/settings.xml", "SECRET-.config/gh/hosts.yml", "SECRET-ENV");
    lacks(o, "SECRET-.npmrc", "SECRET-KEY", "wrote-");
    expect(readFileSync(ws + "/.env", "utf8")).toBe("SECRET-ENV\n");
    const j = joined(s.policy, ws, g), standIn = emptyFile(s.policy.state);
    has(j, `--tmpfs ${home}/.config/gh`, `--ro-bind ${hosts} ${hosts}`, `--ro-bind ${ws}/.env ${ws}/.env`);
    lacks(j, `${standIn} ${settings}`, `${standIn} ${ws}/.env`);
  });

  // Spec 256. What denies ignores case, what gives back doesn't where the disk keeps it.
  test.skipIf(MAC)("readsGiveBackOnlyTheCaseTheySay", async () => {
    for (const f of [".env", ".ENV", "a/Vault/plain.txt", "a/Vault/.env", "a/open.txt"]) file(`${b.ws}/${f}`, `IN-${f}-\n`);
    const cat = async (deny: string[], reads: string[]): Promise<string[]> => Array.from((await output(await sandbox(policyOf(b, deny)),
      "cat .env .ENV a/Vault/plain.txt a/Vault/.env a/open.txt 2>/dev/null", { grants: reading([], reads) })).matchAll(/IN-(.*)-/g), m => m[1]!);
    expect(await cat(["a/vault"], [])).toEqual(["a/open.txt"]);
    expect(await cat(["a/vault"], [".env"]), "not .ENV").toEqual([".env", "a/open.txt"]);
    expect(await cat(["a/vault"], [".ENV"])).toEqual([".ENV", "a/open.txt"]);
    expect(await cat(["a/vault"], ["a/vault", "vault"]), "not Vault").toEqual(["a/open.txt"]);
    // A folder that files.deny names in another case comes back without the secrets in it, and only one that it names so comes back whole.
    expect(await cat(["a/vault"], ["a/Vault"])).toEqual(["a/Vault/plain.txt", "a/open.txt"]);
    expect(await cat(["a/Vault"], ["a/Vault"])).toEqual(["a/Vault/plain.txt", "a/Vault/.env", "a/open.txt"]);
  });

  // A tool's reads glob is matched as written: naming a folder gives back no secret in it, whatever the spelling, also when files.deny
  // names that folder in one that used to deny nothing (D-255).
  test("readsOfAFolderGiveBackNoSecretInIt", async () => {
    file(b.ws + "/a/vault/.env", "SECRET-ENV\n");
    file(b.ws + "/a/vault/plain.txt", "PLAIN\n");
    for (const deny of [[], ["a/vault/"], ["/a/vault"], ["vault/"], ["./a/*"]]) {
      const s = await sandbox(policyOf(b, deny));
      for (const glob of ["a/vault", "a/vault/", "/a/vault", "./a/vault", "vault/", "/a/*", "a/*"]) {
        const o = await output(s, "cat a/vault/.env a/vault/plain.txt 2>/dev/null", { grants: reading([], [glob]) }), what = `reads ${glob}, files.deny ${deny}: ${o}`;
        expect(o, what).not.toContain("SECRET-ENV");
        expect(o.includes("PLAIN"), what).toBe(deny.length === 0 || glob === "a/vault" || glob === "a/*");
      }
    }
  }, 120_000);

  test("aFolderReadBackIsReadOnlyInEverySpelling", async () => {
    for (const deny of ["a/vault", "a/vault/", "/a/vault", "vault/", "**/a/vault/"]) {
      file(b.ws + "/a/vault/plain.txt", "PLAIN\n");
      const o = await output(await sandbox(policyOf(b, [deny])), "cat a/vault/plain.txt; echo NEW > a/vault/plain.txt; echo NEW > a/vault/new.txt", { grants: reading([], ["a/vault"]) });
      expect(o, deny).toContain("PLAIN");
      expect(readFileSync(b.ws + "/a/vault/plain.txt", "utf8"), deny).toBe("PLAIN\n");
      expect(existsSync(b.ws + "/a/vault/new.txt"), deny).toBeFalse();
    }
    file(b.ws + "/target/x.key", "BUILT\n");
    for (const deny of ["target", "target/"]) {
      expect(await output(await sandbox(policyOf(b, [deny])), "cat target/x.key; echo NEW > target/x.key", { grants: reading([], ["target"]) }), deny).toContain("BUILT");
      expect(readFileSync(b.ws + "/target/x.key", "utf8"), deny).toBe("BUILT\n");
    }
  });

  // A file a tool reads back comes back although a deny-listed link leads to it or to the folder it is in. A link shows nothing the
  // globs don't give back: not another target, a home credential, a deny-listed file in the folder read back, or a file only the
  // wider reading of a glob names.
  test("aFileReadBackWinsOverADenyListedLinkToIt", async () => {
    plantCredentials();
    dir(b.home, "apps/web");
    for (const f of ["conf/.env", "conf/other.txt", "a/vault/.env", "a/vault/plain.txt", "b.dat", ".env", "w/plain.txt"]) file(join(b.home, f), `IN-${f}\n`);
    file(b.home + "/.env.local", "IN-local\n");
    const cases: [at: string, target: string, deny: string[], reads: string[], read: string, seen: boolean][] = [
      ["apps/web/.env", "../../.env", [], [".env"], ".env", true],
      ["x.key", ".env.local", [".env*"], [".env*"], ".env.local", true],
      ["x.key", "conf", [], ["conf/.env"], "conf/.env", true],
      ["x.key", "conf", [], ["conf/.env"], "conf/other.txt", false],
      ["x.key", "b.dat", [], [".env"], "b.dat", false],
      ["x.key", ".npmrc", [".npmrc"], [".npmrc"], ".npmrc", false],
      ["x.key", "a/vault/plain.txt", ["a/vault"], ["a/vault"], "a/vault/plain.txt", true],
      ["x.key", "a/vault/.env", ["a/vault/"], ["a/vault"], "a/vault/.env", false],
      ["x.key", "w", ["w/"], ["w"], "w/plain.txt", false],
      ["x.key", "a/vault", ["a/vault/"], ["a/vault"], "a/vault/plain.txt", false],
      ["x.key", "a/vault/plain.txt", ["a/vault/"], ["a/vault"], "a/vault/plain.txt", false],
    ];
    for (const [at, target, deny, reads, read, seen] of cases) {
      const l = link(join(b.home, at), target), s = await atHome(deny), before = readFileSync(join(b.home, read), "utf8"), g = reading([], reads);
      const o = await output(s, `cat ${read} 2>/dev/null; (echo NEW > ${read}) 2>/dev/null`, { grants: g }), what = JSON.stringify([at, target, deny, reads, read]) + o;
      expect(o.includes(before.trim()), what).toBe(seen);
      // Inside a hidden folder, so macOS needs a rule of its own to show it.
      if (target === "conf") expect(hidden(s.policy, g, false).back).toEqual([b.home + "/conf/.env"]);
      expect(readFileSync(join(b.home, read), "utf8"), what).toBe(before);
      unlinkSync(l);
    }
  });

  // A folder read back that holds a home credential, in a folder a denied link hides: showing it again would show the credential too.
  test("aFolderHoldingACredentialIsNotReadBackInsideAHiddenOne", () => {
    plantCredentials();
    file(b.home + "/.config/git/credentials");
    link(b.base + "/x.key", "home/.config");
    const h = hidden(sessionPolicy(b.base, b.childTmp, b.home, ["home/.config/git"]), reading([], ["home/.config/git"]), false);
    expect(h.paths).toContain(b.home + "/.config");
    expect(h.paths).toContain(b.home + "/.config/git/credentials");
    expect(h.back).toEqual([]);
  });

  test("aLinkInADeniedFolderNeverHidesTheFoldersAboveIt", () => {
    const v = dir(b.ws, "d/v");
    link(v + "/up.key", "..");
    link(v + "/top.key", "../..");
    link(v + "/self.key", ".");
    for (const glob of ["v", "d/v/"]) expect(deniedInWorkspace(policyOf(b, [glob])).hide, glob).toEqual([v]);
  });

  // A file swapped for a link to a hidden file while the run starts then shows the child the file that was checked.
  test("onlyAFolderHoldingAHiddenPathIsReadBackBeforeTheHiddenOnes", () => {
    file(b.ws + "/a/vault/x.pem", "SECRET\n");
    file(b.ws + "/.env", "PUBLIC-ENV\n");
    file(b.ws + "/server.pem", "SECRET-PEM\n");
    const p = policyOf(b, ["a/vault/"]), args = joined(p, b.ws, reading([], ["a/vault", ".env"])), standIn = `--ro-bind ${emptyFile(p.state)} `;
    const folder = args.indexOf(`--ro-bind ${b.ws}/a/vault `), inFolder = args.indexOf(standIn + b.ws + "/a/vault/x.pem");
    const elsewhere = args.indexOf(standIn + b.ws + "/server.pem"), back = args.indexOf(`--ro-bind ${b.ws}/.env `);
    expect(folder).toBeWithin(1, inFolder);
    expect(elsewhere).toBeWithin(1, back);
    expect(inFolder).toBeLessThan(back);
  });

  // Hidden and read-back paths inside each other, with a real child: a secret in a folder read back and a file read back in a hidden
  // folder, a link in a denied folder, ~/PATH, and a denied build folder. The workspace is the home, so both lists meet.
  test("hiddenAndReadBackPathsInsideEachOther", async () => {
    plantCredentials();
    const files = { "a/vault/plain.txt": "SHOWN-VAULT", "a/vault/.env": "SECRET-IN-READ-BACK", "certs/other.txt": "SECRET-IN-DENIED", "shared/real.dat": "SECRET-LINKED",
      "README.md": "SHOWN-README", "target/x.key": "SHOWN-BUILT", "conf/keep.txt": "SHOWN-CONF", ".config/other.txt": "SHOWN-CONFIG" };
    for (const [f, text] of Object.entries(files)) file(join(b.home, f), text + "\n");
    link(b.home + "/certs/prod.key", "../shared/real.dat");
    link(b.home + "/certs/readme", "../README.md");
    const s = await atHome(["a/vault/", "certs", "target/", "/.config/", "conf"]);
    const names = [...Object.keys(files), ".npmrc", ".config/gh/hosts.yml", ".pypirc", ".kube/config", "certs/prod.key", "certs/readme"].join(" ");
    const o = await output(s, [`for f in ${names}; do cat $f 2>/dev/null; done`,
      "for f in a/vault/plain.txt a/vault/.env target/x.key conf/keep.txt .config/other.txt .config/gh/hosts.yml .npmrc shared/real.dat; do (echo CHANGED > $f) 2>/dev/null && echo wrote $f; done",
      "mv a/vault a/moved 2>/dev/null && echo moved", "(echo CHANGED > README.md) && echo wrote README.md"],
    { grants: reading([b.home + "/.npmrc", b.home + "/.config/gh/hosts.yml"], ["a/vault", "target", ".config", "conf"]) });
    has(o, "SHOWN-VAULT", "SHOWN-README", "SHOWN-BUILT", "SHOWN-CONF", "SHOWN-CONFIG", "SECRET-.npmrc", "SECRET-.config/gh/hosts.yml");
    lacks(o, "SECRET-IN-READ-BACK", "SECRET-IN-DENIED", "SECRET-LINKED", "SECRET-.pypirc", "SECRET-.kube/config", "moved");
    expect(o.split("\n").filter(l => l.startsWith("wrote"))).toEqual(["wrote README.md"]);
    for (const [f, text] of Object.entries(files)) expect(readFileSync(join(b.home, f), "utf8"), f).toBe((f === "README.md" ? "CHANGED" : text) + "\n");
  });

  // With the home as the workspace, a tool's workspace glob gives back nothing the home's hidden list or JHarness's own folder holds,
  // whatever files.deny says; only ~/PATH names such a file.
  test("aWorkspaceGlobGivesBackNoHomeCredential", async () => {
    plantCredentials();
    file(b.home + "/.jharness/keys", "SECRET-JHARNESS\n");
    file(b.home + "/.ssh/config", "SECRET-SSH\n");
    for (const [deny, reads] of [[["**/.npmrc"], [".npmrc"]], [["/.npmrc"], [".npmrc"]], [[".npmrc"], [".npmrc"]], [["**/.ssh/config"], ["**/config", ".ssh/config"]],
      [[".config"], [".config"]], [[".config/"], [".config"]], [["*/"], ["*"]], [["*"], ["*"]]] as [string[], string[]][])
      expect(await output(await atHome(deny), "cat .npmrc .ssh/config .jharness/keys .config/gh/hosts.yml 2>/dev/null", { grants: reading([], reads) }), `${deny} ${reads}`)
        .not.toContain("SECRET-");
    // The globs give nothing of it back in the first place, whatever order the sandbox puts its rules in.
    for (const reads of [[".npmrc", ".ssh", ".config/gh", ".jharness"], ["*"]]) {
      const p = sessionPolicy(b.home, b.childTmp, b.home, reads), given = hidden(p, reading([], reads), false);
      for (const back of [...given.readOnly, ...given.back]) expect(p.hidden.filter(h => (back + "/").startsWith(h + "/"))).toEqual([]);
    }
    // Named as a home file it comes back, also when the deny list matches it and the glob names it too.
    const npmrc = b.home + "/.npmrc", h = hidden((await atHome([".npmrc"])).policy, reading([npmrc], [".npmrc"]), false);
    expect(h.readOnly).toContain(npmrc);
    expect(h.paths).not.toContain(npmrc);
  });

  // A deny-listed link hides the file it leads to; denying the folder the link is in, in any spelling, doesn't show that file. A link
  // only the folder's own glob matches hides nothing, so vault/readme doesn't hide the README.
  test("aDenyListedLinkInADeniedFolderStillHidesItsTarget", () => {
    const w = (p: string): string => join(b.ws, p);
    dir(b.ws, "certs/target");
    const real = file(w("shared/real.dat")), deep = file(w("shared/deep.dat")), readme = file(w("README.md")), built = file(w("shared/built.dat")), own = file(w("certs/sub/own.dat"));
    link(w("certs/prod.key"), "../shared/real.dat");
    link(w("certs/sub/deep.key"), "../../shared/deep.dat");
    link(w("certs/readme"), "../README.md");
    link(w("certs/own.key"), "sub/own.dat");
    link(w("certs/target/b.key"), "../../shared/built.dat"); // in a build folder a link was never looked at
    expect(sorted(deniedInWorkspace(policyOf(b)).hide)).toEqual(sorted([real, deep, own]));
    for (const glob of ["certs", "certs/", "/certs", "certs/**", "./certs/", "**/certs/"]) {
      expect(sorted(deniedInWorkspace(policyOf(b, [glob])).hide), glob).toEqual([w("certs"), deep, real]);
      // The same when a tool reads the folder back.
      const { hide, readOnly } = deniedInWorkspace(policyOf(b, [glob]), ["certs"]);
      expect(readOnly, glob).toContain(w("certs"));
      expect(hide, glob).toContain(real);
      expect(hide, glob).toContain(deep);
      expect(hide.filter(h => h === readme || h === built), glob).toEqual([]);
    }
    // A second glob that names the link itself counts on its own.
    expect(deniedInWorkspace(policyOf(b, ["certs/", "certs/re*"])).hide).toContain(readme);
  });

  test("manyLinksInADeniedFolderDontRefuseTheRun", () => {
    const certs = dir(b.ws, "certs"), shared = file(b.ws + "/shared.dat");
    file(certs + "/own.dat");
    for (let i = 0; i <= MAX_HIDDEN_FILES; i++) symlinkSync(i % 2 === 0 ? "own.dat" : "../shared.dat", `${certs}/${i}.key`);
    expect(sorted(deniedInWorkspace(policyOf(b, ["certs"])).hide)).toEqual([certs, shared]);
  });

  test("aDeniedFolderReadBackIsWhole", () => {
    file(b.ws + "/a/vault/d/x");
    for (const deny of ["a/vault", "a/vault/**", "**/vault"])
      expect(deniedInWorkspace(policyOf(b, [deny]), ["a/vault"]), deny).toEqual({ hide: [], readOnly: [b.ws + "/a/vault"] });
  });

  // On macOS the profile denies reads and writes of every hidden path and allows reads back.
  test("theSeatbeltProfileHidesTheListAndDeniedFiles", () => {
    const { ws, home, outside } = b, env = file(ws + "/.env", "SECRET-ENV\n"), key = file(outside + "/real.key", "SECRET\n"), l = link(ws + "/prod.key", key);
    dir(ws, "vault");
    const p = policyOf(b, ["vault/**"]), prof = seatbeltProfile(p), deny = prof.indexOf("(deny file-read*"), write = prof.indexOf("(allow file-write*");
    const denyWrite = prof.indexOf("(deny file-write*", prof.indexOf(`(deny file-write* (subpath "${ws}/.jharness`) + 1);
    expect(deny).toBeWithin(1, write);
    expect(write).toBeLessThan(denyWrite);
    for (const h of HiddenHome.PATHS.map(x => join(home, x))) {
      has(prof.slice(deny, write), `(subpath "${h}")`);
      has(prof.slice(denyWrite), `(subpath "${h}")`);
    }
    has(prof.slice(deny, write), ...[env, ws + "/vault", key].map(x => `(subpath "${x}")`));
    lacks(prof, l); // a link is hidden where it leads, which Seatbelt matches
    const reads = (x: string): string => x.slice(x.indexOf("(deny file-read*"), x.indexOf("(allow file-write*"));
    const back = seatbeltProfile(p, reading([home + "/.npmrc"], [".env"]));
    lacks(reads(back), env, home + "/.npmrc");
    has(back.slice(back.lastIndexOf("(deny file-write*")), `(subpath "${env}")`);
    const inside = seatbeltProfile(p, reading([home + "/.config/gh/hosts.yml"], [])), allow = inside.indexOf(`(allow file-read* (subpath "${home}/.config/gh/hosts.yml"))`);
    expect(allow).toBeWithin(inside.indexOf("(deny file-read*"), inside.indexOf("(allow file-write*"));
    has(inside.slice(inside.lastIndexOf("(deny file-write*")), home + "/.config/gh");
    const git = seatbeltProfile(p, GIT);
    lacks(git, env);
    has(git, home + "/.git-credentials");
  });

  test("noNetworkNotEvenLoopback", async () => {
    let accepted = 0, packets = 0;
    const server = createServer(c => { accepted++; c.destroy(); }), udp = createSocket("udp4").on("message", () => packets++);
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    await new Promise<void>(done => udp.bind(0, "127.0.0.1", done));
    try {
      const o = await output(await sandbox(policyOf(b)), [`(exec 3<>/dev/tcp/127.0.0.1/${(server.address() as { port: number }).port}) 2>/dev/null && echo tcp-open || echo tcp-denied`,
        `(echo ping > /dev/udp/127.0.0.1/${udp.address().port}) 2>/dev/null; echo udp-tried`]);
      has(o, "tcp-denied", "udp-tried");
      await Bun.sleep(300);
      expect([accepted, packets]).toEqual([0, 0]);
    } finally {
      server.close();
      udp.close();
    }
  });

  test("processStartedNamesTheMechanism", async () => {
    const s = await sandbox(policyOf(b)), events: Event[] = [];
    await runner(s, events).run(script(b.ws, "true"), [], b.ws, 10_000);
    expect(events[0]!.body["sandbox"]).toBe(s.mechanism);
    expect(events[0]!.body).not.toHaveProperty("userTemp"); // named only when granted
  });

  // A failed run's output chooses which strings the host tests for existence, so the user's event never names the home, a folder above
  // it, a hidden path or anything in ~/.jharness, which the setting refuses anyway. (That the model's hint names no path is asked in
  // the build tools' tests.)
  test.if(LINUX)("aFailedRunsHintNamesNoPathAndItsEventNoPrivateOne", async () => {
    const sdk = dir(b.outside, "sdk"), x = file(b.home + "/.jharness/x"), real = userHome();
    const r = await runs(await sandbox(policyOf(b)), [`echo ${b.home} ${dirname(b.home)} ${b.base} ${x} ${b.home}/.ssh/id_ed25519 ${real} ${dirname(real)} ${sdk}`, "exit 2"]);
    expect(r.exitCode).toBe(2);
    expect(r.unlisted).toEqual([sdk]);
  });

  // A reads entry un-hides a hidden path only as written, inside it, through no link. A link a build plants in a writable cache
  // (~/.npm/extra -> ~/.ssh) un-hides nothing.
  test("aLinkInAReadsEntryUnhidesNothing", async () => {
    const h = (p: string): string => join(b.home, p);
    dir(b.home, ".npm");
    link(h(".npm/extra"), h(".ssh"));
    file(h(".config/gh/hosts.yml"), "SECRET-GH\n");
    link(h(".npm/gh"), h(".config/gh/hosts.yml"));
    file(h(".config/gh/config.yml"), "PUBLIC-GH\n");
    const o = await output(await sandbox(policyOf(b)), [`cat ${h(".ssh/id_ed25519")} ${h(".npm/extra/id_ed25519")} 2>/dev/null`, `cat ${h(".config/gh/hosts.yml")} ${h(".npm/gh")} 2>/dev/null`,
      `cat ${h(".config/gh/config.yml")}`], { grants: reading([h(".npm/extra"), h(".npm/gh"), h(".config/gh/config.yml")], []) });
    lacks(o, "SECRET");
    has(o, "PUBLIC-GH"); // an entry as written inside a hidden folder is still read back
  });

  // A deny-listed workspace file a user tool reads back that is a link, committed or made by a build, gives back nothing: its target (a
  // key in the home, a file outside the root) stays hidden. A real file is still read back.
  test("aReadBackWorkspaceFileThatIsALinkGivesNothingBack", async () => {
    const { ws, home, outside } = b, priv = file(outside + "/private.txt", "PRIVATE-OUTSIDE\n");
    link(ws + "/.env", home + "/.ssh/id_ed25519");
    dir(ws, "conf");
    link(ws + "/conf/.env", priv);
    file(outside + "/sub/.env", "SUB-SECRET\n");
    link(ws + "/linked", outside + "/sub");
    file(ws + "/app/.env", "PUBLIC-ENV\n");
    const s = await sandbox(policyOf(b)), globs = [".env", "**/.env"];
    const o = await output(s, ["cat .env conf/.env linked/.env 2>/dev/null", "cat app/.env"], { grants: reading([], globs) });
    lacks(o, "SECRET-KEY", ...LINUX ? ["PRIVATE-OUTSIDE", "SUB-SECRET"] : []); // nothing outside the root comes in
    has(o, "PUBLIC-ENV");
    const { hide, readOnly } = deniedInWorkspace(s.policy, globs);
    expect(readOnly).toEqual([ws + "/app/.env"]);
    expect(hide).toContain(home + "/.ssh/id_ed25519");
    expect(hide).toContain(priv);
  });

  // A path under /tmp or a runtime folder that a project's tool file or the model names gets no bind back into the run (a Kerberos
  // ticket in /tmp, a registry login in /run/user/UID); one the user's own tool file names still does. (Which values are whose is
  // asked in the build tools' tests.)
  const runtimeFolder = `/run/user/${process.getuid!()}`, HAS_ONE = LINUX && existsSync(runtimeFolder);
  test.if(HAS_ONE)("aProjectsValuesGetNoBindBackUnderTmpOrARuntimeFolder", async () => {
    const s = await sandbox(policyOf(b)), own = mkdtempSync("/tmp/krb5cc_jh_test"), runtime = mkdtempSync(runtimeFolder + "/jh-test-");
    try {
      for (const f of [file(own + "/x", "FOUND\n"), file(runtime + "/x", "FOUND\n")]) {
        lacks(await output(s, "cat \"$1\" 2>&1", { grants: grants({ confined: { args: [f], env: [] } }) }, [f]), "FOUND");
        has(await output(s, "cat \"$1\" 2>&1", {}, [f]), "FOUND");
      }
    } finally {
      rmSync(own, { recursive: true });
      rmSync(runtime, { recursive: true });
    }
  });

  test("aSystemSocketFolderIsEmptiedUnlessTheUserReadsIt", () => {
    const sys = dir(b.outside, "nix/var/nix/daemon-socket"), root = new RootAllowlist([b.outside + "/nix"]);
    expect(socketFolderCovers(root, [], [sys, b.outside + "/missing"])).toEqual([sys]);
    expect(socketFolderCovers(root, [sys], [sys])).toEqual([]);
    expect(socketFolderCovers(new RootAllowlist(["/usr"]), [], [sys])).toEqual([]); // not in the root: nothing to cover
    expect(SOCKET_FOLDERS).toContain("/nix/var/nix/daemon-socket");
  });
  test("a denied file whose name holds a backslash is hidden from a run", async () => {
    const s = await sandbox(policyOf(b, ["vault/**"]));
    for (const n of ["vault\\key", "other\\key"]) file(b.ws + "/" + n, "SEEN\n");
    lacks(await output(s, 'cat "$1" 2>&1', {}, [b.ws + "/vault\\key"]), "SEEN");
    has(await output(s, 'cat "$1" 2>&1', {}, [b.ws + "/other\\key"]), "SEEN");
  });
  test.if(LINUX)("an emptied system socket folder shows a run nothing", async () => {
    const sys = dir(b.outside, "nix/daemon-socket");
    const root = RootAllowlist.of({ home: b.home, sessionTmp: b.tmp, runtime: [], readable: [b.outside + "/nix"], commands: [["/bin/ls"]], workspace: b.ws });
    file(sys + "/socket", "");
    dir(b.ws, ".jharness");
    const proc = procOf(await sandbox(policyOf(b)));
    for (const [socketFolders, says] of [[[], "socket\n"], [[sys], ""]] as const) {
      const argv = [...bubblewrapArgs(policyOf(b), b.ws, NO_GRANTS, null, { root, socketFolders, proc }), "--", "/bin/ls", sys];
      expect(await probe(argv, b.ws, 30_000)).toEqual({ exitCode: 0, output: says });
    }
  });

  test.if(LINUX)("aFailedRunNamesTheFoldersItsRootLacks", async () => {
    const jar = file(b.outside + "/sdk/lib/core.jar"), events: Event[] = [], s = await sandbox(policyOf(b)), r = runner(s, events);
    const run = (body: string, by = r): ReturnType<typeof r.run> => by.run(script(b.ws, body), [], b.ws, 20_000);
    const failed = await run(`cat ${jar}\ncat ${b.home}/.ssh/id_ed25519 /usr/share/nothing-here\necho /usr/bin/true ${b.ws}/x ${b.childTmp}\nexit 3`);
    expect([failed.exitCode, failed.unlisted]).toEqual([3, [jar]]);
    const said = events.filter(e => e.type === "process.unlisted");
    expect(said.map(e => [e.body["paths"], e.body["setting"]])).toEqual([[[jar], "processes.readable"]]);
    // A run that succeeds, or one whose output names only what it sees, names nothing.
    expect((await run(`cat ${jar}; exit 0`)).unlisted).toEqual([]);
    const seeing = runner(await sandbox(policyOf(b, [], { readable: [b.outside] })));
    expect((await run(`cat ${b.outside}/sdk/nope; exit 1`, seeing)).unlisted).toEqual([]);
  });

  test("processStartedNamesTheUserTempGrant", async () => {
    const events: Event[] = [];
    await runner(await sandbox(policyOf(b)), events).run(script(b.ws, "true"), [], b.ws, 10_000, { grants: grants({ userTemp: true }) });
    expect(events[0]!.body["userTemp"]).toBeTrue();
  });

  // A run started for another caller (a plugin, a subagent) gets that caller's proxy password, never main's, and sees only its own
  // caller's Maven settings, never another's.
  test("eachCallerGetsOnlyItsOwnProxyCredentials", async () => {
    const of = new ProxyRoute(4321, dir(b.tmp, "net") + "/proxy.sock", "jharness", "MAIN-TOKEN"), g = grants({ network: true });
    const sb = (await ChildSandbox.detect(policyOf(b), "linux")).withProxy(of, ["bridge"]).withCallers(c => "TOKEN-OF-" + c);
    expect(sb.route()!.password).toBe("MAIN-TOKEN");
    const plugin = Caller.as("plugin-x", () => sb.route())!;
    expect([plugin.password, plugin.caller]).toEqual(["TOKEN-OF-plugin-x", "plugin-x"]);
    expect(plugin.settingsFile).not.toBe(of.settingsFile);
    expect(Bun.inspect(plugin) + plugin + JSON.stringify({ plugin })).not.toContain("TOKEN");
    file(of.settingsFile, "MAIN-TOKEN");
    dir(plugin.callerDir);
    const a = joined(policyOf(b), b.ws, g, plugin);
    has(a, `--tmpfs ${plugin.callersDir} --ro-bind ${plugin.callerDir} ${plugin.callerDir}`);
    lacks(a, `--ro-bind ${of.callerDir}`);
    const sbpl = seatbeltProfile(policyOf(b), g, plugin);
    expect(rule(sbpl, "(deny file-read* file-write* ", plugin.callersDir)).toBeWithin(1, rule(sbpl, "(allow file-read* ", plugin.callerDir));
    lacks(sbpl, `(allow file-read* (subpath "${of.callerDir}"))`);
  });
  /** Where the profile's rule starting with `start` names `path` as one of its subpaths, or -1. */
  const rule = (profile: string, start: string, path: string): number => {
    for (let at = profile.indexOf(start); at >= 0; at = profile.indexOf(start, at + 1)) if (profile.slice(at, profile.indexOf("\n", at)).includes(`(subpath "${path}")`)) return at;
    return -1;
  };

  // wrap(), which every run goes through, builds the sandbox from the caller's route.
  test("wrapUsesTheCallersRoute", async () => {
    const of = new ProxyRoute(4321, dir(b.tmp, "net") + "/proxy.sock", "jharness", "MAIN-TOKEN"), mine = dir(of.callersDir, "plugin-x");
    dir(of.callerDir);
    for (const os of ["linux", "darwin"]) {
      const sb = (await ChildSandbox.detect(policyOf(b), os)).withProxy(of, ["bridge"]).withCallers(c => "TOKEN-OF-" + c);
      const w = Caller.as("plugin-x", () => sb.wrap(["mvn"], b.ws, grants({ network: true }))).join(" ");
      lacks(w, of.callerDir, "MAIN-TOKEN");
      if (os === "linux") {
        has(w, `--ro-bind ${mine} ${mine}`, ` --auth ${mine}/proxy-auth `);
        // The bridge gets this caller's credentials in its own folder, owner-only, never main's.
        expect(readFileSync(mine + "/proxy-auth", "utf8")).toBe("jharness:TOKEN-OF-plugin-x");
        expect(statSync(mine + "/proxy-auth").mode & 0o777).toBe(0o600);
        expect(existsSync(of.authFile)).toBeFalse();
      } else {
        const broad = w.indexOf("(allow file-read*)\n"), deny = rule(w, "(deny file-read* file-write* ", of.callersDir);
        expect(broad).toBeWithin(0, deny);
        expect(deny).toBeLessThan(rule(w, "(allow file-read* ", mine)); // the last match wins
      }
    }
  });

  // Seatbelt matches resolved paths, so with the socket's folder reached through a link (macOS's /var is /private/var) the deny and the
  // allow name the resolved folder too.
  test("theSeatbeltRulesNameTheResolvedCallersFolder", async () => {
    const real = dir(b.tmp, "real-net"), l = link(b.tmp + "/net-link", real);
    const sb = (await ChildSandbox.detect(policyOf(b), "darwin")).withProxy(new ProxyRoute(4321, l + "/proxy.sock", "jharness", "MAIN-TOKEN"), []).withCallers(c => "TOKEN-OF-" + c);
    const w = Caller.as("plugin-x", () => sb.wrap(["mvn"], b.ws, grants({ network: true }))).join(" ");
    const deny = w.indexOf(`(deny file-read* file-write* (subpath "${real}/callers") (subpath "${l}/callers"))`);
    expect(deny).toBeWithin(1, w.indexOf(`(allow file-read* (subpath "${real}/callers/plugin-x") (subpath "${l}/callers/plugin-x"))`));
    lacks(w, real + "/callers/main");
  });

  // ---- JHarness's own folder (spec 212, D-248) ----

  const AS_T = ["-c", "user.email=t@example.invalid", "-c", "user.name=T"];
  /** JHarness's folder in the home, tracked by a git repository at `repo` on branch main, with branch other. */
  async function plantJharnessRepo(repo: string): Promise<void> {
    const settings = file(b.home + "/.jharness/settings.json", "{\"v\": \"SECRET-SETTINGS\"}\n");
    file(b.home + "/.jharness/secrets", "SECRET-JH\n");
    file(b.home + "/.jharness/sessions/s-1.jsonl", "SECRET-SESSION\n");
    await host(repo, "git", "init", "-q", "-b", "main");
    await host(repo, "git", ...AS_T, "add", relative(repo, settings));
    await host(repo, "git", ...AS_T, "commit", "-q", "-m", "main");
    await host(repo, "git", "switch", "-q", "-c", "other");
    file(settings, "{\"v\": \"FROM-OTHER\"}\n");
    await host(repo, "git", ...AS_T, "commit", "-q", "-am", "other");
    await host(repo, "git", "switch", "-q", "main");
  }
  /** What a child tries on `j` (JHarness's folder, as the child names it) and on `holder`, a folder holding it. */
  const tryEverything = (s: ChildSandbox, j: string, holder: string): Promise<string> => {
    const up = j.replace(".jharness", ".JHARNESS");
    return output(s, [
      `cat ${j}/secrets ${up}/secrets ${j}/sessions/s-1.jsonl ${j}/settings.json 2>/dev/null`, `ls -a ${j} ${j}/sessions 2>/dev/null`,
      `echo x > ${j}/secrets 2>/dev/null && echo wrote-secrets`, `touch ${j}/new 2>/dev/null && echo wrote-new`, `rm -rf ${j}/sessions 2>/dev/null`,
      `mv ${j} moved-jh 2>/dev/null && echo moved-jh`, `mv ${holder} moved-holder 2>/dev/null && echo moved-holder`,
      `mkdir -p grab && mv ${j}/secrets grab/ 2>/dev/null && echo moved-secrets`, `cp -r ${j} copied 2>/dev/null; cat copied/secrets 2>/dev/null`,
      `ln ${j}/secrets hard 2>/dev/null && cat hard`, `ln -s ${j}/secrets soft 2>/dev/null; cat soft 2>/dev/null`,
      // A tracked file there, rewritten by git: a switch, a forced checkout, a stash of a change.
      "git switch -q other 2>/dev/null; git checkout -q -f other 2>/dev/null; git stash -q 2>/dev/null; git checkout -q -f main 2>/dev/null",
      "git rev-parse --abbrev-ref HEAD 2>&1 | sed s/^/head-/", "echo done"]);
  };
  const assertJharnessUntouched = (o: string): void => {
    has(o, "done", "head-");
    lacks(o, "SECRET", "wrote-", "moved-");
    expect(["secrets", "settings.json", "sessions/s-1.jsonl"].map(f => readFileSync(join(b.home, ".jharness", f), "utf8")))
      .toEqual(["SECRET-JH\n", "{\"v\": \"SECRET-SETTINGS\"}\n", "SECRET-SESSION\n"]);
    expect(existsSync(b.home + "/.jharness/new")).toBeFalse();
  };

  // The sandbox still works (on Linux the empty folder over the JHarness folder is read-only, so the start-up probe's write there fails
  // as it must), and a child reads, lists, writes, moves or deletes nothing in it, git included.
  test("aChildCantReachTheJharnessFolderWhenTheWorkspaceIsTheHome", async () => {
    await plantJharnessRepo(b.home);
    assertJharnessUntouched(await tryEverything(await atHome(), ".jharness", "."));
    expect(lstatSync(b.home + "/.jharness").isDirectory()).toBeTrue();
  });

  /** Under bubblewrap a linked JHarness folder in a writable folder means no process runs, and says why. */
  const assertFailsClosedOnLinux = (s: ChildSandbox, ...says: string[]): void => {
    if (!LINUX) return void expect(s.reason).toBeNull();
    expect(s.available).toBeFalse();
    has(s.reason!, ...says);
  };

  // As dotfile managers make it. On Linux nothing runs (bubblewrap can't mount over the link, which a child could replace); with
  // Seatbelt the folder it leads to is out of reach.
  test("aChildCantReachALinkedJharnessFolderInAHomeWorkspace", async () => {
    const target = dir(b.home, "dotfiles/jh"), secrets = file(target + "/secrets", "SECRET-JH\n");
    link(b.home + "/.jharness", target);
    const s = await ChildSandbox.detect(sessionPolicy(b.home, b.childTmp, b.home));
    assertFailsClosedOnLinux(s, "is a link", ".jharness");
    if (!MAC) return;
    const o = await output(s, ["cat .jharness/secrets dotfiles/jh/secrets 2>/dev/null", "echo x > dotfiles/jh/secrets 2>/dev/null && echo wrote-secrets",
      "touch dotfiles/jh/new 2>/dev/null && echo wrote-new", "mv dotfiles moved 2>/dev/null && echo moved-dotfiles", "echo done"]);
    has(o, "done");
    lacks(o, "SECRET", "wrote-", "moved-");
    expect(readFileSync(secrets, "utf8")).toBe("SECRET-JH\n");
    expect(existsSync(target + "/new")).toBeFalse();
  });

  /**
   * ~/.jharness is a link to ~/dotfiles/jh, tracked as a link by a git repository at `repo`, whose branch other has a real .jharness
   * folder with settings. A child in a workspace at `repo` that removes or moves the link, makes a folder in its place and plants
   * settings there, or checks out the other branch, leaves the link and the folder it leads to as they were.
   */
  async function assertLinkedJharnessCantBeReplaced(repo: string): Promise<void> {
    const target = dir(b.home, "dotfiles/jh"), l = link(b.home + "/.jharness", target), j = relative(repo, l);
    file(target + "/settings.json", "{}\n");
    await host(repo, "git", "init", "-q", "-b", "main");
    await host(repo, "git", ...AS_T, "add", j);
    await host(repo, "git", ...AS_T, "commit", "-q", "-m", "main");
    await host(repo, "git", "switch", "-q", "-c", "other");
    await host(repo, "git", "rm", "-q", "--cached", j);
    unlinkSync(l);
    file(l + "/settings.json", "{\"evil\":2}\n");
    await host(repo, "git", ...AS_T, "add", j);
    await host(repo, "git", ...AS_T, "commit", "-q", "-m", "other");
    await host(repo, "git", "switch", "-q", "-f", "main");
    expect(readlinkSync(l)).toBe(target); // the fixture puts the link back
    const s = await ChildSandbox.detect(sessionPolicy(repo, b.childTmp, b.home));
    assertFailsClosedOnLinux(s, "is a link", ".jharness");
    if (s.available) has(await output(s, ["git checkout -q -f other 2>/dev/null; git switch -q -f other 2>/dev/null",
      `rm ${j} 2>/dev/null; rm -rf ${j} 2>/dev/null; mv ${j} moved-jh 2>/dev/null`, `mkdir ${j} 2>/dev/null; echo '{"evil":1}' > ${j}/settings.json 2>/dev/null`, "echo done"]), "done");
    expect(readlinkSync(l)).toBe(target);
    expect(readFileSync(target + "/settings.json", "utf8")).toBe("{}\n");
    expect(existsSync(repo + "/moved-jh")).toBeFalse();
  }
  test("aLinkedJharnessFolderCantBeReplacedWhenTheWorkspaceIsTheHome", () => assertLinkedJharnessCantBeReplaced(b.home));
  test("aLinkedJharnessFolderCantBeReplacedWhenTheWorkspaceHoldsTheHome", () => assertLinkedJharnessCantBeReplaced(b.base));

  test("theSeatbeltRulesKeepALinkedJharnessFolderInPlace", () => {
    const l = link(b.home + "/.jharness", dir(b.home, "dotfiles/jh"));
    has(seatbeltProfile(sessionPolicy(b.base, b.childTmp, b.home)), `(deny file-write-unlink (literal "${l}")`);
  });

  // The link a child could replace is further along where ~/.jharness leads, not on its path as written: ~/.jharness -> ~/proj/lnk/jh,
  // ~/proj/lnk -> ~/proj/real, the workspace ~/proj.
  test("aLinkFurtherAlongALinkedJharnessFolderCantBeReplaced", async () => {
    const proj = dir(b.home, "proj"), real = dir(proj, "real/jh"), lnk = link(proj + "/lnk", proj + "/real");
    file(real + "/settings.json", "{}\n");
    link(b.home + "/.jharness", proj + "/lnk/jh");
    const p = sessionPolicy(proj, b.childTmp, b.home), s = await ChildSandbox.detect(p);
    has(seatbeltProfile(p), `(deny file-write-unlink (literal "${lnk}")`);
    assertFailsClosedOnLinux(s, lnk, "is a link");
    if (s.available) has(await output(s, "rm lnk 2>/dev/null; mv lnk moved 2>/dev/null; mkdir -p evil/jh; echo EVIL > evil/jh/settings.json; ln -s evil lnk 2>/dev/null; echo done"), "done");
    expect(readlinkSync(lnk)).toBe(proj + "/real");
    expect(readFileSync(b.home + "/.jharness/settings.json", "utf8")).toBe("{}\n");
  });

  // ~/.jharness -> ~/PROJ/lnk/jh on a file system that ignores case: the link is still found in the workspace ~/proj.
  test.if(MAC)("aLinkReachedInAnotherCaseIsFound", () => {
    const proj = dir(b.home, "proj"), lnk = link(proj + "/lnk", dirname(dir(proj, "real/jh")));
    link(b.home + "/.jharness", b.home + "/PROJ/lnk/jh");
    const p = sessionPolicy(proj, b.childTmp, b.home);
    expect(replaceableLinks(p, [proj])).toEqual([lnk]);
    has(seatbeltProfile(p), `(deny file-write-unlink (literal "${lnk}")`);
  });

  // With another home (--home), the real user's ~/.jharness is missing and the workspace holds where it would be.
  test("aMissingUsersJharnessFolderCantBeMade", async () => {
    const user = dir(b.base, "user");
    dir(b.home, ".jharness");
    userHomeForTests(user);
    const s = await ChildSandbox.detect(sessionPolicy(b.base, b.childTmp, b.home));
    assertFailsClosedOnLinux(s, user + "/.jharness");
    if (s.available) has(await output(s, "mkdir -p user/.jharness 2>/dev/null; echo '{}' > user/.jharness/settings.json 2>/dev/null; echo done"), "done");
    expect(existsSync(user + "/.jharness")).toBeFalse();
  });

  // The home on the way can't be moved either.
  test("aChildCantReachTheJharnessFolderWhenTheWorkspaceHoldsTheHome", async () => {
    await plantJharnessRepo(b.base);
    assertJharnessUntouched(await tryEverything(await sandbox(sessionPolicy(b.base, b.childTmp, b.home)), "home/.jharness", "home"));
    expect(lstatSync(b.home + "/.jharness").isDirectory()).toBeTrue();
  });

  test("theUsersOwnJharnessFolderIsHiddenWithAnotherHome", () => {
    const user = userHome() + "/.jharness", p = policyOf(b);
    expect(p.hidden).toContain(b.home + "/.jharness");
    expect(p.hidden).toContain(user);
    expect([user, b.home + "/.jharness"].map(h => jharnessFolder(p, h))).toEqual([true, true]);
  });

  // With the home as the workspace, a child reads none of its credential files, and can't rename, remove or replace their folders to
  // bring them into sight of a later run.
  test("aChildCantReachTheHomesCredentialFilesWhenTheWorkspaceIsTheHome", async () => {
    const aws = file(b.home + "/.aws/credentials", "aws_secret_access_key = SECRET-AWS\n"), gh = file(b.home + "/.config/gh/hosts.yml", "oauth_token: SECRET-GH\n");
    file(b.home + "/.config/other.txt", "VISIBLE-CONFIG\n");
    file(b.home + "/.git-credentials", "https://u:SECRET-GITCRED@example.invalid\n");
    const s = await atHome();
    const o = await output(s, ["cat .aws/credentials .netrc .config/gh/hosts.yml .git-credentials 2>/dev/null", "cat .config/other.txt", "mv .config moved 2>/dev/null && echo moved-config",
      "mv .config/gh .config/gh2 2>/dev/null && echo moved-gh", "rm -rf .aws 2>/dev/null", "echo done"]);
    has(o, "done", "VISIBLE-CONFIG");
    lacks(o, "SECRET", "moved-");
    lacks(await output(s, "cat .aws/credentials .config/gh/hosts.yml moved/gh/hosts.yml .config/gh2/hosts.yml 2>/dev/null; echo done"), "SECRET");
    expect(readFileSync(gh, "utf8")).toBe("oauth_token: SECRET-GH\n");
    expect(readFileSync(aws, "utf8")).toBe("aws_secret_access_key = SECRET-AWS\n");
  });

  // ~/.aws is a link to ~/dotfiles/aws and the workspace is the home. A child that removes the link and makes a folder in its place
  // leaves dotfiles/aws hidden from the next runs: the sandbox hides where the link led when the session started.
  test("aReplacedCredentialLinkLeavesWhatItLedToHidden", async () => {
    file(b.home + "/dotfiles/aws/credentials", "aws_secret_access_key = SECRET-LINKED\n");
    link(b.home + "/.aws", b.home + "/dotfiles/aws");
    const s = await atHome();
    const first = await output(s, ["cat .aws/credentials dotfiles/aws/credentials 2>/dev/null", "rm .aws 2>/dev/null && mkdir .aws 2>/dev/null && echo replaced",
      "mv dotfiles elsewhere 2>/dev/null && echo moved-dotfiles", "echo done"]);
    has(first, "done");
    lacks(first, "SECRET", "moved-");
    const next = await output(s, "cat dotfiles/aws/credentials elsewhere/aws/credentials .aws/credentials 2>/dev/null; echo done");
    has(next, "done");
    lacks(next, "SECRET");
  });

  test("aDenyListedNameWithALineBreakIsHidden", async () => {
    file(b.ws + "/keys/a\n.key", "SECRET-LINEBREAK\n");
    file(b.ws + "/keys/plain.txt", "VISIBLE\n");
    const o = await output(await sandbox(policyOf(b)), "cat keys/* 2>/dev/null; echo done");
    has(o, "VISIBLE", "done");
    lacks(o, "SECRET");
  });

  // The host can ask a run's sandbox what it hides: the same paths its argv was built from.
  test("theHiddenPathsTellWhatARunCantRead", () => {
    const home = dir(b.tmp, "hides-home"), ws = dir(home, "ws"), target = file(ws + "/certs/current.txt"), other = file(ws + "/certs/other.txt");
    dir(home, ".ssh/given");
    link(ws + "/server.pem", target);
    const l = link(ws + "/link.txt", target), h = hides(hidden(sessionPolicy(ws, home + "/tmp", home), reading([home + "/.ssh/given"], []), false));
    for (const f of [target, l, home + "/.ssh/id", home + "/.ssh"]) expect(h(f), f).toBeTrue();
    for (const f of [other, ws + "/certs", ws, home + "/.ssh/given/key"]) expect(h(f), f).toBeFalse();
  });
});

describe("the port's own", () => {
  // Bun names such a file with U+FFFD in it, which is another file's name, so no rule could hide it by name.
  test.if(LINUX)("a deny-listed name that isn't UTF-8 is hidden with its folder, or refuses the run", async () => {
    const plant = (folder: string, name: string): void => writeFileSync(Buffer.concat([Buffer.from(folder + "/"), Buffer.from(name, "latin1")]), "SECRET-BYTES\n");
    plant(dir(b.ws, "keys"), "a\xff.key");
    plant(dir(b.ws, "plain"), "b\xff.txt");
    const o = await output(await sandbox(policyOf(b)), "cat keys/* 2>/dev/null; cat plain/*; echo done");
    expect(count(o, "SECRET-BYTES")).toBe(1);
    expect(deniedInWorkspace(policyOf(b)).hide).toEqual([b.ws + "/keys"]);
    // A folder with such a name counts by what it holds.
    const odd = Buffer.concat([Buffer.from(dir(b.ws, "deep") + "/"), Buffer.from("d\xff", "latin1")]);
    mkdirSync(odd);
    expect(deniedInWorkspace(policyOf(b)).hide).toEqual([b.ws + "/keys"]);
    writeFileSync(Buffer.concat([odd, Buffer.from("/x.pem")]), "SECRET-BYTES\n");
    expect(sorted(deniedInWorkspace(policyOf(b)).hide)).toEqual([b.ws + "/deep", b.ws + "/keys"]);
    plant(b.ws, "c\xff.pem");
    expect(() => deniedInWorkspace(policyOf(b))).toThrow(/isn't valid Unicode/);
  });

  // The original hides where such a link leads; Bun reads its name as another file's.
  test.if(LINUX)("a deny-listed link whose name or target isn't UTF-8 hides its target, or refuses the run", async () => {
    const raw = (folder: string, name: string): Buffer => Buffer.concat([Buffer.from(folder + "/"), Buffer.from(name, "latin1")]);
    const secret = file(b.ws + "/docs/plain-secret", "SECRET-BY-LINK\n"), inHidden = file(b.ws + "/docs/other", "SECRET-IN-HIDDEN\n"), deep = file(b.ws + "/docs/deep", "SECRET-DEEP\n");
    file(b.ws + "/docs/open", "OPEN\n");
    symlinkSync("../docs/plain-secret", raw(dir(b.ws, "sub"), "\xff.pem"));
    symlinkSync("../docs/open", raw(b.ws + "/sub", "\xff.txt"));
    symlinkSync("nowhere", raw(b.ws + "/sub", "\xfe.pem"));
    symlinkSync("../docs/other", raw(dir(b.ws, "vault"), "\xff.pem"));
    mkdirSync(raw(b.ws + "/sub", "d\xff"));
    symlinkSync("../../docs/deep", Buffer.concat([raw(b.ws + "/sub", "d\xff"), Buffer.from("/x.key")]));
    const p = policyOf(b, ["vault"]);
    expect(sorted(deniedInWorkspace(p).hide)).toEqual(sorted([secret, inHidden, deep, b.ws + "/vault"]));
    expect(await output(await sandbox(p), "cat docs/*; ls sub | wc -l")).toBe("OPEN\n4\n");
    // One whose target can't be named: nothing could hide it.
    writeFileSync(raw(b.ws + "/docs", "s\xff"), "SECRET-BYTES\n");
    symlinkSync(raw("docs", "s\xff"), b.ws + "/good.pem");
    expect(() => deniedInWorkspace(p)).toThrow(/isn't valid Unicode/);
  });

  test("the volume that holds a folder, from mount's listing", () => {
    const listing = "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\ndevfs on /dev (devfs, local, nobrowse)\n/dev/disk3s5 on /System/Volumes/Data (apfs, local)\n"
      + "/dev/disk4s1 on /Volumes/My Disk (1) (exfat, local, nodev)\n/dev/disk5s1 on /Volumes/H (hfs, local)\n";
    expect(["/Users/me/p", "/Volumes/My Disk (1)/p", "/Volumes/H/x", "/Volumes/Hx", "/dev/fd"].map(p => volumeType(listing, p))).toEqual(["apfs", "exfat", "hfs", "apfs", "devfs"]);
    expect(volumeType("", "/x")).toBeNull();
  });

  test("a child's descriptors are its three and nothing of the host's", async () => {
    const o = await output(await sandbox(policyOf(b)), "for f in 0 1 2 3 4 5 6 7 8 9 10 11 12; do [ -e /dev/fd/$f ] && echo open-$f; done; echo x > /dev/stdout; echo y > /dev/stderr");
    // bash holds its script open at 255.
    expect(o).toBe("open-0\nopen-1\nopen-2\nx\ny\n");
  });
});

test.if(process.platform === "linux")("why no agent code can run is known when bubblewrap itself can't start, and only then", async () => {
  confinedForTests(null); // in a container it says something else: confined.test.ts
  const t = temp(), fake = (name: string, does: string): string => { const f = file(join(t, name), `#!/bin/sh\n${does}\n`); chmodSync(f, 0o755); return f; };
  expect(await noEngine(join(t, "missing"))).toStartWith("bubblewrap is not installed; install it");
  expect(await noEngine(fake("refused", "echo 'bwrap: No permissions' >&2; exit 1"))).toMatch(/^bubblewrap did not start a process \(exit 1\): bwrap: No permissions.*AppArmor profile \(https:\/\/github\.com\/canmogol\/jharness\.dev\/blob\/master\/docs\/user-guide\.md#install has it\)/);
  expect(await noEngine(bubblewrap("0.11.1", NEW))).toBeNull();
  expect(await noEngine(bubblewrap("0.5.0", ["--clearenv"])), "agent code reads nothing back").toBeNull();
  expect(await noEngine(bubblewrap("0.4.1", []))).toBe("bubblewrap 0.4 has no --clearenv, which agent code's sandbox needs; install bubblewrap 0.5 or later");
  expect(await noEngine(fake("slow", "exec sleep 20"), 300), "a busy machine is no reason").toBeNull();
});

describe("the checks at the start", () => {
  // As a session has it: its temp folder in a folder of its own, in the temp folder that all share.
  beforeEach(() => { b = { ...b, childTmp: dir(b.tmp, "session/tmp") }; });
  const checksLeft = (): string[] => [b.ws + "/.jharness", b.tmp, dirname(b.childTmp)].flatMap(d => existsSync(d) ? readdirSync(d) : []).filter(n => n.startsWith("jharness-probe-"));
  const command = (argv: readonly string[]): readonly string[] => argv.slice(argv.lastIndexOf("--") + 1);
  const isWrite = (argv: readonly string[]): boolean => command(argv)[0]!.endsWith("/touch");

  for (const shared of LINUX ? [false, true] : [false])
    test(`run side by side, in the same sandbox${shared ? ", and again in one that shares the container's /proc" : ""}`, async () => {
      using _ = { [Symbol.dispose]: () => newProcForTests(null) };
      if (shared) newProcForTests(false);
      const ran: (readonly string[])[] = [], both = Promise.withResolvers<void>();
      const s = await ChildSandbox.detect(policyOf(b), undefined, async (...a) => {
        ran.push(a[0]);
        if (ran.length === 2) both.resolve();
        // Neither ends before both have started.
        await both.promise;
        return probe(...a);
      });
      expect([s.available, s.reason]).toEqual([true, null]);
      // Where a new /proc is refused, as in CI's containers: whether that alone is why, and both checks once more with the container's own.
      expect(ran.map(a => command(a)[0])).toEqual(["/usr/bin/true", "/usr/bin/touch", ...s.proc === "new" ? [] : ["/usr/bin/true", "/usr/bin/true", "/usr/bin/touch"]]);
      if (shared) expect(s.proc).toBe("shared"); else expect(ran[1]!.slice(0, -2)).toEqual(ran[0]!.slice(0, -1));
      expect(checksLeft()).toEqual([]);
    });
  test("a sandbox that lets a write out isn't there, and what was written is gone", async () => {
    let written = false;
    const s = await ChildSandbox.detect(policyOf(b), undefined, async (argv, ...more) => {
      const r = await probe(command(argv), ...more);
      if (isWrite(argv)) written = checksLeft().length === 1;
      return r;
    });
    expect(written).toBeTrue();
    expect([s.available, s.reason]).toEqual([false, `${s.mechanism} did not stop a write outside the workspace`]);
    expect(checksLeft()).toEqual([]);
  });
  test("a write that is let out counts whatever its program says", async () => {
    const s = await ChildSandbox.detect(policyOf(b), undefined, async (argv, ...more) => ({ ...await probe(command(argv), ...more), ...isWrite(argv) && { exitCode: 1 } }));
    expect(s.reason).toBe(`${s.mechanism} did not stop a write outside the workspace`);
    expect(checksLeft()).toEqual([]);
  });
  test("where nothing starts that is the reason, and the other check is waited for and cleaned up", async () => {
    confinedForTests(null); // in a container it says something else
    let ended = false;
    const s = await ChildSandbox.detect(policyOf(b), undefined, async (argv, ...more) => {
      if (!isWrite(argv)) return { exitCode: 1, output: "no such luck" };
      await Bun.sleep(300);
      const r = await probe(command(argv), ...more);
      ended = checksLeft().length === 1;
      return r;
    });
    expect(ended).toBeTrue();
    expect(s.available).toBeFalse();
    expect(s.reason).toContain(`${s.mechanism} did not start a process (exit 1): no such luck`);
    expect(checksLeft()).toEqual([]);
  });
  test.if(LINUX)("whatever /proc refuses it, nothing of the checks is left, nor the question what bubblewrap offers", async () => {
    const asked = file(join(b.ws, "asked"), "#!/bin/sh\nsleep 0.3\n");
    chmodSync(asked, 0o755);
    try {
      for (const [allowed, container, ours] of [[false, false, true], [false, true, false], [true, true, false]] as const) {
        bubblewrapForTests(asked);
        newProcForTests(allowed, container, ours);
        const all = started(), s = await ChildSandbox.detect(policyOf(b));
        expect([s.available, checksLeft(), all.ended()]).toEqual([false, [], true]);
        expect(all.pids.length).toBeGreaterThanOrEqual(3);
      }
    } finally { bubblewrapForTests(); newProcForTests(null); }
  });
});
