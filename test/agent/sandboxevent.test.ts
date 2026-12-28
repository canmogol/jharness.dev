// Spec 247: what the session says of the OS sandbox, for a container and for a computer.
import { afterEach, expect, test } from "bun:test";
import { newProcForTests } from "../../src/process/childsandbox.ts";
import { confinedForTests } from "../../src/process/confined.ts";
import { cleanUp } from "../support/help.ts";
import { LINUX } from "../support/sandbox.ts";
import { js, open } from "./opened.ts";

afterEach(() => { cleanUp(); newProcForTests(null); confinedForTests(undefined); });

test.if(LINUX)("sandbox.os says that children share the container's /proc, and what holds JHarness", async () => {
  newProcForTests(false);
  confinedForTests({ seccomp: true, apparmor: "jharness", container: true });
  await using s = await open({ replies: [js("api.gitStatus().branch ?? 'none'"), "Ended."] });
  expect(s.of("sandbox.os")).toMatchObject([{ mechanism: "bubblewrap", available: true, proc: "shared", confined: { seccomp: true, apparmor: "jharness", container: true } }]);
});
test("on a computer the event is what it was", async () => {
  confinedForTests(null);
  await using s = await open({ replies: ["Ended."] });
  const [e] = s.of("sandbox.os");
  // In a container its /proc is shared all the same.
  if (e!["proc"] !== undefined) expect(e!["proc"]).toBe("shared");
  expect(Object.keys(e!).filter(k => k !== "proc").sort()).toEqual(["available", "mechanism", "tmp"]);
});
