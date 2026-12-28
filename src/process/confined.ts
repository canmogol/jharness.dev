// Spec 247: why bubblewrap can't start here, in words for whoever can change it. In a container that is the node's administrator or whoever writes the pod,
// and the advice for a computer (a sysctl, a profile for Ubuntu) would lead them nowhere. JHarness counts itself as held by a container when a system call
// filter is on it already, or an AppArmor profile: both come from what started it.
import { readFileSync } from "node:fs";

/** What holds this process from outside. */
export interface Confined {
  readonly seccomp: boolean;
  /** The name of the AppArmor profile that is enforced, or null. */
  readonly apparmor: string | null;
}
const read = (path: string): string => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };

/** The profile in a label of the kernel's: "docker-default (enforce)", "jharness//&unconfined (enforce)" in a pod, "unconfined". One that only complains holds nobody. */
export function profileOf(label: string): string | null {
  const [, names, mode] = /^(.*?)(?: \((\w+)\))?$/s.exec(label)!;
  return mode === "complain" ? null : names!.split("//&").filter(n => n !== "" && n !== "unconfined").join("//&") || null;
}
let found: Confined | null | undefined;
/** What holds this process, or null when nothing does; it can't change while the process runs. */
export function confined(): Confined | null {
  if (found !== undefined) return found;
  if (process.platform !== "linux") return found = null;
  const seccomp = /^Seccomp:\s*[12]$/m.test(read("/proc/self/status")),
    // The other file is SELinux's where that is on, whose labels aren't AppArmor's.
    label = read("/proc/self/attr/apparmor/current") || (read("/sys/module/apparmor/parameters/enabled") === "Y" ? read("/proc/self/attr/current") : "");
  const apparmor = profileOf(label);
  return found = seccomp || apparmor !== null ? { seccomp, apparmor } : null;
}
/** For tests: what holds it; undefined looks again. */
export function confinedForTests(c: Confined | null | undefined): void { found = c; }

export const GUIDE = "https://github.com/canmogol/jharness.dev/blob/master/docs/containers.md";
const OWN = "Name JHarness's own profiles in the pod or on the `docker run` line: " + GUIDE;
/** What turns user namespaces off for a whole machine. */
const SWITCHES = { "user.max_user_namespaces": "/proc/sys/user/max_user_namespaces", "kernel.unprivileged_userns_clone": "/proc/sys/kernel/unprivileged_userns_clone" };
const off = (): string[] => Object.entries(SWITCHES).flatMap(([name, path]) => read(path) === "0" ? [name] : []);

/**
 * Why bubblewrap can't start in this container, from its message, as the end of a sentence.
 *
 * @param root whether JHarness runs as root
 * @param switchedOff the settings of the machine that turn user namespaces off
 */
export function heldBack(c: Confined, message: string, root = process.getuid?.() === 0, switchedOff = off()): string {
  const limit = /ENOSPC|No space left on device/.test(message);
  if (limit || switchedOff.length > 0) {
    const names = switchedOff.length > 0 ? switchedOff.join(" and ") + (switchedOff.length > 1 ? " are 0" : " is 0") : "user.max_user_namespaces is reached";
    return `this machine lets nobody make user namespaces (${names}), and bubblewrap needs them. Its administrator can allow them: ${GUIDE}`;
  }
  // Root without its capabilities, as in a pod, can't give itself a place in a user namespace.
  if (root && /uid map/.test(message)) return "bubblewrap can't start as root in this container. Run it as a normal user, such as 1000: " + GUIDE;
  const ours = c.apparmor?.split("//&").includes("jharness") ?? false, named = c.apparmor === null ? "" : ` (\`${c.apparmor}\`)`;
  // AppArmor refuses with EACCES. seccomp comes first and refuses with EPERM, so that nothing is known of AppArmor yet, but that another profile than ours is on.
  if (c.apparmor !== null && !ours && /Permission denied/.test(message)) return `this container's AppArmor profile${named} doesn't let bubblewrap start. ${OWN}`;
  if (c.seccomp && /No permissions to creat|Operation not permitted/.test(message))
    return c.apparmor === null || ours ? `this container's seccomp profile doesn't let bubblewrap start. ${OWN}`
      : `this container's seccomp and AppArmor profiles${named} don't let bubblewrap start. ${OWN}`;
  return `bubblewrap doesn't start in this container: ${message}. What it needs: ${GUIDE}`;
}
