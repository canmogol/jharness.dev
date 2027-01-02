import { accessSync, constants, statSync } from "node:fs";
import { tmpdir } from "node:os";

/** A folder on another file system than the tests' temp folders, or null: memory on Linux, or what JHARNESS_TEST_OTHER_DISK names. */
export const OTHER_DISK: string | null = ((): string | null => {
  const at = process.env["JHARNESS_TEST_OTHER_DISK"] ?? "/dev/shm";
  try { accessSync(at, constants.W_OK); return statSync(at).dev === statSync(tmpdir()).dev ? null : at; }
  catch { return null; }
})();
