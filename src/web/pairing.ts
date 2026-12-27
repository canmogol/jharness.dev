// Spec 100 (D-133): a one-time pairing code, shown as a QR code, gives a browser a cookie that opens the control page without a
// token in the address.
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { HostClock } from "../events/clock.ts";
import { strip } from "../events/paths.ts";

/** How long a pairing code is good for. */
const PAIR_MS = 10 * 60_000;
/** Wrong tries after which the pairing code is void. */
export const PAIR_TRIES = 5;
/** Browsers paired at once; the oldest is dropped. */
const MAX_PAIRED = 8;
/** Letters and digits that can't be mistaken for one another: 32 of them, so a code of 8 is 40 bits. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export const newToken = (): string => randomBytes(32).toString("base64url");
/** Compares without telling by its time how much is right. */
export function same(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class Pairing {
  readonly #clock: HostClock;
  #code: string | null = null;
  #until = 0;
  #wrong = 0;
  readonly #cookies: string[] = [];
  /** @param cookieName one per viewer, as Tailscale Serve gives every path of a host the same cookies */
  constructor(readonly cookieName: string, clock: HostClock) { this.#clock = clock; }

  /** A new code, such as K7QM-2XPA; the one before it stops working. It works once, and five wrong tries void it. */
  newCode(): string {
    const c = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    this.#code = c;
    this.#until = this.#clock.now() + PAIR_MS;
    this.#wrong = 0;
    return `${c.slice(0, 4)}-${c.slice(4)}`;
  }
  /** The cookie for the right code, which is then used up; else null, and whether this try voided the code. */
  redeem(given: string): { cookie: string | null; voided: boolean } {
    if (this.#code !== null && this.#clock.now() < this.#until && same(this.#code, given.replaceAll("-", "").toUpperCase())) {
      this.#code = null;
      const cookie = newToken();
      if (this.#cookies.length >= MAX_PAIRED) this.#cookies.shift();
      this.#cookies.push(cookie);
      return { cookie, voided: false };
    }
    const voided = this.#code !== null && ++this.#wrong >= PAIR_TRIES;
    if (voided) this.#code = null;
    return { cookie: null, voided };
  }
  /** Whether a Cookie header has one that a pairing gave. */
  knows(header: string | null): boolean {
    const name = this.cookieName + "=";
    return (header ?? "").split(";").map(strip).some(c => c.startsWith(name) && this.#cookies.some(p => same(p, c.slice(name.length))));
  }
}
