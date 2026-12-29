// The connection that the proxy and the client read heads and bodies from, over streams that say exactly what the network may do.
import { describe, expect, test } from "bun:test";
import { Duplex } from "node:stream";
import { parse } from "../../src/config/uri.ts";
import { BadHead, Conn, ConnError, connError, contentLength, FOLDED_HEADER, MAX_HEAD, NO_HEADER_NAME, parseHead, readHead, sameServer, trimOws } from "../../src/net/conn.ts";

/** A stream that gives what is pushed, and answers each write with `answer`. */
function open(answer: (done: (e?: Error) => void) => void = done => done()): { s: Duplex; c: Conn; say: (...parts: string[]) => void } {
  const s = new Duplex({ allowHalfOpen: true, read() {}, write(_, __, done) { answer(done); } });
  return { s, c: new Conn(s), say: (...parts) => { for (const p of parts) s.push(p, "latin1"); } };
}
const text = (b: Buffer | null): string | null => b?.toString("latin1") ?? null;
const refusal = async (p: Promise<unknown>): Promise<string> => p.then(() => "none", (e: Error) => e.message);
const later = (): Promise<void> => new Promise(r => { setTimeout(r, 5); });

describe("a connection", () => {
  test("gives what came, at most what is asked for, and an empty piece never", async () => {
    const { s, c, say } = open();
    say("abcdef");
    expect([text(await c.read(2)), text(await c.read(4))]).toEqual(["ab", "cdef"]);
    c.unread(Buffer.alloc(0));
    s.emit("data", Buffer.alloc(0));
    const next = c.read();
    say("g");
    expect(text(await next)).toBe("g");
    c.unread(Buffer.from("fg"));
    expect(text(await c.read(1))).toBe("f");
  });
  test("one that has ended says so after its close too, and one that was cut fails", async () => {
    const { s, c, say } = open();
    say("last");
    s.push(null);
    expect([text(await c.read()), await c.read()]).toEqual(["last", null]);
    s.destroy();
    await c.closed;
    expect(await c.read()).toBeNull();
    const cut = open();
    cut.s.destroy();
    await cut.c.closed;
    expect(await refusal(cut.c.read())).toBe("Socket closed");
  });
  test("a slow reader holds up the sender", async () => {
    let taken = 0;
    const s = new Duplex({ read() { setImmediate(() => { taken++; this.push(Buffer.alloc(64 * 1024)); }); }, write(_, __, done) { done(); } }), c = new Conn(s);
    for (let i = 0; i < 20; i++) { expect((await c.read(1))!.length).toBe(1); await later(); }
    // Two pieces here, and one more that the stream keeps itself: not one for each read.
    expect(taken).toBeLessThan(6);
    s.destroy();
  });
  test("reads that never wait give others a turn", async () => {
    const { c, say } = open();
    say("x".repeat(60_000));
    let turns = 0, over = false;
    const turn = (): void => { turns++; if (!over) setImmediate(turn); };
    await later();
    setImmediate(turn);
    for (const end = performance.now() + 100; performance.now() < end;) { const b = await c.read(1); c.unread(b!); }
    over = true;
    expect(turns).toBeGreaterThan(1);
  });
  test("a write that the system refuses fails, as does one after the end that nobody answers", async () => {
    const { c } = open(done => done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })));
    expect(await refusal(c.write("x"))).toBe("Broken pipe");
    const silent = open(() => {});
    silent.s.destroy();
    await silent.c.closed;
    silent.s.write = () => false;
    expect(await refusal(silent.c.write("x"))).toBe("Socket closed");
  });
  test("an error keeps its kind, and one of the system's gets its words", () => {
    const timeout = new ConnError("Read timed out", "timeout");
    expect(connError(timeout, "refused")).toBe(timeout);
    expect(connError(Object.assign(new Error("x"), { code: "ECONNRESET" }), "refused")).toMatchObject({ message: "Connection reset", kind: "refused" });
    expect(connError(new Error("other"))).toMatchObject({ message: "other", kind: "io" });
  });
});

describe("a head", () => {
  const HEAD = "GET / HTTP/1.1\r\nA: b", END = "\r\n\r\n";
  test("is read wherever the network cuts it, and what follows stays to be read", async () => {
    const all = HEAD + END + "body", wanted = { start: "GET / HTTP/1.1", headers: [["A", "b"]] };
    for (let a = 1; a < all.length; a++) {
      const { s, c, say } = open(), head = readHead(c);
      say(all.slice(0, a));
      await new Promise(r => { setImmediate(r); });
      say(all.slice(a));
      s.push(null);
      expect(await head as unknown, `cut at ${a}`).toEqual(wanted);
      let rest = "";
      for (let b = await c.read(); b !== null; b = await c.read()) rest += text(b)!;
      expect(rest, `cut at ${a}`).toBe("body");
    }
  });
  test("may be empty, may not come, and may not break off", async () => {
    const reads = async (...parts: string[]): Promise<unknown> => { const { s, c, say } = open(); say(...parts); s.push(null); return readHead(c); };
    expect(await reads(END)).toEqual({ start: "", headers: [] });
    expect(await reads()).toBeNull();
    expect(await refusal(reads(HEAD))).toBe("connection closed inside the head");
  });
  test("has 16 KB with its end, and not a byte more", async () => {
    const reads = async (length: number): Promise<string> => {
      const { c, say } = open();
      say(`${HEAD}${"b".repeat(length - HEAD.length - END.length)}${END}`, "more");
      return refusal(readHead(c));
    };
    expect(await reads(MAX_HEAD)).toBe("none");
    expect(await reads(MAX_HEAD + 1)).toBe(`head over ${MAX_HEAD} bytes`);
  });
  test("with a line that two readers could take two ways is refused", () => {
    const says = (...lines: string[]): string => { try { parseHead(["GET / HTTP/1.1", ...lines].join("\r\n")); return "none"; } catch (e) { expect(e).toBeInstanceOf(BadHead); return (e as Error).message; } };
    for (const l of [" b: c", "\tb: c", " folded"]) expect(says("A: b", l), l).toBe(FOLDED_HEADER);
    for (const l of [": b", "A", "Host"]) expect(says(l), l).toBe(NO_HEADER_NAME);
    expect(says("Proxy-Authorization: a", "A: b")).toBe("none");
  });
  test("a value's blanks go at both ends, and a length is of 1 to 18 digits", () => {
    expect([" \t a \t b\t ", "a", "", " \t", "\u00a0a\r"].map(trimOws)).toEqual(["a \t b", "a", "", "", "\u00a0a\r"]);
    expect(["9".repeat(18), "9".repeat(19), " 5\t", "", "+5", "5 5", "0x5"].map(contentLength)).toEqual([Number("9".repeat(18)), -1, 5, -1, -1, -1, -1]);
  });
});

test("the same server is the same scheme, host and port, and an address without a host is none", () => {
  const same = (a: string, b: string): boolean => sameServer(parse(a)!, parse(b)!);
  expect([same("https://a.com/x", "HTTPS://A.com:443/y"), same("http://a.com:80", "http://a.com")]).toEqual([true, true]);
  expect([same("https://a.com", "http://a.com"), same("https://a.com", "https://a.com:8443"), same("https://a.com", "https://b.com"), same("file:/x", "file:/x"), same("https://a.com", "file:/x")])
    .toEqual([false, false, false, false, false]);
});
