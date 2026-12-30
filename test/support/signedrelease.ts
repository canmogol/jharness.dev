// A release made and signed by a test, with keys of its own (spec 218).
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { gzipSync } from "node:zlib";
import { keysOf, type ReleaseKey } from "../../src/net/release.ts";

export interface Signer { readonly secret: KeyObject; /** The line of a keys file. */ readonly line: string; readonly key: ReleaseKey }
export function signer(name = "release"): Signer {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519"),
    line = `${name} ${publicKey.export({ format: "der", type: "spki" }).toString("base64")}\n`;
  return { secret: privateKey, line, key: keysOf(line)[0]! };
}
export const signed = (text: string | Uint8Array, by: Signer): Buffer => sign(null, Buffer.from(text as string), by.secret);
export const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** One entry of an archive; `type` as tar has it. */
export interface TarEntry { readonly name: string; readonly body?: string | Uint8Array; readonly type?: string; readonly link?: string;
  /** What to write over the finished header, before its checksum is made. */ readonly odd?: (h: Buffer) => void }
/** The entries as a tar, one header each as GNU's writes them; a name over 100 characters gets a header of its own. */
export function tar(entries: readonly TarEntry[], end = Buffer.alloc(10240)): Buffer {
  const parts: Buffer[] = [];
  const put = ({ name, body = "", type = "0", link = "", odd }: TarEntry): void => {
    if (Buffer.byteLength(name) > 100) put({ name: "././@LongLink", type: "L", body: name + "\0" });
    const b = Buffer.from(body as string), h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write("0000644\0", 100);
    h.write(b.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write("00000000000\0", 136);
    h.write(type, 156);
    h.write(link, 157);
    h.write("ustar  \0", 257);
    odd?.(h);
    h.write("        ", 148);
    h.write(h.reduce((n, x) => n + x, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(h, b, Buffer.alloc((512 - b.length % 512) % 512));
  };
  entries.forEach(put);
  return Buffer.concat([...parts, end]);
}
/** What scripts/package.sh packs, with these programs. */
export function archive(target: string, version: string, programs: Readonly<Record<string, string | Uint8Array>>, more: readonly TarEntry[] = []): Buffer {
  const top = `jharness-${target}/`;
  return gzipSync(tar([
    { name: top, type: "5" }, ...Object.entries(programs).map(([name, body]) => ({ name: top + name, body })),
    { name: top + "sbom.cdx.json", body: JSON.stringify({ metadata: { component: { name: "jharness", version } } }) },
    { name: top + "LICENSE", body: "the license of " + version }, { name: top + "README.md", body: "read me" },
    { name: top + "THIRD-PARTY-NOTICES.md", body: "notices of " + version }, { name: top + "third-party-licenses/", type: "5" },
    { name: top + "third-party-licenses/bun/", type: "5" }, { name: top + "third-party-licenses/bun/LICENSE.md", body: "bun's" }, ...more,
  ]));
}

/** This system as the archives name it. */
export const TARGET = `${process.platform === "darwin" ? "macos" : "linux"}-${process.arch === "arm64" ? "aarch64" : "amd64"}`, NAME = `jharness-${TARGET}.tar.gz`;
/** The files of releases, as GitHub gives them: by what follows /releases/ in the address. */
export class Releases implements Disposable {
  readonly files = new Map<string, Uint8Array | string | { readonly to: string }>();
  readonly asked: string[] = [];
  /** Runs when a file is asked for. */
  before: (path: string) => unknown = () => {};
  readonly #server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: async r => {
    const path = new URL(r.url).pathname.slice(1), f = this.files.get(path);
    this.asked.push(path);
    await this.before(path);
    if (f === undefined) return new Response(null, { status: 404 });
    return typeof f === "object" && "to" in f ? new Response(null, { status: 302, headers: { Location: f.to } }) : new Response(new Uint8Array(Buffer.from(f as string)));
  } });
  readonly by = signer();
  get source(): { base: string; servers: string[] } { const base = `http://127.0.0.1:${this.#server.port}`; return { base, servers: [base] }; }
  /** Puts a version out as the newest, and under its own address. `text` changes the manifest before it is signed. */
  publish(version: string, packed: Uint8Array, text: (m: Record<string, unknown>) => unknown = m => m, by = this.by): void {
    const m = JSON.stringify(text({ name: "jharness", version, channel: "stable", published: "2027-01-05T10:00:00Z", files: { [NAME]: { sha256: sha256(packed), bytes: packed.length } } }));
    for (const at of ["latest/download/", `download/v${version}/`]) {
      this.files.set(at + "release.json", m);
      this.files.set(at + "release.json.sig", signed(m, by));
      this.files.set(at + NAME, packed);
    }
  }
  [Symbol.dispose](): void { void this.#server.stop(true); }
}
