// The reader of a release's archive, against what tar really writes and what it never should (spec 218).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Refused } from "../../src/net/release.ts";
import { MAX_ENTRIES, MAX_UNPACKED, unpack } from "../../src/net/releasearchive.ts";
import { archive, tar, type TarEntry } from "../support/signedrelease.ts";
import { cleanUp, file, MAC, temp } from "../support/help.ts";

afterEach(cleanUp);
const TOP = "jharness-linux-amd64";
/** The archive in pieces of this size, as from a file. */
const pieces = (b: Uint8Array, size = 1000): ReadableStream<Uint8Array<ArrayBuffer>> => { let at = 0; return new ReadableStream({ pull(c) {
  if (at >= b.length) c.close(); else c.enqueue(new Uint8Array(b.subarray(at, at += size))); } }); };
async function read(packed: Uint8Array, limits?: { unpacked: number; entries: number }, size?: number): Promise<Record<string, string>> {
  const got: Record<string, string> = {};
  await unpack(pieces(packed, size), TOP, path => { got[path] = ""; return b => { got[path] += Buffer.from(b).toString("latin1"); }; }, limits);
  return got;
}
const DIR: TarEntry = { name: TOP + "/", type: "5" }, A: TarEntry = { name: TOP + "/a", body: "hello" };
const refused = async (entries: readonly TarEntry[], why: string): Promise<void> => {
  const e = await read(gzipSync(tar(entries))).then(() => null, (x: unknown) => x);
  expect(e, why).toBeInstanceOf(Refused);
  expect((e as Error).message).toContain(why);
};

describe("ReleaseArchiveTest", () => {
  test("readsWhatTheSystemsTarWrites", async () => {
    const at = temp(), files: Record<string, string> = { jharness: "x".repeat(200_000), empty: "", exact: "y".repeat(512),
      ["third-party-licenses/com.example/a-library/" + "long-".repeat(15) + "LICENSE"]: "long",
      // Such a name fits no header of macOS's tar, which then writes one of pax's.
      ...MAC ? {} : { ["third-party-licenses/" + "n".repeat(150)]: "longer" } };
    for (const [name, body] of Object.entries(files)) file(join(at, TOP, name), body);
    mkdirSync(join(at, TOP, "nothing"));
    const p = Bun.spawnSync(["tar", "--no-xattrs", "-C", at, "-czf", join(at, "a.tar.gz"), TOP], { env: { PATH: process.env["PATH"], COPYFILE_DISABLE: "1" } });
    expect(p.exitCode).toBe(0);
    for (const size of [7, 700, 1 << 16]) expect(await read(readFileSync(join(at, "a.tar.gz")), undefined, size)).toEqual(files);
    symlinkSync("jharness", join(at, TOP, "link"));
    Bun.spawnSync(["tar", "--no-xattrs", "-C", at, "-czf", join(at, "b.tar.gz"), TOP], { env: { PATH: process.env["PATH"], COPYFILE_DISABLE: "1" } });
    await expect(read(readFileSync(join(at, "b.tar.gz")))).rejects.toThrow('link", which is neither a plain file nor a folder (type "2")');
  });
  test("readsTheFormOfMacOSToo", async () => {
    const ustar = (prefix: string) => (h: Buffer): void => { h.write("ustar\x0000", 257, "latin1"); h.write(prefix, 345); h.write("00000000005 ", 124); };
    expect(await read(gzipSync(tar([DIR, { name: TOP + "/d", type: "5" }, { name: "a", body: "hello", odd: ustar(TOP + "/d") }])))).toEqual({ "d/a": "hello" });
    expect(await read(gzipSync(tar([DIR, { ...A, odd: h => { h.write("not a prefix", 345); } }]))), "GNU's header has no prefix").toEqual({ a: "hello" });
  });
  test("aNameOutsideItsFolderIsRefused", async () => {
    for (const name of [`${TOP}/../x`, `${TOP}/..`, `${TOP}/./x`, `${TOP}//x`, `/${TOP}/x`, `${TOP}/x\n`, `${TOP}/x y`, `${TOP}/\x1b[2J`, `${TOP}/é`, `${TOP}/`, ""]) await refused([DIR, { name, body: "x" }], "a name that isn't taken");
    for (const name of ["x", "other/x", TOP, TOP + "x/y", TOP + "/none/x"]) await refused([DIR, { name, body: "x" }], "whose folder isn't in it");
    await refused([A], "whose folder isn't in it");
    await refused([{ name: "other/", type: "5" }], "whose folder isn't in it");
    await refused([DIR, A, { name: TOP + "/a/b", body: "below a file" }], "whose folder isn't in it");
    await refused([DIR, { name: `${TOP}/${"a/../".repeat(30)}x`, body: "x" }], "a name that isn't taken");
  });
  test("nothingButFilesAndFoldersIsTaken", async () => {
    for (const type of ["1", "2", "3", "4", "6", "7", "x", "g", "K", "S", "V", "A", "\0", " "]) await refused([DIR, { name: TOP + "/a", type, link: "/etc/passwd" }], "neither a plain file nor a folder");
    await refused([DIR, { name: TOP + "/d", type: "5", body: "x" }], "a folder with a size");
  });
  test("aNameTwiceIsRefusedInAnyCase", async () => {
    await refused([DIR, A, A], "twice");
    await refused([DIR, A, { name: TOP + "/A", body: "x" }], "twice");
    await refused([DIR, DIR], "twice");
    await refused([DIR, A, { name: TOP + "/a", type: "5" }], "twice");
  });
  test("aLongNameIsGNUsAndComesBeforeItsFile", async () => {
    const long = `${TOP}/${"n".repeat(120)}`;
    await refused([DIR, { name: "@LongLink", type: "L", body: long }, A], "neither a plain file");
    await refused([DIR, { name: "././@LongLink", type: "L", body: "n".repeat(1025) }, A], "neither a plain file");
    await refused([DIR, { name: "././@LongLink", type: "L", body: long }, { name: "././@LongLink", type: "L", body: long }, A], "neither a plain file");
    await refused([DIR, { name: "././@LongLink", type: "L", body: long }], "ends after a long name");
    await refused([DIR, { name: "././@LongLink", type: "L", body: "/etc/x" }, A], "a name that isn't taken");
  });
  test("aDamagedHeaderIsRefused", async () => {
    await refused([DIR, { ...A, odd: h => { h.write("77777777777\0", 124); } }], "in the middle of a file");
    for (const size of ["\x80\0\0\0\0\0\0\0\0\0\0\x05", "-0000000005\0", "0000000008\0\0", "\0\0\0\0\0\0\0\0\0\0\0\0", " 0000000005\0", "5\x005\0\0\0\0\0\0\0\0\0"]) await refused([DIR, { ...A, odd: h => { h.write(size, 124, "latin1"); } }], "an odd size");
    await refused([DIR, { ...A, odd: h => { h.write("notar  \0", 257); } }], "isn't ustar's");
    const t = tar([DIR, A]);
    t[512 + 3]! ^= 1;
    await expect(read(gzipSync(t))).rejects.toThrow("a damaged header");
  });
  test("whatIsCutOrGoesOnIsRefused", async () => {
    const whole = tar([DIR, A]), packed = gzipSync(whole);
    for (const n of [0, 100, 512, 1000, 1030, 1536, 2048]) await expect(read(gzipSync(whole.subarray(0, n))), String(n)).rejects.toThrow(Refused);
    expect(await read(gzipSync(whole.subarray(0, 1536 + 1024)))).toEqual({ a: "hello" });
    for (const n of [0, 10, packed.length - 9, packed.length - 1]) await expect(read(packed.subarray(0, n)), String(n)).rejects.toThrow(Refused);
    await expect(read(Buffer.concat([packed, Buffer.from("more")]))).rejects.toThrow("can't be unpacked");
    await expect(read(Buffer.concat([packed, packed])), "a second archive after the first").rejects.toThrow("goes on after its end");
    const wrong = Buffer.from(packed);
    wrong[packed.length - 6]! ^= 1;
    await expect(read(wrong), "gzip's checksum").rejects.toThrow("can't be unpacked");
    await expect(read(Buffer.from("no gzip"))).rejects.toThrow("can't be unpacked");
  });
  test("aBombIsLeftBeforeItIsUnpacked", async () => {
    expect([MAX_UNPACKED, MAX_ENTRIES]).toEqual([1_000_000_000, 20_000]);
    const big = gzipSync(tar([DIR, { name: TOP + "/a", body: Buffer.alloc(3_000_000) }]));
    let got = 0;
    await expect(unpack(pieces(big, 100), TOP, () => b => { got += b.length; }, { unpacked: 1_000_000, entries: 10 })).rejects.toThrow("unpacks to more than 1000000 bytes");
    expect(got).toBeLessThanOrEqual(1_000_000);
    await expect(read(gzipSync(tar([DIR], Buffer.alloc(3_000_000)))), "padding is within the real limit").resolves.toEqual({});
    await expect(read(gzipSync(tar([DIR], Buffer.alloc(3_000_000))), { unpacked: 1_000_000, entries: 10 }), "padding counts").rejects.toThrow("unpacks to more");
    const many = [DIR, ...Array.from({ length: 10 }, (_, i) => ({ name: `${TOP}/${i}` }))];
    await expect(read(gzipSync(tar(many)), { unpacked: 1e6, entries: 10 })).rejects.toThrow("holds more than 10 entries");
    expect(Object.keys(await read(gzipSync(tar(many)), { unpacked: 1e6, entries: 11 }))).toHaveLength(10);
  });
  test("givesUpWhenATakerDoes", async () => {
    let cancelled = false;
    const b = gzipSync(tar([DIR, A])), source = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(new Uint8Array(b)); }, cancel() { cancelled = true; } });
    await expect(unpack(source, TOP, () => () => { throw new Error("the disk is full"); })).rejects.toThrow("the disk is full");
    expect(cancelled).toBe(true);
  });
  test("theArchiveOfTheOtherTestsIsOne", async () => {
    const got = await read(archive("linux-amd64", "1.2.3", { "jharness-engine": "e", jharness: "j" }));
    expect(Object.keys(got)).toEqual(["jharness-engine", "jharness", "sbom.cdx.json", "LICENSE", "README.md", "THIRD-PARTY-NOTICES.md", "third-party-licenses/bun/LICENSE.md"]);
  });
});
