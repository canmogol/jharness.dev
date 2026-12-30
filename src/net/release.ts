// What a release says of itself, and who says it (spec 218, D-253): `release.json` names the version and each archive's size and SHA-256, and
// `release.json.sig` is an Ed25519 signature over its exact bytes. Nothing in the text is used before the signature is checked.
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import KEYS_FILE from "../../assets/release-keys.txt" with { type: "text" };
import { isObject, type Fields } from "../events/json.ts";

/** A release, or something of it, that isn't taken; the message says why, and nothing was changed. */
export class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };

export interface ReleaseKey {
  readonly name: string;
  /** The first 16 hex digits of the SHA-256 of its DER form. */
  readonly id: string;
  readonly key: KeyObject;
}
/** The keys of a file with a line each: a name, a space, and the public key's DER form in base64. */
export function keysOf(text: string): ReleaseKey[] {
  return text.replace(/\n$/, "").split("\n").map(line => {
    const [, name = "", base64 = ""] = /^([a-z]+) ([A-Za-z0-9+/=]+)$/.exec(line) ?? [], der = Buffer.from(base64, "base64");
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519") throw new Error(`the release key ${name} isn't an Ed25519 key`);
    return { name, id: createHash("sha256").update(der).digest("hex").slice(0, 16), key };
  });
}
/** The keys that count, and no others: the one the release workflow signs with, and a backup that is kept offline. Nothing at run time adds one. */
export const KEYS: readonly ReleaseKey[] = keysOf(KEYS_FILE);

export const SIGNATURE_BYTES = 64;
/** The key that signed these bytes; refuses them when none of the keys did. */
export function signerOf(text: Uint8Array, signature: Uint8Array, keys: readonly ReleaseKey[]): ReleaseKey {
  if (signature.length !== SIGNATURE_BYTES) refuse(`release.json.sig has ${signature.length} bytes and not ${SIGNATURE_BYTES}`);
  return keys.find(k => verify(null, text, k.key, signature)) ?? refuse("the signature of release.json isn't by a key that this jharness trusts");
}

/** An archive as the release names it. */
export interface ReleaseFile { readonly sha256: string; readonly bytes: number }
export interface Release { readonly version: string; readonly files: Fields }

/** A release's version. It goes into an address, so it is nothing but three numbers. */
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
/** The version that --version names, with or without a v before it; null for anything else. */
export const asked = (given: string): string | null => { const v = given.replace(/^v/, ""); return VERSION.test(v) ? v : null; };
/** Whether `a` comes after `b`. What has a suffix, such as 0.1.0-SNAPSHOT, comes before the release of its numbers; two suffixes aren't told apart. */
export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map(v => {
    const [numbers = "", ...suffix] = v.split("-"), m = VERSION.exec(numbers);
    if (m === null) throw new Error(`${v} isn't a version`);
    return [...m.slice(1).map(Number), suffix.length === 0 ? 1 : 0];
  }) as [number[], number[]];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at]! > y[at]!;
}

/** How many names the objects in a value have. */
const names = (v: unknown): number => typeof v !== "object" || v === null ? 0
  : Object.values(v).reduce<number>((n, x) => n + names(x), Array.isArray(v) ? 0 : Object.keys(v).length);
/**
 * The JSON in a text. JSON.parse, as the reader for logs passes over what follows the value. It keeps the last of two equal names, and another reader of the same
 * signed bytes may keep the first, so a name that is there twice is refused: in valid JSON a string before a colon is a name, and each must have arrived.
 */
function json(bytes: Uint8Array): Fields {
  let v: unknown, lost: number;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    v = JSON.parse(text);
    lost = [...text.matchAll(/"(?:[^"\\]|\\.)*"[ \t\r\n]*(:?)/g)].filter(m => m[1] !== "").length - names(v);
  } catch (e) { return refuse("release.json can't be read: " + (e as Error).message); }
  if (!isObject(v)) return refuse("release.json isn't a JSON object");
  return lost === 0 ? v : refuse("release.json has a name twice");
}
const shown = (v: unknown): string => JSON.stringify(v) ?? "nothing";

/**
 * Reads the text of `release.json`, whose signature was checked. Fields it doesn't know are passed over, so that a later release may add some.
 * @param wanted the version it must be of, or null for any
 */
export function release(text: Uint8Array, wanted: string | null): Release {
  const { name, version, channel, files } = json(text);
  if (name !== "jharness") refuse(`release.json is of ${shown(name)} and not of jharness`);
  if (channel !== "stable") refuse(`release.json is of the channel ${shown(channel)} and not "stable"`);
  if (typeof version !== "string" || !VERSION.test(version)) return refuse(`release.json is of version ${shown(version)}, which isn't X.Y.Z`);
  if (wanted !== null && version !== wanted) refuse(`release.json is of version ${version} and not ${wanted}`);
  return isObject(files) ? { version, files } : refuse("release.json names no files");
}
/** What the release says of one archive. */
export function fileOf({ version, files }: Release, name: string): ReleaseFile {
  const f = Object.hasOwn(files, name) ? files[name] : refuse(`release ${version} has no ${name}, so there is no build of it for this system`);
  const { sha256, bytes } = isObject(f) ? f : {};
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return refuse(`release.json has no SHA-256 for ${name}`);
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) return refuse(`release.json has no size for ${name}`);
  return { sha256, bytes };
}
