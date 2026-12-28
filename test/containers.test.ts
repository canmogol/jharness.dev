// The files of containers/ that a cluster's administrator copies (spec 247), against each other and the image. That the examples work is scripts/pod-check.py's, that
// the profiles hold scripts/container-check.py's and node-check.sh's.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
test("the pod that installs the profiles has two capabilities and no more, and what stays of it has none", () => {
  const p = pod("kubernetes/node-profiles.yaml"), [install] = p.initContainers!, [stays] = p.containers;
  expect(install!.securityContext).toMatchObject({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"], add: ["MAC_ADMIN", "SYS_CHROOT"] } });
  expect(install!.command).toEqual(["/usr/local/share/jharness/install-node.sh", "--root", "/node"]);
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
  expect([...d.matchAll(/^FROM (.*)$/gm)].map(m => m[1])).toEqual([expect.stringMatching(/^debian:13-slim@sha256:[0-9a-f]{64}$/)]);
  expect(d).toMatch(/^ARG SNAPSHOT=20\d{6}T\d{6}Z$/m);
  expect(d).toContain("at=http://snapshot.debian.org/archive;");
  expect(d.match(/^USER .*$/gm)).toEqual(["USER 1000:1000"]);
  for (const [, from] of text("containers/build-tools.Dockerfile").matchAll(/^FROM (.*)$/gm)) expect(from).toMatch(/^node:24-trixie-slim@sha256:[0-9a-f]{64} AS node$|^\$JHARNESS$/);
});
