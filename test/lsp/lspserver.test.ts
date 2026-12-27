// Who holds a file open in a language server, and the order its texts go out in, when several agents and renames use one server at once.
// Against the fake server (python3), with a reader the test can hold up.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus } from "../../src/events/bus.ts";
import { uri } from "../../src/lsp/documents.ts";
import { LspServer } from "../../src/lsp/lspserver.ts";
import { parseExact, plain, type Fields } from "../../src/events/json.ts";
import { resolve } from "../../src/process/executables.ts";
import { cleanUp } from "../support/help.ts";
import { processesWith } from "../support/sandbox.ts";
import { until } from "../support/until.ts";
import { Kit, received, settings } from "./help.ts";

/** Rounds of each race: a few in every build, more on request. */
const ROUNDS = Number(process.env["JHARNESS_LSP_RACES"] ?? 300);
const text = async (f: string): Promise<string | null> => existsSync(f) ? readFileSync(f, "utf8") : null;
let k: Kit, log: string, server: LspServer, reader: (f: string) => Promise<string | null>, a: string;
beforeEach(async () => {
  k = await Kit.start();
  log = k.write("received.log", "");
  a = join(k.ws, "a.fake");
  reader = text;
  server = new LspServer(settings({ fake: { command: "python3", files: ["*.fake"] } }).get("fake")!, k.ws, f => reader(f), { ready() {}, ended() {} });
  await server.attach(await k.runner(new EventBus("test")).start(resolve("python3", null)!, ["-I", k.script, "--silent", "--log", log], k.ws,
    { env: { PATH: "/usr/bin:/bin" } }));
  expect(await server.awaitReady(performance.now() + 20_000)).toBe("ready");
});
afterEach(async () => {
  await server.stop();
  expect(await processesWith(k.script)).toEqual([]);
  cleanUp();
});
/** The last text the server got of a file. */
const last = (f: string): string | undefined => received(log).findLast(([u]) => u === uri(f))?.[1];

describe("LspServerTest", () => {
  // A text read before another agent's change never goes out after it: the server's last text is the one on disk. For each way a file's text
  // goes out: after a step, before a request about it, for a rename.
  const uses = [["a step", (f: string) => server.sync([f])], ["a request", (f: string) => server.ensureSynced(f)],
    ["a rename", (f: string) => server.borrow(f, new Set())]] as const;
  test.each(uses)(
    "anOlderTextNeverGoesOutLast", async (_, use) => {
      writeFileSync(a, "old\n");
      const read = Promise.withResolvers<void>(), changed = Promise.withResolvers<void>();
      let first = true;
      reader = async f => {
        const was = await text(f);
        if (first) {
          first = false;
          read.resolve();
          // Goes on when the other text is out, or when that one waits for this.
          await Promise.race([changed.promise, Bun.sleep(200)]);
        }
        return was;
      };
      const slow = use(a);
      await read.promise;
      writeFileSync(a, "new\n");
      await server.sync([a]);
      changed.resolve();
      await slow;
      expect(server.sent(a)!.text).toBe("new\n");
      await until("the server to have it", () => last(a) === "new\n");
    });

  // A rename holds a file until it gives it back, whatever happens to the file meanwhile: deleted, made again and opened for another
  // rename, it stays open until both are done.
  test("aFileStaysOpenUntilEveryRenameThatBorrowedItIsDone", async () => {
    writeFileSync(a, "one\n");
    for (const firstEndsFirst of [true, false]) {
      const one = new Set<string>(), two = new Set<string>();
      expect(await server.borrow(a, one)).toBeTrue();
      rmSync(a);
      await server.sync([a]);
      expect(server.sent(a), "deleted, so closed").toBeNull();
      writeFileSync(a, "two\n");
      expect(await server.borrow(a, two)).toBeTrue();
      await server.giveBack(firstEndsFirst ? one : two);
      expect(server.sent(a), "the other rename still needs it").not.toBeNull();
      await server.giveBack(firstEndsFirst ? two : one);
      expect(server.sent(a), "nobody needs it").toBeNull();
    }
    // Given back twice counts once.
    const one = new Set<string>(), two = new Set<string>();
    for (const s of [one, one, two]) await server.borrow(a, s);
    await server.giveBack(one);
    await server.giveBack(one);
    expect(server.sent(a)).not.toBeNull();
    await server.giveBack(two);
    expect(server.sent(a)).toBeNull();
  });

  // A rename that gives a file back as an agent asks about it never closes it under that agent.
  test("givingBackNeverClosesAFileAnAgentStartsToUse", async () => {
    writeFileSync(a, "text\n");
    for (let i = 0; i < ROUNDS; i++) {
      reader = text;
      const borrowed = new Set<string>();
      await server.borrow(a, borrowed);
      const both = [() => server.giveBack(borrowed), async () => expect((await server.ensureSynced(a))!.text).toBe("text\n")];
      if (i % 2) both.reverse();
      await Promise.all(both.map(f => f()));
      expect(server.sent(a), `round ${i}`).not.toBeNull();
      reader = async () => null; // closes it for the next round
      await server.sync([a]);
    }
  }, 60_000);

  // Two agents change a file and renames borrow it, all at once: the server ends with the text on disk.
  test("theServerEndsWithTheTextOnDisk", async () => {
    writeFileSync(a, "start\n");
    reader = async f => { const t = await text(f); await Bun.sleep(Math.random() * 2); return t; };
    for (let i = 0; i < ROUNDS / 3; i++) {
      const agent = async (who: string): Promise<void> => {
        await Bun.sleep(Math.random() * 3);
        writeFileSync(join(k.ws, who), `round ${i}${who}\n`);
        renameSync(join(k.ws, who), a);
        await server.sync([a]);
      };
      const rename = async (): Promise<void> => { const b = new Set<string>(); await server.borrow(a, b); await server.giveBack(b); };
      await Promise.all([agent("x"), agent("y"), rename(), server.ensureSynced(a)]);
      expect(server.sent(a)!.text, `round ${i}`).toBe(readFileSync(a, "utf8"));
    }
    await until("the server to have it", () => last(a) === readFileSync(a, "utf8"));
  }, 60_000);

  test("a command's edits are answered, and an unknown one fails", async () => {
    writeFileSync(a, "ERROR\n");
    await server.ensureSynced(a);
    const command = parseExact(`{"command":"fake.fix","arguments":["${uri(a)}",0]}`), asked: Fields[] = [];
    const r = await server.runCommand(command, 10_000, async p => { asked.push(plain(p!) as Fields); return { applied: true }; });
    expect([r.applyEdits, plain(r.result!), asked.length]).toEqual([1, { answers: [{ applied: true }] }, 1]);
    await expect(server.runCommand(parseExact('{"command":"fake.unlisted"}'), 5000,
      async () => null)).rejects.toThrow("the server answered -32601: no command fake.unlisted");
  });
});
