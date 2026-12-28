import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { noEngine } from "../../src/process/childsandbox.ts";
import { confined, confinedForTests, GUIDE, heldBack, profileOf, type Confined } from "../../src/process/confined.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { LINUX } from "../support/sandbox.ts";

afterEach(() => { cleanUp(); confinedForTests(undefined); });

// What bubblewrap 0.11 said in containers in each case of the spec's table.
const NO_NAMESPACE = "bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces. See <https://deb.li/bubblewrap>.",
  NO_MOUNT = "bwrap: Failed to make / slave: Permission denied", FULL = "bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)",
  NO_MAP = "bwrap: setting up uid map: Operation not permitted";
const both: Confined = { seccomp: true, apparmor: "jharness" }, docker: Confined = { seccomp: true, apparmor: "docker-default" };

describe("why bubblewrap can't start in a container", () => {
  const why = (c: Confined, message: string, root = false, off: string[] = []): string => heldBack(c, message, root, off);
  const OWN = " Name JHarness's own profiles in the pod or on the `docker run` line: " + GUIDE;
  test("names the profile that is missing, or both", () => {
    expect(why({ seccomp: true, apparmor: "cri-containerd.apparmor.d" }, NO_NAMESPACE))
      .toBe("this container's seccomp and AppArmor profiles (`cri-containerd.apparmor.d`) don't let bubblewrap start." + OWN);
    expect(why(docker, NO_MOUNT), "only seccomp's is named").toBe("this container's AppArmor profile (`docker-default`) doesn't let bubblewrap start." + OWN);
    expect(why(both, NO_NAMESPACE), "only AppArmor's is named").toBe("this container's seccomp profile doesn't let bubblewrap start." + OWN);
    expect(why({ seccomp: true, apparmor: null }, NO_NAMESPACE), "a node without AppArmor").toBe("this container's seccomp profile doesn't let bubblewrap start." + OWN);
    expect(why({ seccomp: true, apparmor: "jharness//&other" }, NO_NAMESPACE)).toStartWith("this container's seccomp profile doesn't");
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
    expect(why({ seccomp: true, apparmor: null }, "bwrap: something new")).toBe("bubblewrap doesn't start in this container: bwrap: something new. What it needs: " + GUIDE);
    expect(why(both, NO_MOUNT), "ours is named already, so naming it is no advice").toBe(`bubblewrap doesn't start in this container: ${NO_MOUNT}. What it needs: ` + GUIDE);
  });
  test("never gives the advice for a computer", () => {
    for (const c of [both, docker, { seccomp: true, apparmor: null }]) for (const m of [NO_NAMESPACE, NO_MOUNT, FULL, NO_MAP, "bwrap: x"]) for (const root of [true, false])
      expect(why(c, m, root)).not.toMatch(/apparmor_restrict_unprivileged_userns|Ubuntu/);
  });
});

test("the AppArmor profile is read from the kernel's label", () => {
  const cases: [string, string | null][] = [["docker-default (enforce)", "docker-default"], ["jharness//&unconfined (enforce)", "jharness"], ["unconfined", null], ["", null],
    ["bwrap//&jharness//&unpriv_bwrap (enforce)", "bwrap//&jharness//&unpriv_bwrap"], ["tried (complain)", null]];
  for (const [label, name] of cases) expect(profileOf(label), label).toBe(name);
});

test.if(LINUX)("the advice for a computer comes outside a container, and there word for word as before", async () => {
  const bwrap = file(join(temp(), "bwrap"), `#!/bin/sh\necho '${NO_NAMESPACE.replace("bwrap: ", "")}' >&2; exit 1\n`);
  chmodSync(bwrap, 0o755);
  confinedForTests(null);
  expect(await noEngine(bwrap)).toBe(`bubblewrap did not start a process (exit 1): ${NO_NAMESPACE.replace("bwrap: ", "")}; bubblewrap needs unprivileged user namespaces.`
    + " On Ubuntu 24.04 allow them for bwrap only with an AppArmor profile (https://github.com/canmogol/jharness.dev/blob/master/docs/user-guide.md#install has it), or for"
    + " every program with: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0");
  confinedForTests(docker);
  expect(await noEngine(bwrap)).toStartWith("this container's seccomp and AppArmor profiles (`docker-default`) don't let bubblewrap start.");
});

test("what holds this process is looked at once", () => {
  const c = confined();
  expect(confined()).toBe(c);
  if (!LINUX) expect(c).toBeNull();
});
