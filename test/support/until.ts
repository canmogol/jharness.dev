const TELL_MS = 4000;
/** Spec 103, AC-09: waits until `ok` holds, looking every 10 ms, instead of sleeping a guessed time; fails naming `what`, as it is then. */
export async function until(what: string | (() => string), ok: () => boolean, limitMs = 20_000): Promise<void> {
  // A test ends after 5 seconds, before this limit, and would then say nothing of what it waited for.
  const named = (): string => typeof what === "string" ? what : what();
  let tell = performance.now() + TELL_MS;
  for (const end = performance.now() + limitMs; !ok();) {
    if (performance.now() > tell) { console.error(`still waiting after ${TELL_MS} ms for ${named()}`); tell = Infinity; }
    if (performance.now() > end) throw new Error(`timed out after ${limitMs} ms waiting for ${named()}`);
    await Bun.sleep(10);
  }
}
