// Spec 093 (D-126), Linux: lets the user's computer reach a server in the sandbox. Listens on 127.0.0.1:PORT only and pipes each
// connection to the Unix socket where the proxy bridge listens inside the sandbox; the bridge connects it to the server. It opens
// no outbound connection: the only thing it connects to is that socket. On macOS the server listens itself, and `checkFree` only
// says whether the port is taken.
import { connect, type Server, type Socket } from "node:net";
import { join, listen } from "./bridge.ts";
import { OperationException } from "./operationexception.ts";

const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
/** Worded as the original words the system's reasons. */
const REASONS: Record<string, string> = { EADDRINUSE: "Address already in use", EACCES: "Permission denied" };
const inUse = (port: number, e: unknown): OperationException => new OperationException(
  `port ${port} on this computer is in use, so the server can't be reached there (${REASONS[code(e) ?? ""] ?? (e as Error).message}); stop what`
  + " uses it, or stop the background process that serves it");

/**
 * Whether another program already listens on `port` (macOS); throws if so. Spec 193: each address a local client reaches is tried
 * on its own, since BSD lets a wildcard bind sit next to a program on 127.0.0.1 or ::1. Only the IPv4 ones must be bindable; a
 * computer without IPv6 skips the IPv6 addresses.
 */
export async function checkFree(port: number): Promise<void> {
  for (const host of ["127.0.0.1", "0.0.0.0", "::1", "::"]) {
    try { await closed(await listen({ host, port, backlog: 1 }, c => c.destroy())); }
    catch (e) { if (!host.includes(":") || code(e) === "EADDRINUSE") throw inUse(port, e); }
  }
}
const closed = (s: Server): Promise<void> => new Promise(done => s.close(() => done()));

export class PortForward {
  #server!: Server;
  private constructor(readonly port: number) {}

  /** Listens on 127.0.0.1:port; throws when the port is in use. */
  static async open(port: number, socket: string): Promise<PortForward> {
    const f = new PortForward(port);
    try { f.#server = await listen({ host: "127.0.0.1", port }, c => void f.#forward(c, socket)); }
    catch (e) { throw inUse(port, e); }
    return f;
  }

  async #forward(client: Socket, socket: string): Promise<void> {
    client.on("error", () => client.destroy());
    // Right after the start the bridge may not listen yet, so this tries for up to 2 seconds.
    for (const end = performance.now() + 2000; ;) {
      const up = connect({ path: socket, allowHalfOpen: true });
      const there = await new Promise<boolean>(done => up.once("connect", () => done(true)).once("error", () => done(false)));
      if (client.destroyed) up.destroy();
      else if (there) join(client, up);
      if (there || client.destroyed) return;
      up.destroy();
      // What it sent is read first: closing over unread bytes would reset the connection.
      if (performance.now() > end) return void client.setTimeout(1000, () => client.destroy()).resume().end();
      await Bun.sleep(50);
    }
  }

  /** Stops listening; when it returns the port is free. A connection that is still open ends with the bridge's side of it. */
  close(): void { this.#server.close(); }
}
