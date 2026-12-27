// IP addresses and ranges of them, read as java.net.InetAddress.ofLiteral reads them. What is compared, shown and connected to is
// always the bytes, never a spelling: 127.1, 2130706433 and ::ffff:127.0.0.1 are all 127.0.0.1.
import { networkInterfaces } from "node:os";

export interface Address {
  /** 4 or 16. An IPv4 address inside an IPv6 one (::ffff:a.b.c.d) is only its 4. */
  readonly bytes: Uint8Array;
  /** An IPv6 address's zone, such as eth0 or 2. */
  readonly zone?: string;
}

const digit = (c: string, radix: number): number => { const d = "0123456789abcdef".indexOf(c.toLowerCase()); return c !== "" && d < radix ? d : -1; };
/** a.b.c.d, or fewer parts of which the last fills the rest, always decimal: 010 is ten. */
function v4(s: string): Uint8Array | null {
  if (!/^[0-9]+(\.[0-9]+){0,3}$/.test(s) || s.length > 15) return null;
  const parts = s.split(".").map(Number), last = parts.pop()!, room = 4 - parts.length;
  if (parts.some(p => p > 255) || last >= 2 ** (8 * room)) return null;
  return Uint8Array.from([...parts, ...Array.from({ length: room }, (_, i) => Math.floor(last / 2 ** (8 * (room - 1 - i))) % 256)]);
}
function v6(s: string): Uint8Array | null {
  const out: number[] = [];
  let zeros = -1, from = 0, i = 0;
  if (s.startsWith(":")) { if (s[1] !== ":") return null; i = from = 1; }
  while (i < s.length) {
    let value = 0;
    for (; digit(s[i] ?? "", 16) >= 0; i++) if ((value = value * 16 + digit(s[i]!, 16)) > 0xffff) return null;
    const some = i > from, c = s[i];
    if (c === ":" || c === undefined) {
      if (some) {
        if (out.length > 14 || c === ":" && i + 1 === s.length) return null;
        out.push(value >> 8, value & 0xff);
      } else if (zeros >= 0) return null;
      else zeros = out.length;
      from = ++i;
      continue;
    }
    // An IPv4 address, whole, may end it.
    const tail = c === "." && out.length <= 12 && s.slice(from).split(".").length === 4 ? v4(s.slice(from)) : null;
    if (!tail) return null;
    out.push(...tail);
    break;
  }
  if (zeros >= 0) {
    if (out.length === 16) return null;
    out.splice(zeros, 0, ...new Array<number>(16 - out.length).fill(0));
  }
  return out.length === 16 ? Uint8Array.from(out) : null;
}
/** The 4 bytes of an IPv4 address inside an IPv6 one; else the same bytes. */
const unmapped = (b: Uint8Array): Uint8Array => b.length === 16 && b.subarray(0, 10).every(x => x === 0) && b[10] === 0xff && b[11] === 0xff ? b.slice(12) : b;

/** The address a text spells, or null when it doesn't spell one. */
export function parse(text: string): Address | null {
  const four = v4(text);
  if (four) return { bytes: four };
  const s = text.length > 2 && text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text, at = s.indexOf("%");
  const six = v6(at < 0 ? s : s.slice(0, at)), bytes = six && unmapped(six);
  if (!bytes || at < 0) return bytes && { bytes };
  const zone = s.slice(at + 1);
  if (bytes.length === 4 || zone === "") return null;
  if (/^[0-9]+$/.test(zone) && Number(zone) < 2 ** 31) return { bytes, zone: String(Number(zone)) };
  // A name counts only when it is an interface's that has such an address.
  const local = (b: Uint8Array, second: number): boolean => b[0] === 0xfe && (b[1]! & 0xc0) === second;
  const fits = (b: Uint8Array | null): boolean => b !== null && [0x80, 0xc0].every(k => !local(bytes, k) || local(b, k));
  return networkInterfaces()[zone]?.some(a => a.family === "IPv6" && fits(v6(a.address.replace(/%.*/, "")))) ? { bytes, zone } : null;
}
/** The address a text spells; a RangeError when it doesn't. */
export function literal(text: string): Address {
  const a = parse(text);
  if (a) return a;
  throw new RangeError(`Invalid IP address literal: ${text}`.replace(/ +/g, " ").replace(/ $/, ""));
}
/** As InetAddress.getHostAddress: an IPv6 address has all of its eight groups. */
export const text = ({ bytes, zone }: Address): string => bytes.length === 4 ? bytes.join(".")
  : Array.from({ length: 8 }, (_, i) => (bytes[2 * i]! * 256 + bytes[2 * i + 1]!).toString(16)).join(":") + (zone === undefined ? "" : "%" + zone);

/** A base address and how many of its bits count. IPv4 and IPv6 never match each other. */
export interface Range { readonly base: Uint8Array; readonly bits: number }
export function rangeOf({ bytes }: Address, bits: number): Range {
  const max = bytes.length * 8;
  if (bits < 0 || bits > max) throw new RangeError(`prefix /${bits} out of range (0 to ${max})`);
  return { base: bytes, bits };
}
/** 10.0.0.0/8, ::1, fc00::/7. */
export function range(text: string): Range {
  const slash = text.indexOf("/"), a = literal(slash < 0 ? text : text.slice(0, slash)), bits = text.slice(slash + 1);
  if (slash < 0) return rangeOf(a, a.bytes.length * 8);
  if (!/^[0-9]{1,3}$/.test(bits)) throw new RangeError("bad prefix length " + bits);
  return rangeOf(a, Number(bits));
}
export const contains = ({ base, bits }: Range, { bytes }: Address): boolean => bytes.length === base.length
  && base.every((b, i) => { const left = bits - 8 * i, mask = left >= 8 ? 0xff : left <= 0 ? 0
    : 0xff << (8 - left) & 0xff; return (b & mask) === (bytes[i]! & mask); });
