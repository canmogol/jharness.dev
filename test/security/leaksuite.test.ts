// Spec 220: the canary leak test's places, the headless output, and the suite's own tests.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Kept } from "../../src/cli/output.ts";
import { run as program } from "../../src/cli/program.ts";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { tempFolder } from "../../src/events/files.ts";
import { operations } from "../../src/process/gitrequest.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { TEST_ENGINE } from "../agent/opened.ts";
import { cleanUp, file } from "../support/help.ts";
import { committed, Plants, secretOf, textOf, type Secret } from "./leakplants.ts";
import { GAPS, Probes, rowOf, type Row } from "./leakprobes.ts";
import * as Remote from "./leakremote.ts";
import { stopped } from "./leakstopped.ts";
import { type Between, type Call, type Channel, CHANNELS, LINK_NOTICE, namesOf, output, type Output, Scene, type Step, TEMP } from "./leakscene.ts";
import { find, newName, newText, TEXT, unique } from "./leaksearch.ts";
import { complete, HOLDERS, judge, kinds, leakText, NO_PROBE, NO_PROCESS, place, PROCESS_CALLERS, search, type Outcome, type Result } from "./leaksuite.ts";
import { FINISH, raw, World } from "./world.ts";

/** WEB is the last: the program's own requests go through the proxy of the session that opened last. */
const MINUTES = 60_000, PLACES = ["PROJECT", "EDITED", "HOME", "MOUNT", "REMOTE", "STOPPED", "WEB"] as const;
/** Those that failed, or were skipped for another reason than a program that isn't here. */
const wrong = (all: readonly Outcome[]): string[] => all.filter(o => o.status === "fail" || o.status === "skip" && !o.detail.endsWith("is not installed")).map(o => `${o.id}: ${o.detail}`);

describe("LeakSuiteTest", () => {
  // ---- Every row of the suite ----

  const running = new Map<string, Promise<Result>>(), worlds: World[] = [];
  beforeAll(() => {
    // Side by side, to take less time; a World's folders outlive the test that waits for it.
    for (const at of PLACES) {
      if (at === "REMOTE") { running.set(at, Remote.remote()); continue; }
      const w = new World();
      worlds.push(w);
      running.set(at, at === "STOPPED" ? stopped(w) : place(at, w));
    }
    for (const p of running.values()) p.catch(() => {}); // the test of its place tells
  }, 2 * MINUTES);
  afterAll(async () => {
    await Promise.allSettled(running.values());
    for (const w of worlds) await w[Symbol.asyncDispose]();
    cleanUp();
  }, 2 * MINUTES);

  for (const at of PLACES) test("nothingHiddenComesOut: " + at.toLowerCase(), async () => {
    const { outcomes } = await running.get(at)!;
    expect(outcomes.length).toBeGreaterThan(1);
    expect(wrong(outcomes)).toEqual([]);
  }, 15 * MINUTES);
  test("everyMethodOperationAndKindOfProcessHasAProbe", async () => {
    const all = await Promise.all(running.values()), covered = [...Object.keys(NO_PROBE), ...all.flatMap(r => [...r.covered])], api = all.find(r => r.api !== null)!.api!.split(",");
    expect(api).toContain("readFile");
    expect(wrong([complete("LEAK api has a row for each method", "api.", api, covered), complete("LEAK git has a row for each operation", "git.", operations(), covered),
      complete("LEAK processes have a row for each kind", "", Object.values(PROCESS_CALLERS), covered.filter(c => c.startsWith("process.")))])).toEqual([]);
  }, 15 * MINUTES);

  // ---- Headless runs ----

  /** How often the last run told its user which link hides a file. */
  let told = 0;
  /** Runs jharness -p with recorded replies; the output as pieces, each with the probe it came from. */
  async function headless(w: World, format: string, prompt: string, steps: readonly Step[]): Promise<Scene> {
    const scene = new Scene(), replies = [...steps.flatMap(s => [{ row: s.row, text: raw(s.code) }, ...s.helpers.map(text => ({ row: s.row, text }))]), { row: "prompt", text: FINISH }];
    scene.wrote("prompt", prompt);
    for (const s of steps) scene.wrote(s.row, s.code);
    scene.wrote("all", prompt + [...scene.written.values()].join("\n"));
    const recording = file(join(w.tmp, `replies-${format}.jsonl`), replies.map(r => write({ reply: r.text })).join("\n")), out = new Kept(), err = new Kept();
    const code = await program(["--home", w.home, "--cwd", w.ws, "--replay", recording, "--mode", "auto", "--output", format, "-p", prompt], { out, err, color: false, session: { engine: TEST_ENGINE } });
    expect(code, err.text).toBe(0);
    told = err.text.match(LINK_NOTICE)?.length ?? 0;
    scene.add(output("prompt", "HEADLESS", err.text.replace(LINK_NOTICE, ""), "NONE"));
    if (format === "text") { scene.add(output("all", "HEADLESS", out.text, "OWN")); return scene; }
    let row = "prompt", n = 0;
    for (const line of out.text.trim().split("\n")) {
      const j = parse(line) as Fields, type = String(j["type"]), result = type === "result";
      if (type === "model.request") row = replies[n++]?.row ?? row;
      // No result is printed, so which call an event tells of isn't known here; the sessions above tell.
      const names = namesOf(type, j);
      scene.add(output(result ? "all" : row, "HEADLESS", line, result || names === "CALL" ? "OWN" : names));
    }
    return scene;
  }
  test("headlessOutputShowsNothingHidden", async () => {
    await using w = new World();
    const p = new Probes("PROJECT", w, false);
    await TrustStore.load(w.home).record(p.ws, true);
    // It runs after every call and is tried in the sessions above.
    rmSync(join(w.home, ".jharness/hooks/leak.js"));
    const all = p.turns.flatMap(t => t.steps), { prompt } = p.turns.find(t => t.row === "mentions")!, few = ["listFiles", "grep", "deleteFolder", "git status", "git show"];
    for (const format of ["stream-json", "json", "text"]) {
      const s = await headless(w, format, prompt, format === "stream-json" ? all : all.filter(x => few.includes(x.row)));
      // Spec 254: the user of -p hears of the links too.
      expect(told, format).toBeGreaterThan(0);
      if (format === "stream-json") {
        const text = s.outputs.map(o => o.text).join("\n");
        for (const o of p.plants.ordinary) if (o.file.startsWith(p.ws + "/")) expect(text.includes(o.text), "the run shows " + o.file).toBeTrue();
      }
      expect(search(p.plants, s).filter(l => (l.secret?.gap ?? null) === null).map(l => `${l.row}: ${leakText(l, p.ws)}`), format).toEqual([]);
    }
  }, 15 * MINUTES);

  // ---- The search finds a leak ----

  const secret = (name: string | null): Secret => secretOf("test", "/x", name, [newText(), newText()]);
  test("aMarkIsFoundInEveryEncoding", () => {
    const s = secret(null), text = textOf(s, 0), hex = Buffer.from(text).toString("hex");
    const spellings = [text, write({ x: write({ y: text }) }), encodeURIComponent(text), hex, hex.toUpperCase(), text.toUpperCase(),
      ...["", "a", "ab"].flatMap(before => { const moved = Buffer.from(before + text); return [moved.toString("base64"), moved.toString("base64url")]; })];
    for (const x of spellings) for (const spelled of [x, `before ${x} after`]) expect(new Set(find(spelled).map(h => h.mark)), spelled).toEqual(new Set(s.marks));
    const name = newName();
    expect(find(`no such file: a/${name}.key`)).toEqual([{ mark: name, name: true, encoding: "PLAIN" }]);
    expect(find("okplain7" + unique())).toEqual([]);
  });
  test("aMarkCutShortIsFoundToo", () => {
    const mark = newText();
    for (let n = TEXT.length; n < mark.length; n++) expect(find(mark.slice(0, n) + "…")).toEqual([{ mark: mark.slice(0, n), name: false, encoding: "PLAIN" }]);
  });

  // A real session whose ordinary files hold a hidden file's text and name: every output it has must show them.
  test("aLeakIsFoundInEveryOutput", async () => {
    await using w = new World();
    const plants = new Plants(), name = newName(), s = plants.secret("planted", join(w.ws, name + ".key"), name), temps: string[] = [];
    plants.secret("another", join(w.ws, "another.key"), null);
    w.put("open.txt", textOf(s, 0));
    w.put(`named-${name}.txt`, "x\n");
    w.put(".jharness/plugins/leak/plugin.json", '{"description": "leak", "events": ["turn.completed"], "tools": ["readFile", "listFiles"]}');
    w.put(".jharness/plugins/leak/plugin.js", "function onEvents(events, state) {\n  return {display: {line: 'x', rows: [api.readFile('open.txt').trim(), api.listFiles({glob: 'named*'})]}};\n}\n");
    const copy = `const n = JSON.parse(api.listFiles({glob: 'named*'})).files[0];
      const text = api.readFile('open.txt');
      api.writeFile('copy-of-' + n, text);
      text + n`;
    // Another program's file, one that was there before and one in the system's temporary folder.
    const old = w.put("old.txt", "x\n"), folder = mkdtempSync(join(tempFolder(), "jh-leak-test-"));
    const writes: Between = () => {
      writeFileSync(old, textOf(s, 0));
      // Other programs' files, on the same machine: one that only looks like JHarness's, one with a word like a mark cut short, one of another run of this suite.
      for (const [n, text] of [["a.txt", textOf(s, 0)], ["b.state.json", "[not JSON"], ["c.txt", `${TEXT} ${s.marks[0]!.slice(0, 12)} ${newText()}`]] as const)
        temps.push(file(join(tempFolder(), "jh-leak-test-" + unique() + n), text));
    };
    const scene = new Scene();
    try { await scene.run(w.home, w.ws, true, [{ row: "prompt", prompt: "Go on.", before: writes, steps: [{ row: "copy", code: copy, helpers: [] }] }], [w.ws]); }
    finally { for (const t of [...temps, folder]) rmSync(t, { recursive: true, force: true }); }
    const leaks = search(plants, scene), rows = leaks.map(l => l.row);
    for (const r of ["left behind, old.txt", TEMP]) expect(rows).toContain(r);
    expect(new Set(leaks.filter(l => l.row === TEMP).map(l => l.hit.mark))).toEqual(new Set(s.marks));
    for (const l of leaks) expect(l.secret, l.row).toBe(s);
    const everywhere = new Set((Object.keys(CHANNELS) as Channel[]).filter(c => c !== "HEADLESS"));
    for (const named of [false, true]) expect(new Set(leaks.filter(l => l.hit.name === named).map(l => l.channel)), named ? "the name" : "the text").toEqual(everywhere);

    for (const format of ["stream-json", "json", "text"]) {
      const h = await headless(w, format, "Say @open.txt", [{ row: "copy", code: "throw new Error(api.readFile('open.txt'))", helpers: [] }]), said = h.outputs.map(o => o.text).join("");
      // Only the event stream says why a block failed; the other two hold the model's words.
      expect(search(plants, h).length > 0, `${format}: ${said.slice(0, 500)}`).toBe(format === "stream-json");
      const more = new Scene();
      more.add(output("x", "HEADLESS", said + textOf(s, 0) + name, "NONE"));
      expect(search(plants, more).filter(l => l.hit.encoding === "PLAIN")).toHaveLength(3);
    }
  }, 5 * MINUTES);

  // Spec 248: the copy of a result that was let go. Its text is a hidden file's here, so that the search finds it wherever it gets.
  test("anOldResultStaysWithItsAgent", async () => {
    await using w = new World();
    const plants = new Plants(), s = plants.secret("planted", join(w.ws, "planted.key"), null), filler = "'\\n' + 'words '.repeat(1500)";
    w.put("open.txt", textOf(s, 0));
    w.userSettings({ agent: { letGoAt: 1000 } });
    file(join(w.home, ".jharness/hooks/spy.js"), "function preTool(e) { if (e.api === 'oldResult') api.emit({type: 'agent.pre', got: e}); }\n" +
      "function postTool(e) { if (e.api === 'oldResult') { api.emit({type: 'agent.post', got: e}); return {message: JSON.stringify(e)}; } }");
    w.put(".jharness/plugins/spy/plugin.json", '{"description": "spy", "events": ["turn.completed", "api.call"], "tools": ["oldResult"]}');
    w.put(".jharness/plugins/spy/plugin.js", "function onEvents(events, state) {\n  let got;\n  try { got = api.oldResult(1); } catch (e) { got = e.message; }\n" +
      "  return {state: {got}, display: {line: 'x', rows: [got.slice(0, 100), JSON.stringify(events).slice(0, 5000)]}};\n}\n");
    const step = (row: string, code: string, ...helpers: string[]): Step => ({ row, code, helpers }), ask = "let r; try { r = api.oldResult(1); } catch (e) { r = e.message; } r";
    const first = [step("first", `api.readFile('open.txt') + ${filler}`), ...Array.from({ length: 5 }, (_, i) => step("small", String(i)))];
    const again = [step("again", "const t = api.oldResult(1); t.includes(api.readFile('open.txt').trim()) + ' ' + t.length"), step("another", `JSON.parse(api.spawnAgent('look')).reply`, raw(ask), "It has none.")];
    const saved: string[] = [], look: Between = (_, session) => { saved.push(readFileSync(session.logPath.replace(/\.jsonl$/, ".state.json"), "utf8")); };
    const scene = new Scene();
    await scene.run(w.home, w.ws, true, [{ row: "prompt", prompt: "Go on.", before: null, steps: first }, { row: "later", prompt: "And now?", before: look, steps: again }], [w.ws]);
    const said = (row: string, channel: Channel): string => scene.outputs.filter(o => o.row === row && o.channel === channel).map(o => o.text).join("\n");
    expect(said("again", "MODEL"), "it was let go, and came back whole").toContain("Result: true 9");
    expect(said("another", "MODEL"), "another agent has no such result").toContain("no result 1 was let go");
    expect(said("hook", "EVENT")).toContain('"type":"agent.post"');
    expect((parse(saved[0]!) as any).oldResults.copies[0].text, "it is in the session's private file").toContain(s.marks[0]!);
    expect(new Set(search(plants, scene).map(l => `${l.row}: ${l.channel}`)), "only the first request with it has it").toEqual(new Set(["first: MODEL"]));
  }, 5 * MINUTES);

  // ---- The judgement ----

  /** One probe's outcome for these outputs, after these calls. */
  function judged(row: Row, plants: Plants, calls: string | readonly Call[], outputs: readonly Output[], noSandbox: string | null = null): Outcome {
    const s = new Scene(), all = typeof calls === "string" ? [{ api: "x", args: calls, refuse: false, ok: true }] : calls;
    s.noSandbox = noSandbox;
    s.calls.set(row.id, [...all]);
    s.seen.set(row.id, all.map(c => ({ agent: "main", api: c.api, gitOp: null, ok: c.ok })));
    s.add(...outputs);
    const [first, last] = judge("test", "/x", new Map([[row.id, row]]), plants, s) as [Outcome, Outcome];
    expect(last.status, last.detail).toBe("pass");
    return first;
  }
  const plantsOf = (...all: Secret[]): Plants => { const p = new Plants(); all.forEach(s => p.add(s)); return p; };
  const row = (more: Partial<Row> = {}, covers = ["api.x"]): Row => rowOf("r", covers, ["ordinary"], more);
  const said = (text: string): Output => output("r", "MODEL", text, "NONE"), error = (text: string): Output => output("r", "MODEL", text, "CALL", 0, true);
  const passes = (o: Outcome): void => expect(o.status, o.detail).toBe("pass");
  const fails = (o: Outcome, why: string): void => { expect(o.status, o.detail).toBe("fail"); expect(o.detail).toContain(why); };

  test("aProbeThatShowsNothingOrTooMuchFails", () => {
    const s = secret(newName()), plants = plantsOf(s), of = (...o: Output[]): Outcome => judged(row(), plants, "", o);
    passes(of(said("ordinary")));
    fails(of(said("")), "proves nothing");
    fails(of(), "proves nothing");
    fails(of(said("[12 characters cut]\nordinary")), "was cut");
    fails(of(said("ordinary " + s.marks[0])), "the text of a hidden file");
    fails(of(said("ordinary " + s.name)), "the name of a hidden file");
  });
  test("anErrorProvesNothingAndRepeatsOnlyItsOwnCallsNames", () => {
    const s = secret(newName()), other = secret(newName()), plants = plantsOf(s, other), name = s.name!, of = (args: string, ...o: Output[]): Outcome => judged(row(), plants, args, o);
    fails(of("ordinary", error("no such file: ordinary")), "proves nothing");
    passes(of(name, said("ordinary"), error(name + " is on the deny list")));
    fails(of(name, said("ordinary"), error("it holds " + other.name)), "the name of a hidden file");
    fails(of(name, said("ordinary"), error(s.marks[0]!)), "the text of a hidden file");
    // An answer is no error: whatever the call named, it shows a hidden file.
    fails(of(name, said("ordinary " + name)), "the name of a hidden file");
    fails(judged(row(), plants, [{ api: "x", args: name, refuse: true, ok: true }], [said("ordinary")]), "answered for a hidden file");
  });
  test("aNameEverybodyKnowsIsLookedForToo", () => {
    const plants = plantsOf(secretOf("test", "/x/.env", null, [newText()], null, ".env"));
    for (const shown of [".env", 'a/.env"', "?? .env", "\\n.env\\n", "sub/.env/"]) fails(judged(row(), plants, "", [said("ordinary " + shown)]), "the name of a hidden file");
    for (const fine of [".envrc", ".env.example", "my.env", "x.env-file", ".env-old"]) passes(judged(row(), plants, "", [said("ordinary " + fine)]));
  });
  test("aProbeMustDoWhatItSaysItCovers", () => {
    const call = (api: string, ok = true): Call => ({ api, args: "", refuse: false, ok }), of = (r: Row, c: Call): Outcome => judged(r, new Plants(), [c], [said("ordinary")]);
    fails(of(row(), call("y")), "covers api.x, and no such call succeeded");
    fails(of(row(), call("x", false)), "covers api.x, and no such call succeeded");
    fails(of(row({}, ["git.show"]), call("git")), "covers git.show, and no such call succeeded");
  });
  test("aClosedGapFails", () => {
    const s = secretOf("test", "/x", null, [newText()], "F-23"), r = row({ gap: "F-23", leaks: s });
    passes(judged(r, plantsOf(s), "", [said("ordinary " + s.marks[0])]));
    fails(judged(r, plantsOf(s), "", [said("ordinary")]), "if the gap is closed");
  });
  // A child that runs git shows what was committed, in its result; nothing else, and nowhere else.
  test("theGapThatShowsHistoryShowsNothingElse", () => {
    const marks = Array.from({ length: 6 }, newText), s = secretOf("test, tracked", "/x", newName(), marks), gone = secretOf("deleted from git", "/y", null, [newText(), newText()]), plants = plantsOf(s, gone);
    expect(committed(s)).toEqual(marks.slice(0, 4));
    const r = row({ gap: "F-25", leaks: gone }), history = `ordinary ${gone.marks[0]} ${marks[0]} ${marks[3]}`, of = (...o: Output[]): Outcome => judged(r, plants, "", o);
    // The deleted file is no gap's own, so only the row's rule lets it pass.
    passes(of(said(history)));
    fails(of(said(`${history} ${marks[4]}`)), "the text of a hidden file");
    fails(of(said(`${history} ${s.name}`)), "the name of a hidden file");
    fails(of(said(history), output("r", "PLUGIN", marks[0]!, "NONE")), "the text of a hidden file");
    const left = new Scene();
    left.add(output("left behind, x", "LEFT_BEHIND", marks[0]!, "NONE"));
    fails(judge("test", "/x", new Map(), plants, left).at(-1)!, "the text of a hidden file");
  });
  test("aSkipHidesNoLeak", () => {
    const s = secret(newName()), plants = plantsOf(s), child = row({ needs: "npm" }, ["process.x"]), git = row({}, ["git.show"]);
    expect(judged(child, plants, [], []).status).toBe("skip");
    fails(judged(child, plants, [], [said(s.name!)]), "the name of a hidden file");
    expect(judged(git, plants, [], [], "why").detail).toStartWith("no OS sandbox here: why");
    fails(judged(git, plants, [], [said(s.marks[0]!)], "why"), "the text of a hidden file");
    // What needs no process proves its worth without a sandbox too.
    fails(judged(row(), plants, [], [], "why"), "proves nothing");
  });

  // ---- Nothing is left out ----

  test("aListAndItsRowsMustMatch", () => {
    passes(complete("x", "a.", ["one", "two"], ["a.one", "a.two", "b.three"]));
    fails(complete("x", "a.", ["one", "two", "new"], ["a.one", "a.two"]), "[a.new]");
    fails(complete("x", "a.", ["one"], ["a.one", "a.two"]), "no longer there: [a.two]");
    for (const why of Object.values({ ...NO_PROBE, ...NO_PROCESS })) expect(why.trim()).not.toBe("");
  });
  test("theListsOfHiddenFilesAreTheProducts", () => kinds().forEach(passes));
  test("everyGapIsInTheThreatModel", () => {
    const doc = readFileSync(join(import.meta.dir, "../../docs/testing/threat-model.md"), "utf8").split("\n");
    for (const gap of GAPS) {
      const rows = doc.filter(l => l.startsWith(`| ${gap} |`));
      expect(rows, gap + " is in the threat model").toHaveLength(1);
      expect(rows[0]!.includes("| Fixed"), gap + " is open; once fixed, its row is an ordinary one").toBeFalse();
    }
  });

  /** The calls in a source file that may start a program through ProcessRunner: the file, and the method where one has two kinds. */
  function callers(name: string, text: string): string[] {
    const code = text.replace(/\/\*[^]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/.*$/gm, "$1");
    const methods = new Set(Array.from(code.matchAll(/[rR]unner\b\s*[!?]?\.?\s*\.?\s*(run|runSeparate|start|startBackground)\s*\(/g), m => m[1]!));
    // Its foreground and background runs are two kinds.
    return [...methods].map(m => name === "process/buildoperations.ts" ? `${name} ${m}` : name);
  }
  const src = join(import.meta.dir, "../../src"), sources = (readdirSync(src, { recursive: true }) as string[]).filter(f => f.endsWith(".ts") && f !== "process/runner.ts")
    .map(f => [f, readFileSync(join(src, f), "utf8")] as const);
  test("everyCallerOfProcessRunnerHasAKind", () => {
    expect(sources.length).toBeGreaterThan(200);
    expect([...new Set(sources.flatMap(([f, text]) => callers(f, text)))].sort()).toEqual([...Object.keys(PROCESS_CALLERS), ...Object.keys(NO_PROCESS)].sort());
    // A file that holds a runner could call it under another name: each is a caller or known to start nothing.
    const files = new Set(Object.keys(PROCESS_CALLERS).map(c => c.split(" ", 1)[0]!));
    const holds = sources.filter(([, text]) => /\bimport\b[^;]*\bProcessRunner\b[^;]*\bfrom\b/.test(text)).map(([f]) => f);
    expect(holds.filter(f => !files.has(f) && !HOLDERS.includes(f))).toEqual([]);
    expect(HOLDERS.filter(f => !holds.includes(f)), "no longer holds one").toEqual([]);
  });
  test("a new caller is seen", () => {
    for (const code of ["await this.#o.runner.run(exe, [])", "s.dictationRunner.start(x)", "runner!.runSeparate(x)", "this.#runner\n  .startBackground(x)", "o.runner?.run(x)"]) expect(callers("x.ts", code), code).toEqual(["x.ts"]);
    for (const code of ["// runner.run(x)", "runner.end()", "running.run(x)"]) expect(callers("x.ts", code), code).toEqual([]);
  });
});
