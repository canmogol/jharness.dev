// Spec 228: names compared as the file systems that ignore case compare them. APFS folds case fully (ſ is s, ß is ss) and
// ignores normalization; HFS+ also ignores some invisible characters, and exFAT on macOS ends a name at either of two of
// the private use area. Two names with one key may be one file there, whether or not it exists yet, so a protected name is
// refused in every spelling, and on every system: a repository made on one is checked out on another.

/** The one form that every spelling of a name, or of a path's names, has. */
export const key = (name: string): string =>
  /^[\0-\x7f]*$/.test(name) ? name.toUpperCase() : fold(withoutIgnored(name).normalize("NFD")).normalize("NFC");

/** Case folded fully, one character to several where Unicode says so (ß and ẞ to SS). */
export const fold = (s: string): string => s.toLowerCase().toUpperCase();

/**
 * Without the characters HFS+ ignores in a name (joiners, direction marks, the byte order mark), and each name cut at the
 * first of the two that end one on exFAT.
 */
export const withoutIgnored = (s: string): string =>
  s.replace(/[\uf000\uf02a][^/]*/g, "").replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "");

export const same = (a: string, b: string): boolean => key(a) === key(b);

/** Whether a '/'-separated workspace path is the project's .jharness folder or lies in it, in any spelling. */
export const inProjectFolder = (relative: string): boolean => same(relative.split("/", 1)[0]!, ".jharness");

/**
 * Whether the path is or lies in a .jharness folder at any depth. A folder of the workspace may be a workspace of its own,
 * one the user trusts, so the agent changes none of them.
 */
export const inAnyProjectFolder = (relative: string): boolean => relative.split("/").some(n => same(n, ".jharness"));
