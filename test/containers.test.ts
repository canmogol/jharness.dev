// The files of containers/ that a cluster's administrator copies (spec 247), against each other and the image. That the examples work is scripts/pod-check.py's, that
// the profiles hold scripts/container-check.py's and node-check.sh's.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanUp, file, temp } from "./support/help.ts";

afterEach(cleanUp);
const ROOT = join(import.meta.dir, ".."), text = (f: string): string => readFileSync(join(ROOT, f), "utf8");
interface Security { [k: string]: unknown; capabilities?: { drop?: string[]; add?: string[] }; seccompProfile?: { type: string; localhostProfile?: string }; appArmorProfile?: unknown }
interface Container { name: string; image: string; command?: string[]; args?: string[]; securityContext: Security; resources?: { limits?: { memory?: string } }; env?: { name: string; value?: string }[] }
interface Pod { nodeSelector?: Record<string, string>; automountServiceAccountToken?: boolean; securityContext?: Security; initContainers?: Container[]; containers: Container[];
  volumes?: Record<string, unknown>[] }
interface Thing { kind: string; metadata: { name: string }; spec?: Pod & { template?: { spec: Pod }; backoffLimit?: number }; data?: Record<string, string> }
const things = (f: string): Thing[] => [Bun.YAML.parse(text("containers/" + f))].flat() as Thing[],
  pod = (f: string): Pod => things(f).map(t => t.spec?.template?.spec ?? (t.kind === "Pod" ? t.spec! : null)).find(p => p !== null)!,
  each = (p: Pod): Container[] => [...p.initContainers ?? [], ...p.containers];
const OURS = ["kubernetes/job.yaml", "kubernetes/workspace.yaml", "check.yaml"], script = text("containers/install-node.sh");

describe("the pods that run JHarness", () => {
  for (const f of OURS) {
    test(`${f} has what the restricted standard asks, and the profiles by the names that the script gives them`, () => {
      const p = pod(f);
      expect(p.securityContext).toMatchObject({ runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: "Localhost", localhostProfile: "jharness.json" },
        appArmorProfile: { type: "Localhost", localhostProfile: "jharness" } });
      expect(script).toContain("seccomp=$kubelet/seccomp/jharness.json\nprofile=/etc/apparmor.d/jharness\n");
      expect(text("containers/jharness.apparmor")).toMatch(/^profile jharness /m);
      expect(p.nodeSelector).toEqual({ "jharness.dev/profiles": "1" });
      expect(script).toContain("jharness.dev/profiles=1");
      expect(p.automountServiceAccountToken).toBe(false);
      for (const c of each(p)) expect(c.securityContext, c.name).toEqual({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } });
      expect(p.containers.map(c => c.resources?.limits?.memory)).toEqual([f === "check.yaml" ? "1Gi" : "2Gi"]);
      expect(JSON.stringify(p.volumes), "memory that counts as the pod's").not.toContain("medium");
      expect(JSON.stringify(p.volumes), "the node's folders, and Docker's socket (D-152)").not.toContain("hostPath");
    });
    test(`the settings of ${f} are JSON, and name no key`, () => {
      const { data } = things(f).find(t => t.kind === "ConfigMap")!;
      for (const [name, t] of Object.entries(data!)) if (name.endsWith(".json")) expect(typeof JSON.parse(t), name).toBe("object");
      expect(text("containers/" + f)).not.toMatch(/sk-[\w-]+|value: .*KEY/);
    });
  }
  test("a Job is not tried again, and has a limit in money", () => {
    expect(things("kubernetes/job.yaml").find(t => t.kind === "Job")!.spec!.backoffLimit).toBe(0);
    expect(pod("kubernetes/job.yaml").containers[0]!.args).toContain("--max-cost");
  });
  test("what check.yaml replays is one reply in each line", () => {
    const { data } = things("check.yaml").find(t => t.kind === "ConfigMap")!;
    for (const f of ["replies", "spin"]) for (const l of data![f]!.trim().split("\n")) expect(JSON.parse(l), f).toEqual({ reply: expect.any(String) });
  });
  test("each example names the image by a version to fill in", () => {
    for (const f of [...OURS, "kubernetes/node-profiles.yaml"]) for (const c of each(pod(f))) expect(c.image, f).toBe("ghcr.io/canmogol/jharness:X.Y.Z");
  });
});
test("ending the workspace's pod deletes no project and no session", () => {
  const pvc = (f: string): string[] => things(f).filter(t => t.kind === "PersistentVolumeClaim").map(t => t.metadata.name);
  expect(pvc("kubernetes/workspace.yaml")).toEqual([]);
  expect(pvc("kubernetes/workspace-storage.yaml")).toEqual(things("kubernetes/workspace-storage.yaml").map(t => t.metadata.name));
  expect(pvc("kubernetes/workspace-storage.yaml")).toEqual(pod("kubernetes/workspace.yaml").volumes!.flatMap(v => (v["persistentVolumeClaim"] as { claimName: string } | undefined)?.claimName ?? []));
});
test("every pod gets onto the nodes that are kept for JHarness", () => {
  for (const f of [...OURS, "kubernetes/node-profiles.yaml"]) expect((pod(f) as unknown as { tolerations: unknown }).tolerations, f).toEqual([{ key: "jharness.dev/only", operator: "Exists" }]);
});
test("the kubelet's folder is marked wherever it is named", () => {
  const lines = text("containers/kubernetes/node-profiles.yaml").split("\n").filter(l => !l.startsWith("#"));
  expect(lines.filter(l => l.includes("/var/lib/kubelet")).map(l => l.endsWith(" # kubelet"))).toEqual([true, true, true]);
});
test("the pod that installs the profiles has two capabilities and no more, and what stays of it has none", () => {
  const p = pod("kubernetes/node-profiles.yaml"), [install] = p.initContainers!, [stays] = p.containers;
  expect(install!.securityContext).toMatchObject({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"], add: ["MAC_ADMIN", "SYS_CHROOT"] } });
  expect(install!.command).toEqual(["/usr/local/share/jharness/install-node.sh", "--root", "/node", "--kubelet", "/var/lib/kubelet"]);
  expect((install as unknown as { volumeMounts: unknown[] }).volumeMounts[0]).toEqual({ name: "node", mountPath: "/node", readOnly: true, recursiveReadOnly: "IfPossible" });
  expect(stays!.securityContext).toMatchObject({ runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } });
  expect(stays).not.toHaveProperty("volumeMounts");
  expect(p.automountServiceAccountToken).toBe(false);
  expect(text("containers/kubernetes/node-profiles.yaml")).not.toContain("privileged: true");
});
test("the form for AppArmor 3 lacks the two things that it can't read, and nothing else", () => {
  const [, abi, userns] = /sed -e '([^']+)' -e '([^']+)' "\$here\/jharness\.apparmor"/.exec(script)!, whole = text("containers/jharness.apparmor"),
    r = Bun.spawnSync(["sed", "-e", abi!, "-e", userns!, join(ROOT, "containers/jharness.apparmor")]), old = r.stdout.toString();
  expect(old.replace(/^#.*$/gm, "")).not.toMatch(/abi\/4|userns/);
  expect(old).toBe(whole.replace("\nabi <abi/4.0>,\n", "\nabi <abi/3.0>,\n").replace("\n  userns,\n", "\n"));
  expect(old).not.toBe(whole);
  // The rule that Debian 12's parser needs: what isn't allowed by its kind is denied by it.
  expect(whole).toMatch(/^ {2}mount fstype=\(tmpfs,proc,devpts\),\n {2}deny mount fstype=\{/m);
  expect(whole.match(/^ {2}(mount|remount)\b.*/gm)!.filter(l => !/options=|fstype=/.test(l)), "a rule for every mount").toEqual([]);
});
test("the deny rule for mounts matches every kind but the three", () => {
  const kinds = /deny mount fstype=\{(.*)\}\*\*,/.exec(text("containers/jharness.apparmor"))![1]!, denied = new RegExp(`^(?:${kinds.replaceAll(",", "|").replaceAll("?", ".")}).*$`, "s");
  for (const k of ["tmpfs", "proc", "devpts"]) expect(denied.test(k), k).toBe(false);
  for (const k of ["overlay", "ramfs", "sysfs", "cgroup", "cgroup2", "binfmt_misc", "mqueue", "fuse", "fuse./x", "fuseblk", "ext4", "nfs", "devtmpfs", "debugfs", "tracefs", "pstore", "securityfs", "bpf",
    "configfs", "tmpfsx", "process", "devptsx", "dax", "p9", "9p", "squashfs", "erofs"]) expect(denied.test(k), k).toBe(true);
});
test("the image is made of a base by its digest and of packages of one moment", () => {
  const d = text("containers/Dockerfile");
  expect([...d.matchAll(/^FROM (.*)$/gm)].map(m => m[1])).toEqual([expect.stringMatching(/^debian:13-slim@sha256:[0-9a-f]{64} AS packages$/), "$PACKAGES"]);
  expect(d).toMatch(/^ARG SNAPSHOT=20\d{6}T\d{6}Z$/m);
  expect(text("containers/packages.sh")).toContain("at=http://snapshot.debian.org/archive\n");
  // Only pull requests and master take a kept part; what a release or the nightly makes is made anew.
  for (const f of ["image", "release", "nightly"]) expect(text(`.github/workflows/${f}.yml`), f).not.toMatch(/ci-images|path: .*\/images$/m);
  expect(d.match(/^USER .*$/gm)).toEqual(["USER 1000:1000"]);
  for (const [, from] of text("containers/build-tools.Dockerfile").matchAll(/^FROM (.*)$/gm)) expect(from).toMatch(/^node:\d+-trixie-slim@sha256:[0-9a-f]{64} AS node$|^\$JHARNESS$/);
});
// The script runs in Debian only, and macOS's date reads no dates.
describe.if(process.platform === "linux")("Debian's lists are those of the moment that the image names", () => {
  const LISTS = { trixie: ["Sat, 21 Nov 2026 09:15:44 UTC", null], "trixie-updates": ["Sun, 27 Dec 2026 20:25:17 UTC", "Sun, 03 Jan 2027 20:25:17 UTC"],
    "trixie-security": ["Sun, 27 Dec 2026 17:16:14 UTC", "Sun, 03 Jan 2027 17:16:14 UTC"] } as const;
  function checked(changes: Partial<Record<keyof typeof LISTS, readonly [string, string | null] | null>> = {}, release = "13.8", moment = "20261228T000000Z", base = "13.8"): string {
    const at = temp();
    for (const [suite, l] of Object.entries({ ...LISTS, ...changes })) if (l !== null) file(join(at, `snapshot.debian.org_archive_debian_X_dists_${suite}_InRelease`),
      `-----BEGIN PGP SIGNED MESSAGE-----\nSuite: x\nVersion: ${release}\nDate: ${l[0]}\n${l[1] === null ? "" : `Valid-Until: ${l[1]}\n`}Hash: SHA256\n`);
    const r = Bun.spawnSync(["sh", join(ROOT, "containers/packages.sh"), "check", moment, at, base]);
    return r.exitCode === 0 ? "right" : `${r.exitCode}: ${r.stderr}`;
  }
  test("the real ones of 28 December 2026 are", () => {
    expect(checked()).toBe("right");
    expect(checked({}, "13.8", undefined, "13.7"), "the base is older").toBe("right");
    expect(checked({}, "13.10", undefined, "13.9"), "by number, not by letter").toBe("right");
  });
  // apt's own words, from a server that did each of these.
  test("a server that fails may be asked again, and a list that isn't Debian's is a finding", () => {
    const AT = "http://127.0.0.1:1/debian", NOT_SIGNED = `E: The repository '${AT} trixie InRelease' is not signed.`;
    const said = (...lines: string[]): number | null => {
      const f = join(temp(), "said");
      file(f, lines.join("\n") + "\n");
      return Bun.spawnSync(["sh", join(ROOT, "containers/packages.sh"), "said", f]).exitCode;
    };
    expect(said(`E: Failed to fetch ${AT}/dists/trixie/InRelease  503  Service Unavailable [IP: 127.0.0.1 1]`, NOT_SIGNED), "503").toBe(75);
    expect(said(`E: The repository '${AT} trixie Release' does not have a Release file.`), "404").toBe(75);
    expect(said(`E: Failed to fetch ${AT}/dists/trixie/InRelease  Could not connect to 127.0.0.1:1 (127.0.0.1). - connect (111: Connection refused)`), "nobody there").toBe(75);
    expect(said(`E: Failed to fetch ${AT}/dists/trixie/InRelease  Clearsigned file isn't valid, got 'NOSPLIT' (does the network require authentication?)`, NOT_SIGNED), "a page").toBe(1);
    expect(said("  The following signatures couldn't be verified because the public key is not available: NO_PUBKEY 5612B36462313325", NOT_SIGNED), "another's key").toBe(1);
    expect(said("  The following signatures were invalid: BADSIG 5612B36462313325 X", NOT_SIGNED), "changed").toBe(1);
  });
  test("signed ones of another time aren't", () => {
    expect(checked({ "trixie-security": ["Sun, 13 Dec 2026 17:16:14 UTC", "Sun, 20 Dec 2026 17:16:14 UTC"] })).toContain("1: packages.sh: the list of trixie-security had run out by 20261228T000000Z");
    expect(checked({ "trixie-updates": ["Tue, 29 Dec 2026 20:25:17 UTC", "Tue, 05 Jan 2027 20:25:17 UTC"] })).toContain("trixie-updates is newer than");
    expect(checked({ trixie: ["Sat, 02 Jan 2027 09:15:44 UTC", null] })).toContain("trixie is newer than");
    expect(checked({}, "13.7")).toContain("of 13.7, older than the base's 13.8");
    expect(checked({ "trixie-security": ["Sun, 27 Dec 2026 17:16:14 UTC", null] })).toContain("doesn't say how long");
    expect(checked({ "trixie-security": null })).toContain("no list of trixie-security");
    expect(checked({}, "13.8", "yesterday")).toStartWith("1: ");
  });
});
describe("a server that doesn't answer is told apart from an image that isn't right", () => {
  /** With a docker that has no image yet and whose build ends as given. */
  function built(...lines: string[]): { code: number; err: string; builds: number } {
    const at = temp(), docker = file(join(at, "docker"), `#!/bin/sh\n[ "$1" = build ] || exit 1\necho >> "${at}/builds"\ncat <<'EOF'\n${lines.join("\n")}\nEOF\nexit 1\n`);
    Bun.spawnSync(["chmod", "+x", docker]);
    const r = Bun.spawnSync(["bash", join(ROOT, "scripts/image.sh"), "--packages"], { env: { PATH: `${at}:${process.env["PATH"]}`, JHARNESS_RETRY_SECONDS: "0" } });
    return { code: r.exitCode ?? -1, err: r.stderr.toString(), builds: existsSync(join(at, "builds")) ? readFileSync(join(at, "builds"), "utf8").length : 0 };
  }
  test("it is asked three times, and then says that nothing was checked", () => {
    for (const l of [["ERROR: failed to resolve source metadata for docker.io/library/debian:13-slim: 503 Service Unavailable"],
      ['ERROR: failed to solve: process "/bin/sh -c x" did not complete successfully: exit code: 75'], ["The command '/bin/sh -c x' returned a non-zero code: 75"]])
      expect(built(...l), l[0]).toEqual({ code: 75, err: expect.stringContaining("Nothing was checked"), builds: 3 });
  });
  test("what is wrong is wrong at once", () => {
    expect(built("packages.sh: a list isn't signed by Debian", 'process "/bin/sh -c x" did not complete successfully: exit code: 1')).toEqual({ code: 1, err: expect.stringContaining("isn't right"), builds: 1 });
  });
});
