import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { newProcForTests, noEngine } from "../../src/process/childsandbox.ts";
import { confined, confinedForTests, GUIDE, heldBack, profileOf, type Confined } from "../../src/process/confined.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { LINUX } from "../support/sandbox.ts";

afterEach(() => { cleanUp(); confinedForTests(undefined); newProcForTests(null); });

// What bubblewrap 0.11 said in containers in each case of the spec's table.
const NO_NAMESPACE = "bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap>.",
  NO_MOUNT = "bwrap: Failed to make / slave: Permission denied", FULL = "bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)",
  NO_MAP = "bwrap: setting up uid map: Operation not permitted";
const both: Confined = { seccomp: true, apparmor: "jharness", container: true }, docker: Confined = { ...both, apparmor: "docker-default" }, noAppArmor: Confined = { ...both, apparmor: null };

describe("why bubblewrap can't start in a container", () => {
  const why = (c: Confined, message: string, root = false, off: string[] = []): string | null => heldBack(c, message, root, off);
  const OWN = " Name JHarness's own profiles in the pod or on the `docker run` line: " + GUIDE;
  test("names the profile that is missing, or both", () => {
    expect(why({ ...both, apparmor: "cri-containerd.apparmor.d" }, NO_NAMESPACE))
      .toBe("this container's seccomp and AppArmor profiles (`cri-containerd.apparmor.d`) don't let bubblewrap start." + OWN);
    expect(why(docker, NO_MOUNT), "only seccomp's is named").toBe("this container's AppArmor profile (`docker-default`) doesn't let bubblewrap start." + OWN);
    expect(why(both, NO_NAMESPACE), "only AppArmor's is named").toBe("this container's seccomp profile doesn't let bubblewrap start." + OWN);
    expect(why(noAppArmor, NO_NAMESPACE), "a node without AppArmor").toBe("this container's seccomp profile doesn't let bubblewrap start." + OWN);
    expect(why({ ...both, apparmor: "jharness//&other" }, NO_NAMESPACE)).toStartWith("this container's seccomp profile doesn't");
  });
  test("names the machine's switch", () => {
    expect(why(both, FULL, false, ["user.max_user_namespaces"])).toBe("this machine lets nobody make user namespaces (user.max_user_namespaces is 0), and bubblewrap needs"
      + " them. Its administrator can allow them: " + GUIDE);
    expect(why(both, FULL)).toContain("user.max_user_namespaces is reached");
    expect(why(both, "bwrap: Creating new namespace failed: No space left on device")).toContain("user.max_user_namespaces is reached");
    expect(why(both, NO_NAMESPACE, false, ["kernel.unprivileged_userns_clone"])).toContain("(kernel.unprivileged_userns_clone is 0)");
  });
  test("tells root to be a normal user, once nothing else is in the way", () => {
    expect(why(both, NO_MAP, true)).toBe("bubblewrap can't start as root in this container. Run it as a normal user, such as 1000: " + GUIDE);
    expect(why(docker, NO_NAMESPACE, true)).toContain("seccomp and AppArmor profiles");
  });
  test("gives bubblewrap's own words where it doesn't know them", () => {
    expect(why(noAppArmor, "bwrap: something new")).toBe("bubblewrap doesn't start in this container: bwrap: something new. What it needs: " + GUIDE);
    expect(why(both, NO_MOUNT), "ours is named already, so naming it is no advice").toBe(`bubblewrap doesn't start in this container: ${NO_MOUNT}. What it needs: ` + GUIDE);
  });
  test("never gives the advice for a computer", () => {
    for (const c of [both, docker, noAppArmor]) for (const m of [NO_NAMESPACE, NO_MOUNT, FULL, NO_MAP, "bwrap: x"]) for (const root of [true, false])
      expect(why(c, m, root)).not.toMatch(/apparmor_restrict_unprivileged_userns|Ubuntu/);
  });
});

describe("why bubblewrap can't start on a computer where something holds JHarness", () => {
  const service: Confined = { seccomp: true, apparmor: null, container: false }, why = (c: Confined, message: string, off: string[] = []): string | null => heldBack(c, message, false, off);
  test("names the filter or the profile, and never a pod", () => {
    expect(why(service, NO_NAMESPACE)).toBe("a system call filter from whatever started JHarness, such as a systemd service with RestrictNamespaces=yes, a Flatpak app or a container"
      + " with --pid=host, doesn't let bubblewrap start. Start JHarness from an ordinary terminal, or let that allow it");
    expect(why({ seccomp: false, apparmor: "someapp", container: false }, NO_MOUNT)).toBe("the AppArmor profile `someapp` from whatever started JHarness doesn't let bubblewrap start."
      + " Start JHarness from an ordinary terminal, or let that allow it");
    expect(why(service, FULL, ["user.max_user_namespaces"])).toBe("this machine lets nobody make user namespaces (user.max_user_namespaces is 0), and bubblewrap needs them. Its"
      + " administrator can allow them");
  });
  test("leaves Ubuntu's own restriction, and what it doesn't know, to the advice for a computer", () => {
    expect(why(service, "bwrap: setting up uid map: Permission denied")).toBeNull();
    expect(why({ ...service, apparmor: "someapp" }, "bwrap: setting up uid map: Permission denied")).toBeNull();
    expect(why(service, "bwrap: something new")).toBeNull();
  });
});

test("the AppArmor profile is read from the kernel's label", () => {
  const cases: [string, string | null][] = [["docker-default (enforce)", "docker-default"], ["jharness//&unconfined (enforce)", "jharness"], ["unconfined", null], ["", null],
    ["bwrap//&jharness//&unpriv_bwrap (enforce)", "bwrap//&jharness//&unpriv_bwrap"], ["tried (complain)", null],
    ["vscode (unconfined)", null], ["bwrap//&jharness (mixed)", "bwrap//&jharness"]];
  for (const [label, name] of cases) expect(profileOf(label), label).toBe(name);
});

test.if(LINUX)("the advice for a computer comes outside a container, and there word for word as before", async () => {
  const bwrap = file(join(temp(), "bwrap"), `#!/bin/sh\necho '${NO_NAMESPACE.replace("bwrap: ", "")}' >&2; exit 1\n`);
  chmodSync(bwrap, 0o755);
  confinedForTests(null);
  expect(await noEngine(bwrap)).toBe(`bubblewrap did not start a process (exit 1): ${NO_NAMESPACE.replace("bwrap: ", "")}; bubblewrap needs unprivileged user namespaces.`
    + " On Ubuntu 24.04 allow them for bwrap only with an AppArmor profile (https://github.com/canmogol/jharness.dev/blob/master/docs/user-guide.md#install has it), or for"
    + " every program with: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0");
  // Under a service's filter, which has nothing to do with it.
  confinedForTests({ seccomp: true, apparmor: null, container: false });
  const uid = file(join(temp(), "bwrap"), "#!/bin/sh\necho 'bwrap: setting up uid map: Permission denied' >&2; exit 1\n");
  chmodSync(uid, 0o755);
  expect(await noEngine(uid)).toEndWith("kernel.apparmor_restrict_unprivileged_userns=0");
  confinedForTests(docker);
  expect(await noEngine(bwrap)).toStartWith("this container's seccomp and AppArmor profiles (`docker-default`) don't let bubblewrap start.");
});

// bubblewrap 0.11 with docker run -v /proc:/proc, and what it says there as often: which of the two depends on the numbers that happen to be in use.
test.if(LINUX)("another namespace's /proc is named as the cause, whatever bubblewrap stumbles over there", async () => {
  const says = (what: string): string => { const f = file(join(temp(), "bwrap"), `#!/bin/sh\necho "${what}" >&2; exit 1\n`); chmodSync(f, 0o755); return f; };
  confinedForTests(both);
  for (const what of ["bwrap: open /proc/11/ns/ns failed: No such file or directory", "bwrap: Can't mount proc on /newroot/proc: Operation not permitted"]) {
    newProcForTests(false, true, false);
    expect(await noEngine(says(what))).toContain("the /proc here is another process namespace's");
    newProcForTests(null);
    expect(await noEngine(says(what))).not.toContain("another process namespace's");
  }
  newProcForTests(false, true, false);
  expect(await noEngine(says(NO_NAMESPACE)), "the first thing in the way").toStartWith("this container's seccomp profile");
  // The engine alone needs no /proc of its own, so bubblewrap starts. But JHarness finds the engine's processes by their numbers.
  const starts = file(join(temp(), "bwrap"), "#!/bin/sh\necho 'bubblewrap 0.11.0'; echo '    --clearenv  Unset all'\n");
  chmodSync(starts, 0o755);
  expect(await noEngine(starts)).toContain("the /proc here is another process namespace's");
  newProcForTests(null);
  expect(await noEngine(starts)).toBeNull();
});

test("what holds this process is looked at once", () => {
  const c = confined();
  expect(confined()).toBe(c);
  if (!LINUX) expect(c).toBeNull();
});
