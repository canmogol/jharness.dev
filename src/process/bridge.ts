// Runs inside the Linux sandbox's private network namespace (D-049): listens on 127.0.0.1:PORT, forwards every connection to the
// egress proxy's Unix socket, and starts the tool as its child. It is JHarness itself (`jharness __proxy-bridge`), so no other
// program is shipped. The tool's exit code is the bridge's.
//
// Spec 185 (D-221): with --auth, the file holds this run's user:password for the proxy, and a request whose head has no
// Proxy-Authorization gets that header before it reaches the proxy. Ubuntu's and Debian's npm 9 never sends the credentials of
// its proxy URL, so without this the proxy turned every request away with a 407. A head with credentials of its own passes as it
// is, so wrong ones are still refused.
//
// Spec 093 (D-126): with --serve, it also listens on that Unix socket, which the host's PortForward connects to, and connects
// each connection to the server's port inside the sandbox.
//
// With --checked, it makes sure that it is in the folder, and has the program, that JHarness checked, by device and number: a name in the workspace may
// lead elsewhere by the time bubblewrap gets to it. The folder can't change under it after that, whatever becomes of its name.
//
// The program's main module hands its arguments to `run` when the first is FLAG, before it does anything else. This file imports
// nothing of JHarness, so that it starts fast and, run from its source,
// needs only this folder in the sandbox.
import { readFileSync, statSync } from "node:fs";
import { connect, createServer, type ListenOptions, type Server, type Socket } from "node:net";
import { constants } from "node:os";

export const FLAG = "__proxy-bridge", SERVE = "--serve", AUTH = "--auth", CHECKED = "--checked";
const USAGE = `jharness: usage: ${FLAG} <socket> <port> [${AUTH} <file>] [${SERVE} <socket> <port>] [${CHECKED} <folder> <program>] -- <command...>`;
/** The longest request head the bridge reads to add credentials; a longer one passes as it is (the proxy refuses it). */
export const MAX_HEAD = 16 * 1024;
/** Exit codes when the bridge itself fails, and when the tool can't be started. */
const FAILED = 125, NOT_STARTED = 127;

/**
 * How this program starts itself as the bridge: the built program with FLAG, or Bun with this file, which
 * then reads neither .env nor bunfig.toml of the folder it runs in. (In a program built with
 * bytecode, import.meta still names the source.)
 */
export const selfBridgeCommand = (): string[] =>
  Bun.main.startsWith("/$bunfs/") ? [process.execPath, FLAG] : [process.execPath, "--no-env-file", "--config=/dev/null", import.meta.path];

/** Copies both ways until both sides are done; an error on one ends both. */
export function join(a: Socket, b: Socket): void {
  for (const [from, to] of [[a, b], [b, a]] as const) {
    from.on("error", () => { a.destroy(); b.destroy(); });
    // Closed without an end: nothing more comes for the other either.
    from.on("close", failed => { if (failed) to.destroy(); });
    from.pipe(to);
  }
}
/** Listens, one step at a time: the tool starts only once its port answers. */
export function listen(at: ListenOptions, each: (client: Socket) => void): Promise<Server> {
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, each);
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen({ backlog: 50, ...at }, () => {
      server.off("error", fail);
      server.on("error", () => {}); // one connection that can't be accepted doesn't end the rest
      done(server);
    });
  });
}

/** The header line the bridge adds, with CRLF, for user:password. */
export const authHeader = (userPassword: string): Buffer =>
  Buffer.from(`Proxy-Authorization: Basic ${Buffer.from(userPassword, "utf8").toString("base64")}\r\n`, "latin1");

/** A client's request head, whole, with `auth` after its request line when the head has no credentials of its own. */
export function withAuth(head: Buffer, auth: Buffer): Buffer {
  // With the header it would pass the proxy's limit; without, the proxy answers a 407 the tool understands.
  if (head.length + auth.length > MAX_HEAD) return head;
  const at = head.indexOf("\r\n") + 2;
  for (const l of head.toString("latin1", at).split("\r\n")) {
    if (l === "") continue;
    // Credentials of its own, however written, or a line the proxy refuses (a folded line, no colon): passed unchanged, so the
    // proxy decides on what the client sent.
    if (/^[ \t]|^[^:]*$|^[\t-\r\x1c- ]*proxy-authorization[\t-\r\x1c- ]*:/i.test(l)) return head;
  }
  return Buffer.concat([head.subarray(0, at), auth, head.subarray(at)]);
}

/**
 * One connection to the proxy. Only its first head gets credentials, and the rest is copied as it is: the proxy reads one request
 * a connection, and a tunnel's bytes are the client's. A head that doesn't end within MAX_HEAD, or whose client stops first,
 * passes unchanged.
 */
export function forward(client: Socket, socket: string, auth: Buffer | null): void {
  const up = connect({ path: socket, allowHalfOpen: true });
  if (auth === null) {
    join(client, up);
    return;
  }
  let have = Buffer.alloc(0);
  const rest = (): void => {
    client.off("data", more).off("end", rest).off("error", gone);
    client.pause();
    const end = have.subarray(0, MAX_HEAD).indexOf("\r\n\r\n") + 4;
    up.write(end < 4 ? have : Buffer.concat([withAuth(have.subarray(0, end), auth), have.subarray(end)]));
    if (client.readableEnded) up.end();
    join(client, up);
  };
  const more = (b: Buffer): void => {
    have = Buffer.concat([have, b]);
    if (have.length >= MAX_HEAD || have.includes("\r\n\r\n", Math.max(0, have.length - b.length - 3))) rest();
  };
  const gone = (): void => { client.destroy(); up.destroy(); };
  up.on("error", gone);
  client.on("error", gone).on("data", more).on("end", rest).resume();
}

/** Spec 093: a connection from the host goes to the server's port inside the sandbox, IPv4 or else IPv6 loopback. */
function toServer(client: Socket, port: number, hosts = ["127.0.0.1", "::1"]): void {
  const up = connect({ host: hosts[0]!, port, allowHalfOpen: true });
  // The host's client sees a closed connection if none answers.
  const next = (): void => { up.destroy(); if (hosts.length > 1) toServer(client, port, hosts.slice(1)); else client.destroy(); };
  up.once("error", next).once("connect", () => {
    up.off("error", next);
    join(client, up);
  });
}

/** This process's environment byte for byte: nothing Bun set or read from a file may reach the tool. */
const ownEnvironment = (): Record<string, string> => Object.fromEntries(readFileSync("/proc/self/environ", "utf8").split("\0")
  .filter(v => v.indexOf("=") > 0).map(v => [v.slice(0, v.indexOf("=")), v.slice(v.indexOf("=") + 1)]));

/** Which file it is; null when there is none. */
function keyOf(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    return `${s.dev}:${s.ino}`;
  } catch { return null; }
}

/** The tool's exit code, or 125 when the bridge itself fails. */
export async function run(args: readonly string[]): Promise<number> {
  const fail = (why: string, code = FAILED): number => {
    process.stderr.write(why + "\n");
    return code;
  };
  let at = 2, authFile: string | null = null, served: readonly [socket: string, port: string] | null = null, checked: readonly [folder: string,
    program: string] | null = null;
  for (; at < args.length && args[at] !== "--";) {
    if (args[at] === AUTH && at + 1 < args.length && authFile === null) {
      authFile = args[at + 1]!;
      at += 2;
    } else if (args[at] === SERVE && at + 2 < args.length && served === null) {
      served = [args[at + 1]!, args[at + 2]!];
      at += 3;
    } else if (args[at] === CHECKED && at + 2 < args.length && checked === null) {
      checked = [args[at + 1]!, args[at + 2]!];
      at += 3;
    } else return fail(USAGE);
  }
  const argv = args.slice(at + 1);
  if (argv.length === 0) return fail(USAGE);
  const port = Number(args[1]), servePort = Number(served?.[1] ?? 0);
  if (![args[1]!, served?.[1] ?? "0"].every(n => /^\d{1,5}$/.test(n) && Number(n) <= 65535)) return fail("jharness: bad port in " + args.slice(0, at).join(" "));
  let auth: Buffer | null = null;
  try { if (authFile !== null) auth = authHeader(readFileSync(authFile, "utf8").trim()); }
  catch (e) { return fail(`jharness: proxy bridge cannot read ${authFile}: ${(e as Error).message}`); }
  const socket = args[0]!;
  try { if (socket !== "-") await listen({ host: "127.0.0.1", port }, c => forward(c, socket, auth)); }
  catch (e) { return fail(`jharness: proxy bridge cannot listen on 127.0.0.1:${port}: ${(e as Error).message}`); }
  try { if (served !== null) await listen({ path: served[0] }, c => toServer(c, servePort)); }
  catch (e) { return fail(`jharness: bridge cannot listen on ${served![0]}: ${(e as Error).message}`); }
  try {
    for (const [what, path, key] of [["folder", ".", checked?.[0]], ["program", argv[0]!, checked?.[1]]] as const)
      if (key !== undefined && key !== "-"
        && keyOf(path) !== key) return fail(`jharness: the ${what} of this run changed after it was checked; nothing was run`, NOT_STARTED);
    // The folder it is in, not the name that Bun would go to again.
    const p = Bun.spawn(argv, { cwd: "/proc/self/cwd", stdio: ["inherit", "inherit", "inherit"], env: ownEnvironment() });
    await p.exited;
    return p.exitCode ?? 128 + constants.signals[p.signalCode as NodeJS.Signals];
  } catch (e) { return fail(`jharness: cannot start ${argv[0]}: ${(e as Error).message}`, NOT_STARTED); }
}

// Without a top-level await, which a program built with bytecode can't have.
if (import.meta.main) void run(process.argv.slice(2)).then(code => process.exit(code));
