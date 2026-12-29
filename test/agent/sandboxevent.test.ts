// Spec 247: what the session says of the OS sandbox, for a container and for a computer.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { newProcForTests } from "../../src/process/childsandbox.ts";
import { confinedForTests } from "../../src/process/confined.ts";
import { cleanUp, file } from "../support/help.ts";
import { LINUX } from "../support/sandbox.ts";
import { Asking, js, open, TEST_ENGINE } from "./opened.ts";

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

// Where only a program's sandbox is missing, as in a service that covers parts of /proc.
test.if(LINUX)("where agent code runs and programs can't, the start says so once, and each call says why", async () => {
  newProcForTests(false, false);
  const t = (what: string, call: string): string => `try { ${call}; out.push("${what} RAN"); } catch (e) { out.push("${what}: " + e.message); }`;
  await using s = await open({ trusted: true, prompter: new Asking().prompter, replies: [js(`const out = []; ${t("tool", "api.tool('nap', {op: 'run'})")} ${t("status", "api.git({op: 'status'})")}
    ${t("clone", "api.git({op: 'clone', url: 'https://example.com/a/b.git'})")} out.push(String(6 * 7)); out.join("\\n")`), "Ended."],
    before: ({ home }) => file(join(home, ".jharness/tools/nap.json"), JSON.stringify({ description: "d", executable: "sleep", proxy: "none", operations: { run: { args: ["1"] } } })) });
  await s.turn("go");
  const { reason } = s.of("sandbox.os")[0] as { reason: string }, said = s.asked(1);
  expect(reason).toStartWith("bubblewrap can't mount a /proc of its own");
  for (const [what, name] of [["tool", "nap"], ["status", "git"], ["clone", "git"]]) expect(said).toContain(`${what}: cannot run ${name}: no OS sandbox (${reason})`);
  expect(said).toContain("42");
  expect(said).not.toContain("egress proxy");
  const about = s.session.takeStartNotices().filter(n => n.includes(reason));
  expect(about).toEqual(["Git, builds and other programs can't run here, though the agent's code can: " + reason]);
});
test.if(LINUX)("with another process namespace's /proc nothing can run, and that is the reason", async () => {
  newProcForTests(false, true, false);
  await using s = await open({ replies: ["Ended."], engine: { ...TEST_ENGINE } });
  expect(s.session.cantWork).toContain("the /proc here is another process namespace's");
  expect(s.session.takeStartNotices().filter(n => /can't run/.test(n))).toEqual([s.session.cantWork!]);
});
test("where nothing can run, only that is said", async () => {
  if (LINUX) newProcForTests(false, false);
  await using s = await open({ replies: ["Ended."], engine: { ...TEST_ENGINE, without: "a reason" } });
  expect(s.session.takeStartNotices().filter(n => /can't run/.test(n))).toEqual(["The agent can't run any code here, so it can't do its work: a reason"]);
});
