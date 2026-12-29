import { afterEach, describe, expect, test } from "bun:test";
import { truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fields } from "../../src/events/json.ts";
import { inSlices } from "../../src/events/slices.ts";
import { charset, lenient, leniently } from "../../src/host/charsets.ts";
import * as Plain from "../../src/host/plainfiles.ts";
import * as Reads from "../../src/host/reads.ts";
import { cleanUp, Gen, temp } from "../support/help.ts";
import { fair, longestWait } from "../support/holds.ts";

afterEach(cleanUp);
/** A file with this content, read by `f`, as api.readFile and api.readBytes do it. */
async function reading<T>(content: string | Uint8Array, f: (o: ReturnType<typeof Plain.openForReading>) => T, size?: number): Promise<Awaited<T>> {
  const top = temp(), path = join(top, "f");
  writeFileSync(path, content);
  if (size !== undefined) truncateSync(path, size);
  using o = Plain.openForReading(top, path);
  return await f(o);
}
const text = (content: string | Uint8Array, options: object): Promise<string> => reading(content, f => { Reads.checkTextOptions(options as Fields); return Reads.text(f, "f.txt", options as Fields); });
const bytes = (content: string | Uint8Array, options: object = {}): Promise<Reads.BytesResult> => reading(content, f => { Reads.checkByteOptions(options as Fields); return Reads.bytes(f, "f.bin", options as Fields); });

// Spec 061. The original asks these of api.readFile and api.readBytes; whoever ports HostApi asks them again there.
describe("reads", () => {
  test("a large file is read by lines", async () => {
    let big = "";
    for (let i = 1; big.length < 12 << 20; i++) big += `line ${i} ${"x".repeat(60)}\n`;
    expect(await text(big, { fromLine: 3, lines: 2 })).toBe(`line 3 ${"x".repeat(60)}\nline 4 ${"x".repeat(60)}\n`);
    const first = await text(big, { fromLine: 1 });
    expect(first.length).toBeLessThanOrEqual(Reads.MAX);
    expect(first.length).toBeGreaterThan(Reads.MAX - 100);
    expect(first).toEndWith("\n");
    expect(await text(big, { fromLine: 100_000_000, lines: 5 })).toBe("");
    await expect(text("y".repeat(Reads.MAX + 10), { fromLine: 1 })).rejects.toThrow("f.txt line 1 is longer than 1048576 bytes; read it with {offset, length} or api.readBytes");
  });
  test("lines end as in Java", async () => {
    expect(await text("a\r\nb\rc\n\nd", { fromLine: 1 })).toBe("a\nb\nc\n\nd\n");
    expect(await text("x".repeat(8191) + "\r\nnext\n", { fromLine: 2 })).toBe("next\n");
    expect(await text("", { fromLine: 1 })).toBe("");
  });
  test("bad bytes far after the lines asked for don't matter, near ones do", async () => {
    const bad = Buffer.from([0xff]), far = Buffer.concat([Buffer.from("one\n" + "x".repeat(20_000)), bad]);
    expect(await text(far, { fromLine: 1, lines: 1 })).toBe("one\n");
    await expect(text(far, { fromLine: 1, lines: 2 })).rejects.toThrow("f.txt is not UTF-8 text; api.readBytes reads it as base64 or hex, or in another charset");
    await expect(text(Buffer.concat([Buffer.from("one\ntwo"), bad]), { fromLine: 1, lines: 1 })).rejects.toThrow("not UTF-8");
  });
  test("a byte range is cut to whole characters at both ends", async () => {
    const t = "aé€😀b"; // 1 + 2 + 3 + 4 + 1 bytes
    expect(await text(t, { offset: 0, length: 11 })).toBe(t);
    expect(await text(t, { offset: 0, length: 4 })).toBe("aé");
    expect(await text(t, { offset: 2, length: 9 })).toBe("€😀b");
  });
  test("binary files as base64 or hex", async () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(await bytes(all)).toEqual({ path: "f.bin", size: 256, offset: 0, length: 256, nextOffset: 256, eof: true, encoding: "base64", content: Buffer.from(all).toString("base64") });
    expect(await bytes(all, { offset: 254, length: 10, encoding: "HEX" })).toMatchObject({ content: "feff", nextOffset: 256, length: 2, encoding: "hex" });
    expect(await bytes(all, { offset: 999 })).toMatchObject({ length: 0, eof: true, content: "" });
    expect(await bytes(new Uint8Array(3 << 20), { offset: 1 << 20 })).toMatchObject({ length: 1 << 20, nextOffset: 2 << 20, eof: false });
  });
  test("charsets decode strictly, and a cut character waits for the next call", async () => {
    expect(await bytes(Buffer.from([0x63, 0x61, 0x66, 0xe9]), { encoding: "latin1" })).toMatchObject({ content: "café", encoding: "ISO-8859-1" });
    expect(await bytes(Buffer.from([0x80, 0x35]), { encoding: "windows-1252" })).toMatchObject({ content: "€5", encoding: "windows-1252" });
    // As ISO-8859-1 0x80 is a control character, not a euro sign, unlike in a browser.
    expect((await bytes(Buffer.from([0x80]), { encoding: "ISO-8859-1" })).content).toBe("\x80");
    expect(await bytes(Buffer.from("héllo", "utf16le"), { encoding: "UTF-16LE", length: 5 })).toMatchObject({ content: "hé", length: 4, nextOffset: 4 });
    // The byte order one file's mark gives holds for that file alone.
    for (const [first, content] of [[0xff, "aé"], [0xfe, "愀\ue900"], [0xff, "aé"]] as const)
      expect((await bytes(Buffer.from([first, first ^ 1, 0x61, 0, 0xe9, 0]), { encoding: "UTF-16" })).content).toBe(content);
    expect((await bytes(Buffer.from([0x82, 0xb1, 0x82, 0xf1]), { encoding: "Shift_JIS" })).content).toBe("こん");
    expect((await bytes(Buffer.from([0x90, 0x30, 0x81, 0x30, 0xc4, 0xe3]), { encoding: "GB18030" })).content).toBe("\u{10000}你");
    expect((await bytes(Buffer.from([0x8f, 0xb0, 0xa1, 0xa4, 0xa2]), { encoding: "EUC-JP" })).content).toBe("丂あ");
    await expect(bytes(Buffer.from([0x6f, 0xff, 0x6b]), { encoding: "UTF-8" })).rejects.toThrow("f.bin has bytes that aren't valid UTF-8 near byte 1; read it with api.readBytes as base64 or hex, or in another charset");
    await expect(bytes("x", { encoding: "klingon" })).rejects.toThrow('unknown charset "klingon"; use a name such as UTF-8');
    expect([charset("x-IBM1006")?.name, charset("ISO-2022-JP")]).toEqual(["x-IBM1006", null]);
  });
  test("wrong options are named", async () => {
    await expect(text("a", { fromLine: 1, offset: 0 })).rejects.toThrow("readFile takes {fromLine, lines} or {offset, length}, not both");
    await expect(text("a", { encoding: "hex" })).rejects.toThrow('readFile doesn\'t take "encoding" (it takes fromLine, length, lines, offset)');
    await expect(bytes("a", { length: 2_000_000 })).rejects.toThrow('"length" must be a whole number from 1 to 1048576');
    await expect(text("a", { fromLine: 0 })).rejects.toThrow('"fromLine" must be a whole number from 1 up');
    await expect(bytes("a", { offset: -1 })).rejects.toThrow('"offset" must be a whole number from 0 up');
    await expect(bytes("a", { encoding: " " })).rejects.toThrow('"encoding" must be base64, hex or a charset name');
  });
  test("describe says which part", () => {
    expect([{}, { fromLine: 10, lines: 50 }, { lines: 5 }, { fromLine: 7 }, { offset: 3 }, { length: 9 }, { encoding: "hex" }].map(Reads.describe))
      .toEqual(["", " (lines 10 to 59)", " (lines 1 to 5)", " (from line 7)", " (bytes from 3, up to 1048576)", " (bytes from 0, up to 9)", " (hex)"]);
  });
  test("lenient text has one mark for an encoded surrogate, as Java's", () => {
    expect(lenient(Buffer.from([0x61, 0xed, 0xa0, 0x80, 0x62, 0xff, 0xe2, 0x82]))).toBe("a\ufffdb\ufffd\ufffd");
  });

  const sparse = <T>(size: number, start: string, f: (o: ReturnType<typeof Plain.openForReading>) => T): Promise<Awaited<T>> => reading(start, f, size);
  // The line has no end within any time that someone would wait.
  test("a wanted line too long to give ends the read", async () => {
    const start = performance.now();
    await expect(sparse(2 ** 42, "one\n", f => Reads.text(f, "f.txt", { fromLine: 2, lines: 1 }))).rejects.toThrow("f.txt line 2 is longer than 1048576 bytes");
    expect(await sparse(2 ** 42, "one\ntwo\n", f => Reads.text(f, "f.txt", { fromLine: 1 }))).toBe("one\ntwo\n");
    expect(performance.now() - start).toBeLessThan(2000);
  });
  test("a read that is given up ends, and many at once leave the thread free", async () => {
    await sparse(2 ** 42, "one\n", async f => {
      const stop = new AbortController(), reads = Array.from({ length: 100 }, () => Reads.text(f, "f.txt", { fromLine: 3 }, stop.signal));
      const { longest, took } = await longestWait(async () => { setTimeout(() => stop.abort(new Error("Esc")), 300); await Promise.allSettled(reads); });
      expect(longest).toBeLessThan(fair(took));
      for (const r of reads) await expect(r).rejects.toThrow("Esc");
    });
  });
  test("many decodes at once share the thread", async () => {
    await reading(Buffer.alloc(Reads.MAX, "é"), async f => {
      const { longest, took } = await longestWait(() => Promise.all(Array.from({ length: 60 }, (_, i) => i % 2 ? Reads.text(f, "f", { offset: 0 }) : Reads.bytes(f, "f", { encoding: "UTF-16LE" }))));
      expect(longest).toBeLessThan(fair(took));
    });
  });
  test("lenient text pauses, and is the same in pieces", async () => {
    const g = new Gen(7), odd = Buffer.from(Array.from({ length: 400_000 }, () => g.of([0x41, 0x80, 0x80, 0xa0, 0xbf, 0xc3, 0xe2, 0x82, 0xed, 0xed, 0xf0, 0x9f, 0xff])));
    const surrogates = Buffer.alloc(60 << 20, Buffer.from([0xed, 0xa0, 0x80]));
    const { longest, took } = await longestWait(() => inSlices(leniently(surrogates)));
    expect(longest).toBeLessThan(fair(took));
    expect(lenient(surrogates.subarray(0, 1_000_000)) === "\ufffd".repeat(333_334)).toBe(true);
    // One piece at a time, as a check on the borders between them.
    const slow = Buffer.from(odd.toString("latin1").replace(/\xed[\xa0-\xbf][\x80-\xbf]?/g, "\xef\xbf\xbd"), "latin1").toString();
    expect(lenient(odd) === slow).toBe(true);
  });
});
