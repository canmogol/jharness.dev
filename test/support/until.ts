/** Spec 103, AC-09: waits until `ok` holds, looking every 10 ms, instead of sleeping a guessed time; fails naming `what`. */
export async function until(what: string, ok: () => boolean, limitMs = 20_000): Promise<void> {
  for (const end = performance.now() + limitMs; !ok();) {
    if (performance.now() > end) throw new Error(`timed out after ${limitMs} ms waiting for ${what}`);
    await Bun.sleep(10);
  }
}
