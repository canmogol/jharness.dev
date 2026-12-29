// Users of their own for the runs with planted faults on CI's machine (scripts/mutants.ts). A fault may end every process that it can (`kill(-1)`), and as one
// of these users that is only its own run: neither the runner, nor what plants the faults, nor the run beside it. Root makes the users and starts their runs.
// Our own sandbox works in there as for any user: each has a systemd session, and nothing is laid around it.
import { lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export interface User { readonly name: string; readonly id: number; readonly home: string }

const CAPPED = join(import.meta.dir, "capped.sh");
const session = (u: User): string => `user@${u.id}.service`;
/** Runs a command with nothing of our environment but the way to programs: what a user starts could read the rest. */
const asked = (command: string[], o: { readonly timeout?: number } = {}): Bun.SyncSubprocess<"pipe", "pipe"> =>
  Bun.spawnSync(command, { cwd: "/", env: { PATH: process.env["PATH"] }, stdout: "pipe", stderr: "pipe", ...o });
/** Runs one of the system's own programs, and throws when it fails. */
function system(...command: string[]): string {
  const p = asked(command);
  if (p.exitCode !== 0) throw new Error(`${command.join(" ")}: ${p.stderr.toString().trim() || p.exitCode}`);
  return p.stdout.toString().trim();
}

/** What a command starts with to run as this user, with nothing of our own environment. */
export const as = (u: User): string[] => ["setpriv", `--reuid=${u.id}`, `--regid=${u.id}`, "--init-groups", "--", "env", "-i",
  `PATH=${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, `HOME=${u.home}`, `USER=${u.name}`, `LOGNAME=${u.name}`, "LANG=C.UTF-8",
  `XDG_RUNTIME_DIR=/run/user/${u.id}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${u.id}/bus`];

/** The processes whose real user this is, by number, with whether each belongs to the session itself. The owner of a folder in /proc may be another. */
function processes(u: User): { readonly pid: number; readonly session: boolean }[] {
  const own = new RegExp(`/${session(u)}/(init\\.scope|(session|app)\\.slice/dbus\\.service)$`, "m");
  return readdirSync("/proc").filter(p => /^\d+$/.test(p)).flatMap(p => {
    try {
      const status = readFileSync(`/proc/${p}/status`, "utf8");
      // One that has ended, and that nobody has asked about yet, isn't there any more.
      if (Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]) !== u.id || /^State:\s+Z/m.test(status)) return [];
      return [{ pid: Number(p), session: own.test(readFileSync(`/proc/${p}/cgroup`, "utf8")) }];
    } catch { return []; } // It has ended meanwhile.
  });
}

/** Whether a run gets its memory limit, which it does from the user's session. */
const answers = (u: User): boolean => asked([...as(u), CAPPED, "64M", "true"], { timeout: 5000 }).exitCode === 0;
/** The processes of each user's session, as they were when it was last found whole. */
const began = new Map<number, readonly number[]>();
const ofSession = (u: User): number[] => processes(u).filter(p => p.session).map(p => p.pid);
/** Gives the user a new session, whatever is left of the old one. */
export async function renew(u: User): Promise<void> {
  // One that a fault has stopped would never go by itself.
  for (const { pid } of processes(u)) end(pid);
  // After some starts in ten seconds systemd refuses more, unless it is told to forget them. Of a session that isn't there it knows nothing to forget.
  asked(["systemctl", "reset-failed", session(u)]);
  system("systemctl", "restart", session(u));
  for (let i = 0; !answers(u); i++) {
    if (i === 100) throw new Error(`${u.name} gets no systemd session`);
    await Bun.sleep(100);
  }
  began.set(u.id, ofSession(u));
}
/** Whether all of the session is there and it isn't on its way out: a fault may end a part of it, or ask it to go, which takes it a while. */
function whole(u: User): boolean {
  const now = ofSession(u), says = asked([...as(u), "systemctl", "--user", "is-system-running"], { timeout: 5000 }).stdout.toString().trim();
  if (!began.get(u.id)?.every(pid => now.includes(pid)) || !/^(initializing|starting|running|degraded)$/.test(says)) return false;
  began.set(u.id, now);
  return true;
}
function end(pid: number): void {
  try { process.kill(pid, "SIGKILL"); } catch (e) { if ((e as { code?: string }).code !== "ESRCH") throw e; }
}

/** Ends what a run left behind, takes away its files, and gives the user a new session when a fault ended that. So each run finds what the first one did. */
export async function tidy(u: User): Promise<void> {
  for (let i = 0; ; i++) {
    const left = processes(u).filter(p => !p.session);
    if (left.length === 0) break;
    if (i === 500) throw new Error(`${u.name}: ${left.length} processes don't end`);
    for (const { pid } of left) end(pid);
    await Bun.sleep(10);
  }
  for (const d of [u.home, "/tmp", "/var/tmp", "/dev/shm"]) for (const f of readdirSync(d)) {
    const path = join(d, f), owner = lstatSync(path, { throwIfNoEntry: false })?.uid;
    if (d === u.home || owner === u.id) rmSync(path, { recursive: true, force: true });
  }
  if (!whole(u)) await renew(u);
}

/** `n` users, made when they aren't there, each with an empty home and a session. Only root can. */
export async function users(n: number): Promise<User[]> {
  if (process.platform !== "linux" || process.getuid?.() !== 0) throw new Error("on CI faults are planted by root, who gives each run a user of its own");
  const all: User[] = [];
  for (let i = 1; i <= n; i++) {
    const name = `faults${i}`;
    if (asked(["id", name]).exitCode !== 0) system("useradd", "--create-home", "--shell", "/bin/bash", name);
    const [, , id, , , home] = system("getent", "passwd", name).split(":"), u = { name, id: Number(id), home: home! };
    system("loginctl", "enable-linger", name);
    await renew(u);
    await tidy(u);
    all.push(u);
  }
  return all;
}

/** Asked as one of the users, of every process there is: which would a signal reach? Signal 0 does nothing, and is refused where any other is. */
const ASK = `const { readdirSync, readFileSync } = require("node:fs"), out = [];
for (const p of readdirSync("/proc").filter(p => /^\\d+$/.test(p))) try {
  const user = Number(/^Uid:\\s+(\\d+)/m.exec(readFileSync("/proc/" + p + "/status", "utf8"))[1]);
  let reached = true;
  try { process.kill(Number(p), 0); } catch (e) { reached = false; if (e.code !== "EPERM") continue; }
  out.push([Number(p), user, reached]);
} catch {}
console.log(JSON.stringify({ out, root: Bun.which("sudo") !== null && Bun.spawnSync(["sudo", "-n", "true"]).exitCode === 0 }));`;
/** Fails unless a signal from each user reaches its own processes and no other: not this one, which plants the faults, not root's, not another user's. */
export function bounded(all: readonly User[]): void {
  for (const u of all) {
    const p = asked([...as(u), CAPPED, "512M", process.execPath, "-e", ASK]);
    if (p.exitCode !== 0) throw new Error(`${u.name} can't be asked: ${p.stderr.toString()}`);
    const { out, root } = JSON.parse(p.stdout.toString()) as { out: [pid: number, user: number, reached: boolean][]; root: boolean };
    const wrong = out.filter(([, user, reached]) => reached !== (user === u.id)).map(([pid]) => pid), manager = processes(u).find(x => x.session)?.pid;
    if (root || wrong.length > 0) throw new Error(`${u.name} is no wall: ${root ? "it can become root" : `it reaches, or doesn't reach, ${wrong.join(", ")}`}`);
    // Both answers were given: without them the question proves nothing.
    const said = (pid: number | undefined, reached: boolean): boolean => out.some(([p1, , r]) => p1 === pid && r === reached);
    if (!said(process.pid, false) || !said(manager, true)) throw new Error(`${u.name} doesn't see this process, or not its own`);
  }
}
