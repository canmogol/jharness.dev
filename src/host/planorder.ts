// The order in which the files of a code edit are written, so that no text is ever in no place: a program that is killed half way leaves every text somewhere.
import type { FileChange } from "../lsp/workspaceedits.ts";

/**
 * First every write, a file that others were renamed from only after those have its text, then every removal. Of names that go round in a ring, such as two that
 * are swapped, the first one's text must be kept elsewhere (kepttexts.ts) before it is written over: `spare` has their paths.
 */
export function inOrder<F extends FileChange>(all: readonly F[]): { order: F[]; spare: ReadonlySet<string> } {
  const written = all.filter(f => f.after !== null), at = new Map(written.map(f => [f.path, f])), order = new Set<F>(), spare = new Set<string>();
  /** The file that must wait for this one, as this one gets its text. */
  const from = (f: F): F | undefined => f.movedFrom === f.path ? undefined : at.get(f.movedFrom ?? "");
  const waits = new Map<F, number>();
  for (const f of written) { const w = from(f); if (w) waits.set(w, (waits.get(w) ?? 0) + 1); }
  const write = (first: F): void => {
    for (let f: F | undefined = first; f !== undefined && !order.has(f);) {
      order.add(f);
      const next = from(f), left: number = next ? waits.get(next)! - 1 : 0;
      if (next) waits.set(next, left);
      f = left === 0 ? next : undefined;
    }
  };
  for (const f of written) if (!waits.get(f)) write(f);
  for (const f of written) if (!order.has(f)) {
    spare.add(f.path);
    write(f);
  }
  return { order: [...order, ...all.filter(f => f.after === null)], spare };
}
