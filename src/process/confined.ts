// Spec 247: why bubblewrap can't start here, in words for whoever can change it. In a container that is the node's administrator or whoever writes the pod,
// and the advice for a computer (a sysctl, a profile for Ubuntu) would lead them nowhere. JHarness counts itself as held when a system call filter is on it
// already, or an AppArmor profile: both come from what started it. That may be a container, and as well a systemd service or a Flatpak app on a computer.
import { existsSync, readFileSync, readlinkSync } from "node:fs";

/** What holds this process from outside. */
export interface Confined {
  readonly seccomp: boolean;
  /** The name of the AppArmor profile that is enforced, or null. */
  readonly apparmor: string | null;
  /** Whether it looks like a container's doing. */
  readonly container: boolean;
}
/** The kernel's own number for the process namespace that the machine starts with (PROC_PID_INIT_INO in its proc_ns.h). */
const FIRST = "pid:[4026531836]";
/** Whether this process sees every process of the machine; also when that can't be told. */
export function inFirstNamespace(): boolean {
  try { return readlinkSync("/proc/self/ns/pid") === FIRST; }
  catch { return true; }
}
/**
 * Whether /proc is that of JHarness's own process namespace. In one of another, the machine's or that of a container around this one, the numbers are others.
 * It has a number for JHarness in its own namespace and in each below it down to JHarness's, so only the right one has a single number.
 */
export function procIsOurs(): boolean {
  try {
    const numbers = /^NSpid:\s+(.*)$/m.exec(readFileSync("/proc/self/status", "utf8"))?.[1]!.split(/\s+/);
    return readlinkSync("/proc/self") === String(process.pid) && (numbers === undefined || numbers.length === 1);
  } catch { return false; }
}
const read = (path: string): string => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };

/**
 * The profile in a label of the kernel's: "docker-default (enforce)", "jharness//&unconfined (enforce)" in a pod, "unconfined". One that only complains
 * holds nobody, nor does "vscode (unconfined)", as Ubuntu has them for programs that may make namespaces.
 */
export function profileOf(label: string): string | null {
  const [, names, mode] = /^(.*?)(?: \((\w+)\))?$/s.exec(label)!;
  return mode === "complain" || mode === "unconfined" ? null : names!.split("//&").filter(n => n !== "" && n !== "unconfined").join("//&") || null;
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
  return found = seccomp || apparmor !== null
    // Flatpak's sandbox has process namespaces too, but nobody names profiles for it.
    ? { seccomp, apparmor, container: !inFirstNamespace() && !existsSync("/.flatpak-info") } : null;
}
/** For tests: what holds it; undefined looks again. */
export function confinedForTests(c: Confined | null | undefined): void { found = c; }

export const GUIDE = "https://github.com/canmogol/jharness.dev/blob/master/docs/containers.md";
const OWN = "Name JHarness's own profiles in the pod or on the `docker run` line: " + GUIDE;
/** What turns user namespaces off for a whole machine. */
const SWITCHES = { "user.max_user_namespaces": "/proc/sys/user/max_user_namespaces", "kernel.unprivileged_userns_clone": "/proc/sys/kernel/unprivileged_userns_clone" };
const off = (): string[] => Object.entries(SWITCHES).flatMap(([name, path]) => read(path) === "0" ? [name] : []);

/** The same where it is no container's doing. */
function onComputer(c: Confined, message: string): string | null {
  const START = "Start JHarness from an ordinary terminal, or let that allow it";
  // The first is Ubuntu's restriction, for which there is advice.
  if (/uid map/.test(message)) return null;
  if (c.apparmor !== null && /Permission denied/.test(message)) return `the AppArmor profile \`${c.apparmor}\` from whatever started JHarness doesn't let bubblewrap start. ${START}`;
  return c.seccomp && /No permissions to creat|Operation not permitted/.test(message)
    ? `a system call filter from whatever started JHarness, such as a systemd service with RestrictNamespaces=yes, a Flatpak app or a container with --pid=host, doesn't let bubblewrap start. ${START}` : null;
}
/**
 * Why bubblewrap can't start under what holds JHarness, from its message, as the end of a sentence; null when the advice for a computer fits.
 *
 * @param root whether JHarness runs as root
 * @param switchedOff the settings of the machine that turn user namespaces off
 */
export function heldBack(c: Confined, message: string, root = process.getuid?.() === 0, switchedOff = off()): string | null {
  const limit = /ENOSPC|No space left on device/.test(message);
  if (limit || switchedOff.length > 0) {
    const names = switchedOff.length > 0 ? switchedOff.join(" and ") + (switchedOff.length > 1 ? " are 0" : " is 0") : "user.max_user_namespaces is reached";
    return `this machine lets nobody make user namespaces (${names}), and bubblewrap needs them. Its administrator can allow them${c.container ? ": " + GUIDE : ""}`;
  }
  if (!c.container) return onComputer(c, message);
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
