// What a release must prove before anything of it is fetched (spec 218).
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as R from "../../src/net/release.ts";
import { sha256, signed, signer } from "../support/signedrelease.ts";

const OURS = signer(), BACKUP = signer("backup"), KEYS = [OURS.key, BACKUP.key], bytes = (s: string): Buffer => Buffer.from(s);
const FILE = { sha256: "ab".repeat(32), bytes: 186_451_511 }, FILES = { "jharness-linux-amd64.tar.gz": FILE };
const manifest = (more: object = {}): string => JSON.stringify({ name: "jharness", version: "0.0.8", channel: "stable", published: "2027-01-05T10:00:00Z", files: FILES, ...more });

describe("ReleaseTest", () => {
  test("eitherKeySignsAndNoOther", () => {
    const text = bytes(manifest());
    expect(R.signerOf(text, signed(text, OURS), KEYS)).toBe(OURS.key);
    expect(R.signerOf(text, signed(text, BACKUP), KEYS)).toBe(BACKUP.key);
    const other = signed(text, signer());
    expect(() => R.signerOf(text, other, KEYS)).toThrow("the signature of release.json isn't by a key that this jharness trusts");
    expect(() => R.signerOf(text, signed(text, OURS), [])).toThrow(R.Refused);
  });
  test("aChangedTextOrSignatureIsRefused", () => {
    const text = bytes(manifest()), sig = signed(text, OURS);
    for (let i = 0; i < text.length; i += 7) { const b = Buffer.from(text); b[i]! ^= 1; expect(() => R.signerOf(b, sig, KEYS)).toThrow(R.Refused); }
    for (let i = 0; i < 64; i++) { const s = Buffer.from(sig); s[i]! ^= 1; expect(() => R.signerOf(text, s, KEYS)).toThrow(R.Refused); }
    for (const s of [sig.subarray(0, 63), Buffer.concat([sig, bytes("x")]), Buffer.alloc(0), Buffer.alloc(64)]) expect(() => R.signerOf(text, s, KEYS)).toThrow(R.Refused);
    expect(() => R.signerOf(text, sig.subarray(0, 63), KEYS)).toThrow("release.json.sig has 63 bytes and not 64");
  });
  test("theProgramTrustsTheTwoKeysOfTheRepositoryAlone", () => {
    const lines = readFileSync(join(import.meta.dir, "../../assets/release-keys.txt"), "utf8").trim().split("\n").map(l => l.split(" "));
    expect(R.KEYS.map(k => k.name)).toEqual(["release", "backup"]);
    expect(R.KEYS.map(k => k.id)).toEqual(lines.map(([, der]) => sha256(Buffer.from(der!, "base64")).slice(0, 16)));
    expect(new Set(R.KEYS.map(k => k.id)).size).toBe(2);
    expect(R.KEYS[0]!.id).toMatch(/^[0-9a-f]{16}$/);
  });
  test("aKeysFileWithAnythingElseIsAMistake", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    for (const text of ["", "release\n", "release xyz\n", `release ${rsa}\n`, OURS.line + "\n" + OURS.line, OURS.line.trim() + " more\n"]) expect(() => R.keysOf(text), text).toThrow();
  });

  const read = (text: string | Buffer, wanted: string | null = null): R.Release => R.release(Buffer.from(text as string), wanted);
  test("readsWhatItNeedsAndPassesOverTheRest", () => {
    expect(read(manifest({ later: { a: [1, { b: 2 }] } }))).toEqual({ version: "0.0.8", files: FILES });
    expect(R.fileOf(read(manifest({ files: { "jharness-linux-amd64.tar.gz": { ...FILE, more: 1 }, later: 3 } })), "jharness-linux-amd64.tar.gz")).toEqual(FILE);
    expect(read(manifest(), "0.0.8").version).toBe("0.0.8");
  });
  test("anotherNameChannelOrVersionIsRefused", () => {
    expect(() => read(manifest({ name: "other" }))).toThrow('release.json is of "other" and not of jharness');
    expect(() => read(manifest({ channel: "trial" }))).toThrow('release.json is of the channel "trial" and not "stable"');
    expect(() => read(manifest(), "0.0.9")).toThrow("release.json is of version 0.0.8 and not 0.0.9");
    for (const version of ["0.0", "v0.0.8", "0.0.8-SNAPSHOT", "0.0.08", "0.0.8/../../x", "0.0.8\n", "1.2.1234567890", 8, null]) expect(() => read(manifest({ version })), String(version)).toThrow(R.Refused);
    for (const k of ["name", "version", "channel", "files"]) expect(() => read(manifest({ [k]: undefined })), k).toThrow(R.Refused);
  });
  test("aNameTwiceIsRefusedHoweverItIsWritten", () => {
    const twice = [
      manifest().replace("{", '{"version": "0.0.9",'), manifest().replace("{", '{"\\u0076ersion" : "0.0.9",'),
      manifest().replace('"bytes"', '"sha256"'), manifest().replace('"files":{', '"files":{"jharness-linux-amd64.tar.gz":{},'), manifest({ later: 1 }).replace('"later":1', '"later":[{"a":1,"a":1}]'),
    ];
    for (const t of twice) expect(() => read(t), t).toThrow("release.json has a name twice");
    expect(read(manifest({ later: 'a "version": in a text, \\"x\\": too', __proto__x: [":"] })).version).toBe("0.0.8");
    expect(read(manifest().replace("{", '{"__proto__": {"version": "9.9.9"},')).version).toBe("0.0.8");
  });
  test("whatIsNotAPlainObjectOfJsonIsRefused", () => {
    for (const t of ["", "null", "[]", "3", '"x"', "{", manifest() + "{}", manifest() + " x", "\ufeff" + manifest(), "[".repeat(60_000)]) expect(() => read(t), t.slice(0, 20)).toThrow(R.Refused);
    expect(() => read(Buffer.concat([bytes(manifest().slice(0, -1)), Buffer.from([0x2c, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])])), "not UTF-8").toThrow(R.Refused);
  });
  test("anEntryWithoutAChecksumOrASizeIsRefused", () => {
    const NAME = "jharness-linux-amd64.tar.gz", of = (f: unknown): R.Release => read(manifest({ files: { [NAME]: f } }));
    for (const f of [null, {}, { sha256: FILE.sha256 }, { bytes: 1 }, { ...FILE, bytes: 0 }, { ...FILE, bytes: -1 }, { ...FILE, bytes: 1.5 }, { ...FILE, bytes: "5" }, { ...FILE, bytes: 2 ** 60 },
      { ...FILE, sha256: "AB".repeat(32) }, { ...FILE, sha256: "ab".repeat(31) }, { ...FILE, sha256: "ab".repeat(32) + "\n" }]) expect(() => R.fileOf(of(f), NAME), JSON.stringify(f)).toThrow(R.Refused);
    for (const name of ["jharness-plan9-mips.tar.gz", "constructor", "__proto__"]) expect(() => R.fileOf(read(manifest()), name)).toThrow(`release 0.0.8 has no ${name}, so there is no build of it for this system`);
    for (const files of [null, [], "x"]) expect(() => read(manifest({ files }))).toThrow(R.Refused);
  });
  test("versionsAreComparedByTheirNumbers", () => {
    const order = ["0.0.6", "0.0.7", "0.0.10-SNAPSHOT", "0.0.10", "0.1.0-SNAPSHOT", "0.1.0", "0.2.0", "1.0.0", "10.0.0"];
    for (const [i, a] of order.entries()) for (const [j, b] of order.entries()) expect(R.newer(a, b), `${a} ${b}`).toBe(i > j);
    expect(R.newer("0.1.0-preview.1", "0.1.0-SNAPSHOT"), "neither").toBe(false);
    expect(() => R.newer("1.0.0", "what")).toThrow();
  });
  test("aVersionOnTheCommandLineIsThreeNumbers", () => {
    expect([R.asked("0.0.8"), R.asked("v0.0.8")]).toEqual(["0.0.8", "0.0.8"]);
    for (const v of ["", "v", "latest", "0.0", "0.0.8.1", "vv0.0.8", "0.0.8-SNAPSHOT", "../0.0.8", "0.0.8/x", "0.0.8 ", "0.0.8\n", "٠.0.8", "00.0.8"]) expect(R.asked(v), v).toBeNull();
  });
});
