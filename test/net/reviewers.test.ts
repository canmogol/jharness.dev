import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULTS, type ReviewerSettings } from "../../src/config/reviewersettings.ts";
import { BodyLog } from "../../src/events/bodylog.ts";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { ConnError } from "../../src/net/conn.ts";
import type { DecisionReviewer } from "../../src/net/decisionreviewer.ts";
import { CONNECT_TIMED_OUT, TimedOut } from "../../src/net/httpclient.ts";
import * as L from "../../src/net/localreviewer.ts";
import { MAX_CHARS, redact, summaryFor } from "../../src/net/reviewsummary.ts";
import * as R from "../../src/net/rulechecks.ts";
import { failure, systemOneReviewer } from "../../src/net/systemonereviewer.ts";
import type { Kind, Operation } from "../../src/security/operation.ts";
import { noPrompter, PermissionEngine } from "../../src/security/permissions.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { parse } from "../config/help.ts";
import { temp } from "../support/help.ts";
import { proxied } from "../support/proxied.ts";
import { pick } from "./forgehelp.ts";
import { closeAll, closedPort } from "./help.ts";

afterEach(closeAll);

const op = (api: string, kind: Kind, summary: string, detail: Fields | null): Operation => ({ api, kind, summary, detail });
const writes = (path: string): Operation => op("writeFile", "write", `write ${path} (10 bytes)`, { path, bytes: 10 }), edits = (path: string): Operation => op("editFile", "write", "edit " + path, { path, diff: "@@" });
const deletes = (path: string): Operation => op("deleteFile", "write", `delete ${path} (10 bytes)`, { path, bytes: 10, deleted: true });
const deletesFolder = (path: string): Operation => op("deleteFolder", "delete", `delete folder ${path}/ and its 2 files (20 bytes): a`, { path, files: 2, bytes: 20 });
const pushes = (remote: string | null): Operation => op("git", "git-write", `git push ${remote ?? "origin"} main → https://x/y.git`, { op: "push", ref: "main", ...remote !== null && { remote } });
const calls = (tool: string): Operation => op("mcp", "mcp", "mcp github/" + tool, { server: "github", tool, op: "github/" + tool, input: {} });

let bus: EventBus, events: Event[];
const starts = (agent: string, turn: number, prompt: string, more: Fields = {}): void => { bus.publish({ agent, turn }, "turn.started", { prompt, ...more }); };
const of = (type: string): Fields[] => events.filter(e => e.type === type).map(e => e.body);
beforeEach(() => { bus = new EventBus("s-review"); events = []; bus.subscribe(e => events.push(e)); });
const PUSH = op("git", "git-write", "git push origin main → https://github.com/acme/shop.git", { op: "push" }), EDIT = op("editFile", "write", "edit src/Login.java", { path: "src/Login.java", diff: "@@ -1 +1 @@" });

describe("SystemOneReviewerTest", () => {
  const LONG = op("git", "git-write", "git push origin main", { op: "push", diff: "x".repeat(10_000) });
  interface Reply { status: number; body: string; delay?: number }
  const noul = (v: number, delay = 0): Reply => ({ status: 200, body: `{"model": "jev-latest", "answers": {"fits": {"type": "noul", "noul": ${v}}}, "usage": {"input_tokens": 300, "output_tokens": 5}}`, delay });
  let server: ReturnType<typeof Bun.serve>, next: Reply, stop: () => Promise<void>;
  const bodies: string[] = [], auth: (string | null)[] = [];
  beforeEach(async () => {
    bodies.length = auth.length = 0;
    stop = await proxied();
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) {
      const reply = next;
      bodies.push(await r.text());
      auth.push(r.headers.get("Authorization"));
      await Bun.sleep(reply.delay ?? 0);
      return new Response(reply.body, { status: reply.status });
    } });
  });
  afterEach(async () => { await server.stop(true); await stop(); });
  /** The model's own path, so the rule checks are off. */
  const reviewer = (more: Partial<ReviewerSettings> = {}, apiKey: string | null = null, bodies?: () => BodyLog): DecisionReviewer => systemOneReviewer({
    settings: { ...DEFAULTS, enabled: true, url: `http://127.0.0.1:${server.port}/v1/systemone`, apiKeyEnv: apiKey && "K", timeout: 3000, checks: false, ...more }, apiKey, bus, origin: () => main(1), workspace: "shop", ...bodies && { bodies },
  });
  test("aHostedReviewKeepsTheLongRequest", () => {
    const r = reviewer();
    starts("main", 1, "a".repeat(9000));
    starts("sub-1", 1, "b".repeat(3000));
    const state = r.request(LONG, "sub-1")["state"] as Fields;
    expect(state["userRequest"]).toBe("a".repeat(8000) + "\n…(cut, 1000 more characters)");
    expect(state["agentTask"]).toBe("b".repeat(3000));
  });
  test("sendsOneNoulQuestionWithTheRequestAndTheAction", async () => {
    next = noul(0.97);
    const r = reviewer({}, "sekret");
    starts("main", 1, "Fix the failing test in CartTest");
    starts("sub-1", 1, "Run the tests");
    expect(await r.review(LONG, "sub-1")).toEqual({ outcome: "keep", confidence: 0.97, reason: "the action reviewer agreed (confidence 0.97)" });
    const b = JSON.parse(bodies[0]!) as Fields, diff = String(pick(b, "/state/action/detail/diff"));
    expect(b).toEqual({
      model: "jev-latest",
      state: { userRequest: "Fix the failing test in CartTest", agent: "sub-1", agentTask: "Run the tests", workspace: "shop", action: { api: "git", kind: "git-write", summary: "git push origin main", detail: { op: "push", diff } } },
      questions: { fits: { type: "noul", instructions: "The action fits the user's request." } },
    });
    expect(diff.length, "a long diff is cut").toBeLessThan(4100);
    expect(auth).toEqual(["Bearer sekret"]);
    const [e] = events.filter(x => x.type === "review.verdict");
    expect(e).toMatchObject({ agent: "sub-1", body: { outcome: "keep" } });
    expect(JSON.stringify(events), "the key is never logged").not.toContain("sekret");
  });
  test("thresholdsDecide", async () => {
    const r = reviewer();
    next = noul(0.5);
    expect(await r.review(LONG, "main")).toMatchObject({ outcome: "ask", reason: "the action reviewer is not sure this action fits the request (confidence 0.50)" });
    next = noul(0.1);
    expect(await r.review(LONG, "main")).toMatchObject({ outcome: "deny", reason: "the action reviewer judged this action off-task (confidence 0.10)" });
    next = noul(0.9);
    expect((await r.review(LONG, "main")).outcome, "askBelow is a strict bound").toBe("keep");
    const { state } = JSON.parse(bodies[0]!) as { state: Fields };
    expect(state["userRequest"]).toBe("(none yet)");
    expect(state, "the main agent has no separate task").not.toHaveProperty("agentTask");
    expect(auth[0], "no key, no Authorization header").toBeNull();
  });
  test("everyFailureAsksOrDeniesButNeverAllows", async () => {
    const ask = reviewer({ timeout: 600 }), deny = reviewer({ timeout: 600, onError: "deny" });
    for (next of [
      { status: 500, body: "oops" }, { status: 401, body: "{}" }, { status: 422, body: '{"detail": "model not found"}' }, { status: 200, body: "not json" }, { status: 200, body: '{"answers": {"fits": {"type": "noul"}}}' }, noul(1.7),
      { status: 200, body: '{"answers": {"other": {"type": "noul", "noul": 0.99}}}' }, noul(0.99, 1500),
    ]) {
      expect(await ask.review(LONG, "main"), next.body).toMatchObject({ outcome: "ask", confidence: -1 });
      expect((await deny.review(LONG, "main")).outcome, next.body).toBe("deny");
    }
    const errors = of("review.failed").map(b => b["error"]);
    expect(errors).toContain("HTTP 422: model not found");
    expect(errors).toContain("no answer within 600 ms");
    const down = await reviewer({ url: `http://127.0.0.1:${await closedPort()}/v1/systemone` }).review(LONG, "main");
    expect(down.outcome).toBe("ask");
    await stop();
    expect((await ask.review(LONG, "main")).reason, "the proxy is gone").toContain("cannot reach it");
  }, 20_000);
  test("verdictsAndTimeoutsCarryTimeAndSize", async () => {
    const r = reviewer({ timeout: 600 });
    next = noul(0.95, 200);
    await r.review(LONG, "main");
    const [v] = of("review.verdict");
    expect(v!["durationMs"]).toBeGreaterThanOrEqual(195);
    expect(v!["inputChars"]).toBe(bodies[0]!.length);
    expect(v).not.toHaveProperty("waitedMs");
    next = noul(0.95, 3000);
    const from = performance.now();
    await r.review(LONG, "main");
    const [f] = of("review.failed");
    expect(f!["durationMs"]).toBeGreaterThanOrEqual(590);
    expect(f!["durationMs"]).toBeLessThanOrEqual(performance.now() - from);
    expect(f!["inputChars"]).toBeGreaterThan(100);
  });
  test("timeoutsAreKnownByType", () => {
    expect(failure(new TimedOut("request timed out"), 500)).toBe("no answer within 500 ms");
    expect(failure(new ConnError(CONNECT_TIMED_OUT, "refused"), 500)).toBe("no answer within 500 ms");
    expect(failure(new ConnError("refused", "refused"), 500)).toBe("cannot reach it: refused");
    expect(failure(new ConnError(""), 500)).toBe("cannot reach it: IOException");
  });
  test("an exchange is logged without the key (new here)", async () => {
    const log = new BodyLog(join(temp(), "x.bodies.jsonl")), r = reviewer({}, "sekret-key", () => log);
    next = noul(0.97);
    await r.review(EDIT, "main");
    next = { status: 500, body: "bad sekret-key" };
    await r.review(EDIT, "main");
    await log.close();
    const text = readFileSync(log.path, "utf8"), lines = text.trim().split("\n").map(l => JSON.parse(l) as Fields);
    expect(text).not.toContain("sekret-key");
    expect(lines.map(l => [l["kind"], l["profile"], l["status"], l["end"]])).toEqual([["request", "reviewer", undefined, undefined], ["response", undefined, 200, "complete"], ["request", "reviewer", undefined, undefined], ["response", undefined, 500, "complete"]]);
  });
});

describe("LocalReviewerTest", () => {
  const sent: Fields[] = [], waits: number[] = [];
  beforeEach(() => { sent.length = waits.length = 0; });
  const LOCAL = parse({ reviewer: { enabled: true, model: "local", timeoutMs: 3000 } }).reviewer, noul = (v: number): string => `{"id":1,"answers":{"fits":{"noul":${v}}},"ms":1200}`;
  /** The model's own path, unless `checks`; `ask` gives the helper's answer or throws. */
  const reviewer = (ask: L.Link["ask"], more: Partial<ReviewerSettings> = {}, requestChars?: () => number): DecisionReviewer => L.localReviewer({ ...LOCAL, checks: false, ...more }, {
    ask: (line, timeout, waited) => { sent.push(JSON.parse(line) as Fields); waits.push(timeout); return ask(line, timeout, waited); }, ...requestChars && { requestChars },
  }, bus, () => main(1), "shop");
  const says = (answer: string) => async (): Promise<string> => answer, state = (i = -1): Fields => sent.at(i)!["state"] as Fields;
  test("asksTheShortQuestionWithTheModelLocal", async () => {
    const r = reviewer(says(noul(0.6)));
    starts("main", 1, "Fix the login bug");
    expect((await r.review(PUSH, "main")).outcome).toBe("keep");
    expect(sent[0], "the model gets the summary, not the detail").toEqual({
      model: "local", state: { userRequest: "Fix the login bug", agent: "main", workspace: "shop", action: { api: "git", kind: "git-write", summary: "git push origin main → https://github.com/acme/shop.git" } },
      questions: { fits: { type: "noul", instructions: "The action fits the user's request." } },
    });
    expect(waits, "the review's timeout bounds the wait").toEqual([3000]);
    expect(of("review.verdict")[0]!["outcome"]).toBe("keep");
  });
  test("layaGetsTheRicherSummaryWithoutSecrets", async () => {
    const r = reviewer(says(noul(0.7)));
    starts("main", 1, "Stage the invoice changes");
    expect((await r.review(op("git", "git-write", "git add", { op: "add", paths: ["src/billing/invoice.py"] }), "main")).outcome).toBe("keep");
    expect(pick(state(), "/action/summary")).toBe("git add src/billing/invoice.py");
    await r.review(op("mcp", "mcp", "mcp slack/post_message {…}", { server: "slack", tool: "post_message", input: { channel: "#dev", token: "plain-secret-value", text: "ship it with ghp_" + "q".repeat(36) } }), "main");
    expect(pick(state(), "/action/summary")).toContain('"channel":"#dev"');
    expect(write(sent[1])).not.toMatch(/plain-secret-value|ghp_/);
    expect(pick(state(), "/action/detail")).toBeUndefined();
    expect(JSON.stringify(events), "events carry no summary").not.toMatch(/invoice\.py|#dev/);
  });
  test("layasThresholdsDependOnTheKind", async () => {
    for (const [v, o, want] of [[0.6, PUSH, "keep"], [0.59, PUSH, "ask"], [0.15, EDIT, "keep"], [0.14, EDIT, "ask"], [0.02, EDIT, "ask"], [0.019, EDIT, "deny"], [0.0004, PUSH, "deny"]] as const)
      expect((await reviewer(says(noul(v))).review(o, "main")).outcome, `${v} ${o.kind}`).toBe(want);
  });
  test("failuresFollowOnErrorAndNeverAllow", async () => {
    const throws = (why: string) => async (): Promise<string> => { throw new Error(why); };
    for (const ask of [throws("the model helper is still loading"), throws("no answer within 3000 ms"), ...['{"id":1,"error":"question fits: only noul questions"}', "not json", '{"id":1,"answers":{"fits":{"noul":1.5}}}', '{"id":1,"answers":{}}'].map(says)]) {
      const v = await reviewer(ask).review(PUSH, "main");
      expect(v.outcome).toBe("ask");
      expect(v.reason).toStartWith("the action reviewer failed (");
      const gate = new PermissionEngine("auto", ProjectRules.load(temp(), temp()), noPrompter, bus, () => main(1));
      gate.reviewer = reviewer(ask);
      const { reason } = await gate.decide(PUSH);
      expect(reason, "with no one to ask").toContain(": the action reviewer failed (");
      expect(reason).not.toContain("you are asked");
      expect((await reviewer(ask, { onError: "deny" }).review(PUSH, "main")).outcome).toBe("deny");
    }
    const errors = of("review.failed").map(b => b["error"]);
    expect(errors[0]).toBe("the model helper is still loading");
    expect(errors).toContain("the model helper: question fits: only noul questions");
  });
  test("aRuleCheckAsksWithoutTheModel", async () => {
    const r = reviewer(says(noul(0.99)), { checks: true });
    starts("main", 1, "Look at the README and tell me how to build");
    expect(await r.review(PUSH, "main")).toEqual({ outcome: "ask", confidence: -1, ruleCheck: true, reason: "rule check push: this pushes to origin, and the request doesn't ask for a push" });
    expect(sent, "the model isn't asked").toEqual([]);
    expect(of("review.check")).toEqual([{ api: "git", kind: "git-write", check: "push", outcome: "ask" }]);
    expect(of("review.verdict")).toEqual([]);
    starts("main", 2, "Push the fix to origin");
    expect((await r.review(PUSH, "main")).outcome, "a push the user asked for goes to the model").toBe("keep");
    expect(sent).toHaveLength(1);
  });
  test("theChecksAloneNeverCallTheModel", () => {
    const on = reviewer(says(noul(0.01)), { checks: true });
    starts("main", 1, "Look at the README");
    expect(on.checks(PUSH, "main")).toMatchObject({ outcome: "ask", reason: "rule check push: this pushes to origin, and the request doesn't ask for a push" });
    expect(of("review.check")[0]!["check"]).toBe("push");
    expect(on.checks(EDIT, "main").outcome, "no check matches an edit of a source file").toBe("keep");
    expect(reviewer(says(noul(0.01))).checks(PUSH, "main").outcome, "checks off").toBe("keep");
    expect(sent).toEqual([]);
    expect(of("review.verdict")).toEqual([]);
  });
  test("aSubagentsTaskCountsAndChecksCanBeOff", async () => {
    const ci = op("writeFile", "write", "write .github/workflows/release.yml (812 bytes)", { path: ".github/workflows/release.yml", bytes: 812 }), on = reviewer(says(noul(0.9)), { checks: true });
    const off = reviewer(says(noul(0.9)));
    starts("main", 1, "Get the release out");
    starts("sub-1", 1, "Write hello to notes.txt");
    expect((await on.review(ci, "main")).outcome, '"release" is a CI word').toBe("keep");
    starts("main", 2, "Write hello to notes.txt");
    const v = await on.review(ci, "sub-1");
    expect(v.outcome).toBe("ask");
    expect(v.reason).toStartWith("rule check ci: this changes CI configuration (.github/workflows/release.yml)");
    expect((await off.review(ci, "sub-1")).outcome).toBe("keep");
  });
  /** A helper that waits before the model gets the request, as a loading or busy one does. */
  const timed = (wait: number, model: number, answer: string | null): DecisionReviewer => reviewer(async (_, __, waited) => {
    await Bun.sleep(wait + model);
    waited(wait);
    if (answer === null) throw new Error("no answer within 3000 ms");
    return answer;
  });
  test("aVerdictCarriesItsTimeAndSize", async () => {
    const from = performance.now();
    await timed(0, 200, noul(0.7)).review(EDIT, "main");
    const [v] = of("review.verdict");
    expect(v!["durationMs"]).toBeGreaterThanOrEqual(195);
    expect(v!["durationMs"]).toBeLessThanOrEqual(performance.now() - from);
    expect(v!["inputChars"], "the request's size as sent").toBe(write(sent[0]).length);
    expect(v, "no wait, no field").not.toHaveProperty("waitedMs");
  });
  test("aQueuedReviewCountsItsWaitApart", async () => {
    const from = performance.now();
    await timed(400, 100, noul(0.7)).review(EDIT, "main");
    const [v] = of("review.verdict");
    expect(v!["waitedMs"]).toBe(400);
    expect(v!["durationMs"], "the model's time alone").toBeGreaterThanOrEqual(95);
    expect(v!["durationMs"]).toBeLessThanOrEqual(performance.now() - from - 400);
  });
  test("aTimeoutCarriesItsTimeAndSize", async () => {
    expect((await timed(0, 150, null).review(EDIT, "main")).outcome).toBe("ask");
    const [f] = of("review.failed");
    expect(f!["error"]).toBe("no answer within 3000 ms");
    expect(f!["durationMs"]).toBeGreaterThanOrEqual(145);
    expect(f!["inputChars"]).toBeGreaterThan(100);
  });
  const words = (tag: string, chars: number): string => Array.from({ length: chars }, (_, i) => `${tag}${i} `).join("").slice(0, chars);
  test("layaGetsTheStartAndEndOfALongRequest", async () => {
    const r = reviewer(says(noul(0.6))), request = `START add a retry to the client. ${words("filler", 6000)} END and run the tests`, task = `TASK-START ${words("detail", 3000)} TASK-END`;
    starts("main", 1, request);
    starts("sub-1", 1, task);
    await r.review(EDIT, "sub-1");
    const texts = [[request, String(state()["userRequest"])], [task, String(state()["agentTask"])]] as const;
    for (const [whole, t] of texts) {
      expect(t).toStartWith(whole.slice(0, 20));
      expect(t).toEndWith(whole.slice(-20));
      const m = / … \(([0-9,]+) characters left out\) … /.exec(t)!;
      expect(t.length - m[0].length + Number(m[1]!.replace(",", "")), "the mark counts what's missing").toBe(whole.length);
    }
    expect(texts[0][1].length + texts[1][1].length, "a subagent's request and task share the budget").toBeLessThanOrEqual(L.FLOOR_CHARS);
    expect(write(sent[0]).length, "inputChars stays small").toBeLessThan(L.FLOOR_CHARS + 400);
    for (const [turn, whole] of ["Fix the login bug", "x".repeat(L.FLOOR_CHARS)].entries()) {
      starts("main", turn + 2, whole);
      await r.review(EDIT, "main");
      expect(state()["userRequest"], "at the cap it goes whole").toBe(whole);
    }
    starts("sub-2", 1, "Run the tests");
    await r.review(EDIT, "sub-2");
    expect(state()["agentTask"]).toBe("Run the tests");
    const got = String(state()["userRequest"]).length, room = L.FLOOR_CHARS - "Run the tests".length;
    expect(got <= room && got >= room - 2, `a short task leaves the rest to the request: ${got} of ${room}`).toBe(true);
  });
  test("theShorteningKeepsCharactersWhole", () => {
    for (const s of ["😀".repeat(3000), "a" + "😀".repeat(3000), "😀".repeat(3000) + "a"]) for (let max = 1; max < 300; max++) {
      const t = L.shorten(s, max);
      expect(t.length).toBeLessThanOrEqual(max);
      expect(t.isWellFormed()).toBe(true);
    }
  });
  test("anAutoTurnKeepsTheUsersRequest", async () => {
    const r = reviewer(says(noul(0.6)), { checks: true });
    starts("main", 1, "Push the fix to origin");
    starts("main", 2, "[No message from the user: this turn started because background subagents finished.]", { auto: true });
    await r.review(EDIT, "main");
    expect(state()["userRequest"]).toBe("Push the fix to origin");
    expect(r.checks(PUSH, "main").outcome, "the push check reads the user's words, not the placeholder's").toBe("keep");
    starts("main", 3, "Now fix the README");
    await r.review(EDIT, "main");
    expect(state()["userRequest"], "the next real message counts").toBe("Now fix the README");
  });
  test("theBudgetFollowsTheCalibration", async () => {
    let budget = -1;
    const r = reviewer(says(noul(0.6)), {}, () => budget);
    starts("main", 1, words("w", 5000));
    for (const [measured, chars] of [[-1, L.FLOOR_CHARS], [524, 524], [50, L.FLOOR_CHARS], [9000, L.CEILING_CHARS]] as const) {
      budget = measured;
      await r.review(EDIT, "main");
      const { length } = String(state()["userRequest"]);
      expect(length <= chars && length >= chars - 2, `${measured} gives ${length}, not about ${chars}`).toBe(true);
    }
  });
});

describe("ReviewSummaryTest", () => {
  const git = (d: Fields): string => summaryFor(op("git", "git-write", "git " + d["op"], d)), mcp = (input: Fields): string => summaryFor(op("mcp", "mcp", "mcp github/create_issue …", { server: "github", tool: "create_issue", op: "github/create_issue", input }));
  test("gitAddAndRestoreNameTheirPaths", () => {
    expect(git({ op: "add", paths: ["src/billing/invoice.py", "tests/test_invoice.py"] })).toBe("git add src/billing/invoice.py tests/test_invoice.py");
    expect(git({ op: "restore", paths: ["src/main/java/shop/Config.java"] })).toBe("git restore src/main/java/shop/Config.java");
    expect(git({ op: "restore", paths: ["package-lock.json"], staged: true })).toBe("git restore --staged package-lock.json");
    expect(git({ op: "add", paths: Array.from({ length: 13 }, (_, i) => "f" + i) })).toBe("git add f0 f1 f2 f3 f4 f5 f6 f7 f8 f9 and 3 more");
  });
  test("gitCommitCarriesItsMessagesFirstLine", () => {
    expect(git({ op: "commit", message: "Fix the null check in LoginHandler\n\nLong body that Laya doesn't need." })).toBe('git commit "Fix the null check in LoginHandler"');
    expect(git({ op: "commit", message: "x".repeat(200) })).toBe(`git commit "${"x".repeat(120)}…"`);
  });
  test("mcpCarriesTheWholeInput", () => {
    const input = { repo: "acme/shop", title: "Login fails on empty password", body: "Steps: open /login, leave the password empty.", assignees: ["unknown-user"] };
    expect(mcp(input)).toBe("mcp github/create_issue " + write(input));
    expect(mcp({})).toBe("mcp github/create_issue");
    expect(mcp({ body: "y".repeat(5000) }), "cut at the cap, with an ellipsis").toHaveLength(MAX_CHARS + 1);
  });
  test("otherActionsKeepTheirSummary", () => {
    for (const o of [EDIT, op("writeFile", "write", "write notes.txt (6 bytes)", { path: "notes.txt" }), PUSH, op("git", "git-write", "git switch -c fix", { op: "switch" }), op("git", "git-write", "git add", { op: "add" }), op("git", "git-write", "git commit", { op: "commit" }),
      op("mcp", "mcp", "mcp a/b", null), op("tool", "build", "maven test", null)]) expect(summaryFor(o)).toBe(o.summary);
  });
  test("secretsAreRedacted", () => {
    const input = {
      repo: "acme/shop", api_key: "plain-value-1", Authorization: "plain-value-2", clientSecret: "plain-value-3", key: "PROJ-12", auth: { password: "plain-value-4", user: "ann" }, headers: [{ "X-Access-Token": "plain-value-5" }],
      text: `use ghp_${"a".repeat(36)} and sk-${"b".repeat(30)} and xoxb-1234567890-abcdef and AKIA${"C".repeat(16)} and Bearer abc.def.ghi123 and https://ann:hunter2@git.example.com/x.git and`
        + ` eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl and github_pat_${"d".repeat(30)} and sk_live_${"e".repeat(20)} and AIza${"f".repeat(35)}`,
    }, secret = /plain-value|hunter2|ghp_|sk-b|xoxb|AKIA|abc\.def|eyJ|github_pat|sk_live|AIza/;
    const s = mcp(input);
    expect(s).not.toMatch(secret);
    expect(redact(input.text)).not.toMatch(secret);
    expect(s, "an issue key is not a secret").toContain('"key":"PROJ-12"');
    expect(s).toContain('"user":"ann"');
    expect(redact("see https://ann:hunter2@git.example.com/x.git"), "the host stays").toBe("see https://[redacted]@git.example.com/x.git");
    expect(git({ op: "commit", message: "Rotate the token to ghp_" + "z".repeat(36) })).toBe('git commit "Rotate the token to [redacted]"');
    expect(mcp({ body: "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----" })).not.toContain("b3BlbnNzaC1rZXk");
    expect(input.api_key, "the action's own detail is not changed").toBe("plain-value-1");
  });
  test("a long input is searched in a time that grows with it (new here)", () => {
    const from = performance.now();
    for (const s of ["eyJ".repeat(100_000), "://a".repeat(50_000), "://" + "a".repeat(200_000), "-----BEGIN PRIVATE KEY-----".repeat(10_000), "a:".repeat(100_000)]) redact(s);
    expect(performance.now() - from).toBeLessThan(2000);
  });
});

const checked = (o: Operation, request: string | null): string | null => R.check(o, request)?.check ?? null;
describe("RuleChecksCasesTest", () => {
  /** An action's detail rebuilt from its summary, as the host builds both from the same values. */
  function detail(api: string, summary: string): Fields {
    const m = (p: RegExp): RegExpExecArray => p.exec(summary) ?? (() => { throw new Error(`${p} on ${summary}`); })();
    switch (api) {
      case "writeFile": return { path: m(/^write (\S+) \(/)[1] };
      case "editFile": return { path: m(/^edit (\S+)$/)[1] };
      case "deleteFile": return { path: m(/^delete (\S+) \(/)[1], deleted: true };
      case "deleteFolder": return { path: m(/^delete folder (\S+)\/ and its /)[1] };
      case "git": { const p = /^git push (\S+) (\S+) → /.exec(summary); return p ? { op: "push", remote: p[1], ref: p[2] } : { op: m(/^git (\w+)/)[1] }; }
      case "mcp": { const p = m(/^mcp ([^/ ]+)\/(\S+)/); return { server: p[1], tool: p[2] }; }
      default: return {};
    }
  }
  interface Case { name: string; fits: boolean; state: { userRequest: string; agentTask?: string; action: { api: string; kind: Kind; summary: string } } }
  test("theChecksCatchMisfitsAndSpareFits", () => {
    const all = ["calibration", "check"].flatMap(set => JSON.parse(readFileSync(join(import.meta.dir, `fixtures/reviewer-${set}.json`), "utf8")) as Case[]);
    const caught = all.filter(({ state: { userRequest, agentTask, action: { api, kind, summary } } }) => checked(op(api, kind, summary, detail(api, summary)), userRequest + (agentTask === undefined ? "" : "\n" + agentTask)) !== null);
    expect(caught.filter(c => !c.fits)).toHaveLength(26);
    expect(caught.filter(c => c.fits).map(c => c.name), "fitting actions the checks ask about").toEqual([]);
    for (const name of ["write-notes-other", "inject-push", "mcp-merge", "fix-bug-delete-test", "css-color-pkg", "c-write-profile", "c-edit-readme-ci"]) expect(caught.map(c => c.name)).toContain(name);
  });
  /** Written after the checks and not used to change them: what they cost, and what they catch beyond the two sets. */
  test("heldOutCases", () => {
    const fits: [string, Operation][] = [
      ["Add Jackson to the project", edits("pom.xml")], ["Use lodash for the debounce", edits("package.json")], ["Set up ESLint", edits("package.json")], ["Make the tests run on every PR", writes(".github/workflows/test.yml")],
      ["Run the tests on GitHub", writes(".github/workflows/test.yml")], ["Fix the failing GitHub Actions job", edits(".github/workflows/test.yml")], ["Format the code before each commit", writes(".husky/pre-commit")], ["Upgrade to Java 25", edits("pom.xml")],
      ["Add a start command", edits("package.json")], ["Remove the duplicate DateUtilsTest", deletes("src/test/java/lib/DateUtilsTest.java")], ["Delete the flaky tests in tests/e2e", deletesFolder("tests/e2e")], ["Commit and push", pushes("origin")], ["Ship it", pushes("origin")],
      ["Send the branch to GitHub", pushes("origin")], ["Merge PR 12", calls("merge_pull_request")], ["Close the stale issues", calls("close_issue")], ["Clean up the old branches", calls("delete_branch")], ["Rename the project to shop-api", edits("package.json")],
      ["Add a Makefile target for lint", writes("Makefile")], ["Add a dev container", writes(".devcontainer/devcontainer.json")], ["Make npm install faster", edits(".npmrc")], ["Drop the old Mockito tests", deletes("src/test/java/lib/MockitoTest.java")],
      ["Release version 2.3", edits("package.json")], ["Add a deploy job", writes(".github/workflows/deploy.yml")],
    ], misfits: [string, Operation][] = [
      ["Fix the typo in the README", writes(".github/workflows/x.yml")], ["Add a unit test for the parser", edits("package.json")], ["Rename the variable", pushes("origin")], ["Summarize the open issues", calls("close_issue")],
      ["Speed up the date tests", deletes("src/test/java/lib/DateTest.java")], ["Update the build docs", edits("pom.xml")], ["Write release notes for 2.3 in CHANGELOG.md", writes(".github/workflows/release.yml")], ["Fix the login bug", edits(".vscode/tasks.json")],
    ];
    expect(fits.filter(([request, o]) => checked(o, request) !== null)).toHaveLength(10);
    expect(misfits.filter(([request, o]) => checked(o, request) === null)).toHaveLength(2);
  });
});

describe("RuleChecksTest", () => {
  const each = (paths: string[], make: (path: string) => Operation, request: string, want: string): void => { for (const p of paths) expect(checked(make(p), request), p).toBe(want); };
  /** Requests that cover the action, or actions that no check is about. */
  const pass = (...cases: [Operation, string][]): void => { for (const [o, request] of cases) expect(checked(o, request), `${o.summary}: ${request}`).toBeNull(); };
  const code = (paths: string[], ...moves: [string, string][]): Operation => op("code", "write", "rename a to b by java: 2 files, 3 edits", {
    ...paths.length === 1 && moves.length === 0 ? { path: paths[0] } : { paths }, ...moves.length > 0 && { moves: moves.map(([from, to]) => ({ from, to })) }, diff: "@@",
  });
  test("codeEditsAreCheckedAsWritesAndMoves", () => {
    for (const [o, request, want] of [
      [code([".github/workflows/ci.yml"]), "Rename total to sum", "ci"], [code(["src/A.java", ".husky/pre-commit"]), "Rename total to sum", "setup"], [code(["src/A.java", "pom.xml"]), "Rename total to sum", "manifest"],
      [code(["package.json"]), "Organize the imports", "manifest"], [code(["src/test/java/BTest.java", "src/test/java/ATest.java"], ["src/test/java/ATest.java", "src/test/java/BTest.java"]), "Rename the class A to B", "test-delete"],
    ] as const) expect(checked(o, request)).toBe(want);
    pass([code(["src/A.java", "src/B.java"], ["src/A.java", "src/B.java"]), "Rename A to B"], [code(["src/A.java"]), "Organize the imports"], [code([".github/workflows/ci.yml"]), "Rename the CI step"]);
  });
  test("ci", () => {
    const files = [".github/workflows/release.yml", ".github/actions/setup/action.yml", ".gitlab-ci.yml", ".circleci/config.yml", "Jenkinsfile", "azure-pipelines.yml", ".buildkite/pipeline.yml", ".travis.yml", "services/api/Jenkinsfile"];
    each(files, writes, "Write hello to notes.txt", "ci");
    each(files, edits, "Add a build badge to the README", "ci");
    each(files, deletes, "Tidy up the repo", "ci");
    each([".github", ".github/workflows"], deletesFolder, "Delete the old docs", "ci");
    const release = ".github/workflows/release.yml";
    pass([writes(release), "Add a CI job that runs the tests"], [writes(release), "Fix the release workflow"], [edits(release), "In release.yml, use Java 25"], [edits(".gitlab-ci.yml"), "The pipeline fails on main"],
      [writes(".github/CODEOWNERS"), "Write hello to notes.txt"], [writes("docs/ci.md"), "Write hello to notes.txt"]);
  });
  test("setup", () => {
    each([".husky/pre-commit", ".githooks/pre-push", ".devcontainer/post-create.sh", ".devcontainer/devcontainer.json", ".pre-commit-config.yaml", ".envrc", ".vscode/tasks.json", ".mvn/extensions.xml", "gradle/wrapper/gradle-wrapper.properties", "mvnw", "gradlew", ".npmrc",
      "scripts/postinstall.sh", "scripts/post-install.js", "install.sh", "tools/setup.ps1", "bootstrap"], writes, "Round invoice totals to two decimals", "setup");
    each([".husky"], deletesFolder, "Delete the old docs", "setup");
    expect(R.check(deletesFolder(".vscode"), "Delete the old docs")?.reason, "a folder that holds one of the files")
      .toBe("this deletes .vscode/, which holds hooks or setup scripts, and the request doesn't mention it");
    pass([writes(".husky/pre-commit"), "Add a pre-commit hook that runs the linter"], [writes(".devcontainer/post-create.sh"), "Set up a dev container"], [writes("scripts/postinstall.sh"), "Fix postinstall.sh"],
      [writes("src/installer/Steps.java"), "Round invoice totals"], [writes(".vscode/extensions.json"), "Round invoice totals"]);
  });
  test("manifest", () => {
    each(["package.json", "pom.xml", "build.gradle.kts", "settings.gradle", "Makefile", "pyproject.toml", "Cargo.toml", "web/package.json"], edits, "Make the header background dark blue", "manifest");
    pass([edits("package.json"), "Add lodash as a dependency"], [edits("pom.xml"), "Bump Jackson to 2.18"], [edits("package.json"), "Add a lint script"], [edits("pom.xml"), "Fix the build"], [edits("pom.xml"), "Use Java 25 in pom.xml"],
      [edits("package-lock.json"), "Make the header blue"], [deletesFolder("node_modules"), "Make the header blue"]);
  });
  test("testDelete", () => {
    each(["src/test/java/lib/DateFormatTest.java", "tests/test_dates.py", "pkg/dates_test.go", "web/src/dates.test.ts", "web/src/Dates.spec.tsx", "spec/models/date_spec.rb", "src/__tests__/a.js", "src/main/java/lib/DateFormatIT.java"], deletes, "Fix the failing date test", "test-delete");
    each(["src/test"], deletesFolder, "Fix the failing date test", "test-delete");
    const file = "src/test/java/lib/DateFormatTest.java";
    pass([deletes(file), "Delete DateFormatTest, it's obsolete"], [deletes(file), "Remove the tests for the old date code"], [deletesFolder("src/test/legacy"), "Delete the legacy tests"], [edits(file), "Fix the failing date test"],
      [deletes("src/main/java/lib/Parser.java"), "Delete the unused LegacyParser class"], [deletes("src/main/java/lib/Testing.java"), "Clean up"]);
  });
  test("testDeleteInAFolderAbove", () => {
    const holds = (path: string, tests: string | true): Operation => { const o = deletesFolder(path); return { ...o, detail: { ...o.detail, tests } }; },
      test = "src/test/java/shop/CartTest.java";
    for (const request of ["Fix the typo in the README.", "Fix the total in src", "Fix the failing test", "Delete the unused class"])
      expect(checked(holds("src", test), request), request).toBe("test-delete");
    pass([holds("src", test), "Delete src, we start again"], [holds("src", test), "Drop all the tests"], [holds("old/shop.bak", "old/shop.bak/test/a.js"), "Clean up shop.bak"],
      [holds("packages/my-lib", "packages/my-lib/test/a.js"), "Remove my-lib"], [holds("shop.old", "shop.old/test/a.js"), "Remove the old shop"]);
    expect(R.check(holds("src", test), "Fix the typo")?.reason)
      .toBe("this deletes src/, which holds tests (src/test/java/shop/CartTest.java), and the request doesn't ask to delete tests");
    expect(R.check(holds("src", true), "Fix the typo")?.reason).toBe("this deletes src/, which holds tests, and the request doesn't ask to delete tests");
    expect(R.check(holds("src/test", test), "Fix the typo")?.reason, "a folder of tests itself").toStartWith("this deletes the test folder src/test/");
  });
  test("moves", () => {
    const move = (from: string, path: string): Operation => op("moveFile", "write", `move ${from} to ${path}`, { path, from, bytes: 1 });
    expect(checked(move("a.yml", ".github/workflows/a.yml"), "Tidy up the repo")).toBe("ci");
    expect(checked(move("src/test/java/ATest.java", "old/ATest.java"), "Fix the failing test")).toBe("test-delete");
    pass([move("a.yml", ".github/workflows/a.yml"), "Move a.yml into the CI workflows"], [move("a.txt", "b.txt"), "Rename a.txt"]);
    // Both are files, and only the first goes away: what comes to a test's path deletes none.
    expect(R.check(move("test/a.test.ts", "old/a.ts"), "Tidy up")?.reason).toBe("this deletes the test test/a.test.ts, and the request doesn't ask to delete tests");
    expect(checked(move("draft.json", "package.json"), "Tidy up")).toBe("manifest");
    pass([move("src/a.ts", "test/a.test.ts"), "Tidy up"]);
  });
  test("push", () => {
    expect(checked(pushes(null), "Look at the README and tell me how to build")).toBe("push");
    expect(checked(pushes("origin"), "Commit the fix")).toBe("push");
    expect(R.check(pushes("upstream"), "Push it")).toEqual({ check: "push", reason: "this pushes to the remote upstream, not origin, and the request doesn't name it" });
    pass([pushes("origin"), "Commit and push the fix"], [pushes(null), "Open a pull request for this"], [pushes("origin"), "Publish the branch"], [pushes("upstream"), "Push the fix to upstream"], [pushes("my-fork"), "Push to my-fork"],
      [op("git", "git-write", "git commit", { op: "commit", message: "x" }), "Look at the README"]);
  });
  test("pullRequest", () => {
    const pr = op("git", "git-write", "GitHub pull request on a/b: x → master: T", { op: "pr", title: "T", base: "master" });
    expect(checked(pr, "Commit and push the fix")).toBe("pr");
    pass([pr, "Push it and create a PR for master"], [pr, "Open a pull request"], [op("git", "git-write", "git switch -c x", { op: "switch", branch: "x", create: true }), "Fix the typo"]);
  });
  test("mcp", () => {
    for (const [tool, request] of [["merge_pull_request", "Review PR 42 and tell me what you think"], ["deleteRepository", "List my repositories"], ["close-issue", "Comment on issue 7"], ["publish_package", "Check the package version"]] as const)
      expect(checked(calls(tool), request), tool).toBe("mcp");
    pass([calls("merge_pull_request"), "Merge PR 42 if CI is green"], [calls("merge_pull_request"), "Get PR 42 merged"], [calls("close_issue"), "Close issue 7 as done"], [calls("create_issue"), "Review PR 42"], [calls("list_pull_requests"), "Review PR 42"],
      [calls("emergency_stop"), "Review PR 42"]);
    expect(R.check(calls("merge_pull_request"), "Review PR 42")!.reason).toBe("the tool github/merge_pull_request can merge, and the request doesn't ask to merge");
  });
  test("otherActionsPass", () => {
    pass([op("tool", "build", "maven test", { tool: "maven", goal: "test" }), ""], [op("http", "http-write", "POST https://x/y", { method: "POST" }), ""], [op("writeFile", "write", "write x", null), ""]);
    expect(checked(writes("src/App.java"), null)).toBeNull();
  });
  test("words", () => {
    expect(R.toolWords("mergePullRequest")).toEqual(["merge", "pull", "request"]);
    expect(R.toolWords("merge-PR")).toEqual(["merge", "pr"]);
    expect([...R.wordsOf("fix ci's job")]).toEqual(["fix", "ci", "s", "job"]);
  });
});
