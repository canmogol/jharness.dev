import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { EventBus, type Event } from "../../src/events/bus.ts";
import { Cancel } from "../../src/events/cancel.ts";
import { changesState, KINDS, yesNoOnly, type Fields, type Kind, type Operation } from "../../src/security/operation.ts";
import {
  allow, allowAll, around, Caller, defaultGate, deny, modeOf, MODES, noPrompter, PermissionEngine, stricter, Unattended,
  type ActionReviewer, type Answer, type Decision, type Mode, type PermissionGate, type Prompter, type Verdict,
} from "../../src/security/permissions.ts";
import { ProjectRules, ruleFor } from "../../src/security/projectrules.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { lock } from "../../src/events/libc.ts";
import { userName } from "../../src/events/files.ts";
import * as UserFiles from "../../src/security/userfiles.ts";
import { chmod, cleanUp, dir, exists, file, link, mode, temp } from "../support/help.ts";

afterEach(cleanUp);

let t: string, home: string, ws: string, bus: EventBus, events: Event[], asked: Operation[];
beforeEach(() => {
  t = temp();
  home = t + "/home";
  ws = dir(t, "ws");
  bus = new EventBus("s-test");
  events = [];
  asked = [];
  bus.subscribe(e => events.push(e));
});
const op = (api: string, kind: Kind, summary: string, detail: Fields | null = {}): Operation => ({ api, kind, summary, detail });
const write = (path: string): Operation => op("writeFile", "write", "write " + path, { path });
const git = (o: string): Operation => op("git", o === "diff" ? "git-read" : "git-write", "git " + o, { op: o });
const http = (method: string, host: string): Operation =>
  op("http", method === "GET" || method === "HEAD" ? "http" : "http-write", `${method} https://${host}/x`, { method, host, op: method + " " + host });
const READ = op("readFile", "read", "read a", { path: "a" });
const rules = (): ProjectRules => ProjectRules.load(home, ws);
const save = (kind: Kind, key: string): Promise<void> => rules().add({ kind, key });
const prompter = (answer: Answer): Prompter => async o => { asked.push(o); return { answer }; };
const engine = (m: string, a: Answer | Prompter, turn = 1): PermissionEngine =>
  new PermissionEngine(modeOf(m), rules(), typeof a === "string" ? prompter(a) : a, bus, () => ({ agent: "main", turn }));
const summaries = (): string[] => asked.map(o => o.summary);
const ofType = (type: string): Event[] => events.filter(e => e.type === type);
const allowed = async (d: Promise<Decision>, is: boolean, what = ""): Promise<Decision> => {
  const got = await d;
  expect(got.allowed, `${what} ${got.reason}`).toBe(is);
  return got;
};

describe("PermissionEngineTest", () => {
  test("modesFollowTheD041Table", async () => {
    for (const [m, w, c, asks] of [["ask", false, false, 2], ["accept-edits", true, false, 1], ["plan", false, false, 0], ["auto", true, true, 0]] as const) {
      asked = [];
      const e = engine(m, "deny");
      for (const o of [READ, git("diff"), op("emit", "emit", "emit")]) await allowed(e.decide(o), true, m);
      await allowed(e.decide(write("a.txt")), w, m);
      await allowed(e.decide(git("commit")), c, m);
      expect(asked.length, m + " asks").toBe(asks);
    }
    expect((await engine("plan", "once").decide(write("a"))).reason).toContain("plan mode");
  });
  test("pullRequestsAskExceptInPlanAndAuto", async () => {
    for (const [m, is, asks] of [["ask", false, 1], ["accept-edits", false, 1], ["plan", false, 0], ["auto", true, 0]] as const) {
      asked = [];
      const d = await allowed(engine(m, "deny").decide(git("pr")), is, m);
      expect(asked.length, m + " asks").toBe(asks);
      if (m === "plan") expect(d.reason).toContain("plan mode");
    }
    await allowed(engine("accept-edits", "always").decide(git("pr")), true);
    for (const m of ["ask", "accept-edits"]) {
      asked = [];
      await allowed(engine(m, "deny").decide(git("pr")), true, m + ": the saved rule allows it");
      expect(asked).toEqual([]);
    }
    await allowed(engine("plan", "deny").decide(git("pr")), false, "plan mode denies even with a rule");
  });
  test("askOnceAndDeny", async () => {
    const once = engine("ask", "once");
    await allowed(once.decide(write("a.txt")), true);
    await allowed(once.decide(write("a.txt")), true);
    expect(asked.length, "once means once").toBe(2);
    expect((await allowed(engine("ask", "deny").decide(git("commit")), false)).reason).toContain("denied by the user");
    expect(ofType("permission.asked").length).toBe(3);
    await allowed(engine("ask", noPrompter).decide(write("x")), false);
  });
  test("alwaysSavesARuleUsedLaterAndInNewSessions", async () => {
    const e = engine("ask", "always");
    for (let i = 0; i < 2; i++) {
      await allowed(e.decide(write("src/App.java")), true);
      await allowed(e.decide(git("commit")), true);
      expect(asked.length, "saved rules don't ask again").toBe(2);
    }
    expect(ofType("permission.rule_added").length).toBe(2);
    const f = ProjectRules.fileFor(home, ws);
    expect([mode(f), mode(dirname(f)), mode(home + "/.jharness")]).toEqual(["600", "700", "700"]);
    expect(readFileSync(f, "utf8")).toContain('"path":"src/App.java"');
    const later = engine("ask", "deny");
    await allowed(later.decide(write("src/App.java")), true, "rule from an earlier session");
    await allowed(later.decide(write("src/Other.java")), false, "other paths still ask");
    await allowed(later.decide(git("restore")), false, "other git ops still ask");
  });
  test("httpReadsNeedOnlyTheNetworkRulesAndWritesAsk", async () => {
    for (const m of ["ask", "accept-edits", "plan", "auto"]) {
      asked = [];
      const e = engine(m, "deny");
      await allowed(e.decide(http("GET", "docs.example.com")), true, m);
      await allowed(e.decide(http("HEAD", "docs.example.com")), true, m);
      await allowed(e.decide(http("POST", "api.example.com")), m === "auto", m);
      expect(asked.length, m + " asks").toBe(m === "ask" || m === "accept-edits" ? 1 : 0);
    }
    expect((await engine("plan", "once").decide(http("DELETE", "api.example.com"))).reason).toContain("plan mode");
  });
  test("alwaysSavesAnHttpRulePerMethodAndHost", async () => {
    await allowed(engine("ask", "always").decide(http("POST", "api.example.com")), true);
    expect(readFileSync(ProjectRules.fileFor(home, ws), "utf8")).toContain('{"kind":"http-write","op":"POST api.example.com"}');
    const later = engine("ask", "deny");
    await allowed(later.decide(http("POST", "api.example.com")), true, "saved rule");
    await allowed(later.decide(http("PUT", "api.example.com")), false, "other methods still ask");
    await allowed(later.decide(http("POST", "other.example.com")), false, "other hosts still ask");
  });
  test("repositoryFilesCantAddRules", async () => {
    file(ws + "/.jharness/permissions.json", '{"allow":[{"kind":"write","path":"a.txt"}]}');
    await allowed(engine("ask", "deny").decide(write("a.txt")), false);
  });
  test("badRuleFileIsAnError", () => {
    const f = ProjectRules.fileFor(home, ws);
    for (const bad of ['{"kind":"everything"}', '{"kind":"toString","path":"a"}', '{"kind":"write","op":"a"}', '{"kind":"write","path":1}', "7", "null"]) {
      file(f, `{"allow":[${bad}]}`);
      expect(rules, bad).toThrow("unknown rule");
    }
    file(f, "{");
    expect(rules).toThrow("invalid JSON");
  });
  test("anAgentsLimitIsOnlyStricter", async () => {
    const e = engine("auto", "deny"), as = (agent: string): Promise<Decision> => Caller.as(agent, () => e.decide(write("a")));
    e.limit("sub-1", "plan");
    e.limit("sub-2", "ask");
    await allowed(as("sub-3"), true, "no limit: the session's auto");
    expect((await allowed(as("sub-1"), false)).reason).toContain("plan mode");
    await allowed(as("sub-2"), false, "ask: the prompter said no");
    expect(summaries()).toEqual(["write a"]);
    expect(e.modeFor("sub-2")).toBe("ask");
    e.mode = "plan";
    expect(e.modeFor("sub-2"), "a stricter session reins it in").toBe("plan");
    e.mode = "accept-edits";
    e.limit("sub-4", "auto");
    expect(e.modeFor("sub-4"), "a looser limit doesn't loosen").toBe("accept-edits");
    expect(stricter("auto", "plan")).toBe("plan");
    expect(() => modeOf("bypass"), "spec 069: bypass is gone").toThrow();
  });
  test("configChangesAlwaysAsk", async () => {
    const change = op("saveCommand", "config", "save /c-x", { path: "~/.jharness/commands/x.md" });
    for (const m of ["ask", "accept-edits", "auto"]) {
      asked = [];
      await allowed(engine(m, "always").decide(change), true, m);
      expect(summaries(), m + " asks").toEqual(["save /c-x"]);
    }
    await allowed(engine("auto", "deny").decide(change), false);
    asked = [];
    await allowed(engine("plan", "once").decide(change), false);
    expect(asked, "plan refuses without asking").toEqual([]);
    expect(ofType("permission.rule_added"), "always saved no rule").toEqual([]);
    await engine("ask", "once").decide(change);
    expect(asked.length, "still asks after an always").toBe(1);
  });
});

describe("DefaultGateTest", () => {
  test("allowsReadsAndDeniesStateChanges", async () => {
    for (const k of ["read", "git-read", "emit"] as const) await allowed(defaultGate.decide(op("x", k, "do x")), true);
    expect((await allowed(defaultGate.decide(op("x", "write", "do x")), false)).reason).toContain("needs approval");
    await allowed(defaultGate.decide(op("x", "git-write", "do x")), false);
  });
});

describe("PermissionModeTest", () => {
  // JS changes case without the system's language, so Java's trouble with Turkish can't come up; what stays is the round trip.
  test("everyModeReadsAndWritesInATurkishLocale", () => { for (const m of MODES) expect(modeOf(m.toUpperCase())).toBe(m); });
});

describe("AnswerSourceAndEventsTest", () => {
  // Java's takeReturnsTheAnswerOnceThenNothing has no counterpart: who answered is part of the answer, not kept beside it.
  test("theDecisionSaysWhoAnswered", async () => {
    const d = await allowed(engine("ask", async () => ({ answer: "once", by: "browser" })).decide(write("a.txt")), true);
    expect(d).toEqual({ allowed: true, reason: "approved by the user", by: "browser" });
  });
  test("anEarlierAnswersSourceIsNotCarriedOver", async () => {
    const replies = [{ answer: "once", by: "terminal" }, { answer: "deny" }] as const;
    let n = 0;
    const e = engine("ask", async () => replies[n++]!);
    expect((await e.decide(write("a.txt"))).by).toBe("terminal");
    expect((await allowed(e.decide(write("a.txt")), false)).by).toBeNull();
    expect((await engine("auto", noPrompter).decide(write("a.txt"))).by, "a mode answered, not a person").toBeNull();
  });
  test("aSubagentsEventsCarryTheSubagent", async () => {
    const e = engine("ask", "always", 4);
    await Caller.as("sub-2", () => e.decide(write("src/A.java")));
    await e.decide(git("commit"));
    expect(ofType("permission.asked").map(x => [x.agent, x.turn])).toEqual([["sub-2", 4], ["main", 4]]);
    expect(ofType("permission.rule_added").map(x => [x.agent, x.body]))
      .toEqual([["sub-2", { kind: "write", path: "src/A.java" }], ["main", { kind: "git-write", op: "commit" }]]);
  });
  test("aDeleteRuleNamesItsPath", async () => {
    await engine("ask", "always").decide(op("deleteFile", "delete", "delete old.txt", { path: "old.txt" }));
    expect(ofType("permission.rule_added")[0]!.body).toEqual({ kind: "delete", path: "old.txt" });
  });
  test("whichQuestionsTakeOnlyYesOrNo", () => {
    for (const o of [op("saveCommand", "config", "save"), op("proposePlan", "session", "plan", null), op("writeFile", "write", "w", { yesNoOnly: true })])
      expect(yesNoOnly(o), o.api).toBe(true);
    for (const o of [op("writeFile", "write", "w", { yesNoOnly: false }), write("a"), op("writeFile", "write", "w", null)]) expect(yesNoOnly(o)).toBe(false);
  });
  test("alwaysToAYesNoQuestionSavesNoRule", async () => {
    const plugin = op("writeFile", "write", "write p.txt", { path: "p.txt", yesNoOnly: true }), e = engine("ask", "always");
    expect((await allowed(e.decide(plugin), true)).reason, "taken as once").toBe("approved by the user");
    expect(ofType("permission.rule_added")).toEqual([]);
    await e.decide(plugin);
    expect(asked.length, "asks again").toBe(2);
    expect(exists(ProjectRules.fileFor(home, ws)), "no rule file written").toBe(false);
  });
  test("callerMarksNestAndRestore", () => {
    expect(Caller.current()).toBe("main");
    expect(Caller.as("sub-1", () => Caller.as("plugin-x", Caller.current) + "/" + Caller.current())).toBe("plugin-x/sub-1");
    expect(Caller.current()).toBe("main");
  });
  test("aWrapperGateDecidesOutsideAndPrechecksInside", async () => {
    const no = deny("not in the manifest"), outer: PermissionGate = { decide: async () => allow("outer decided") };
    const g = around({ decide: async () => deny("inner decided"), precheck: () => no }, outer);
    expect((await g.decide(write("a"))).reason).toBe("outer decided");
    expect(g.precheck!(write("a"))).toBe(no);
    expect(around(outer, outer).precheck!(write("a")), "by default nothing is refused ahead of the decision").toBeNull();
    expect((await allowed(allowAll.decide(write("a")), true)).by).toBeNull();
  });
});

const verdict = (outcome: Verdict["outcome"], confidence = 0.5): Verdict => ({ outcome, confidence, reason: "reviewer says " + outcome });
describe("ReviewerGateTest", () => {
  let reviewedFor: string[];
  beforeEach(() => { reviewedFor = []; });
  const reviewed = (m: string, a: Answer, outcome: Verdict["outcome"]): PermissionEngine => {
    const e = engine(m, a);
    e.reviewer = { review: async (_, agent) => { reviewedFor.push(agent); return verdict(outcome); } };
    return e;
  };
  const W = write("a.txt");
  test("keepLeavesTheDecisionAlone", async () => {
    await allowed(reviewed("auto", "deny", "keep").decide(W), true);
    expect(asked).toEqual([]);
    await allowed(reviewed("ask", "deny", "keep").decide(W), false, "an asked operation is still asked");
    expect(asked.length).toBe(1);
  });
  test("askTurnsAnAllowIntoAQuestionWithTheReason", async () => {
    await allowed(reviewed("auto", "deny", "ask").decide(W), false);
    expect(asked.map(o => o.detail)).toEqual([{ path: "a.txt", review: { reason: "reviewer says ask", confidence: 0.5 } }]);
    expect(W.detail, "the caller's operation is not changed").toEqual({ path: "a.txt" });
    await allowed(reviewed("accept-edits", "once", "ask").decide(W), true, "the user can still say yes");
    expect(asked.length).toBe(2);
  });
  test("with no one to ask, a question of the reviewer's names it, and --mode isn't the advice", async () => {
    const { reason } = await reviewed("auto", "nobody", "ask").decide(W);
    expect(reason).toContain("the action reviewer asked, and no one could answer");
    expect(reason).toContain("reviewer says ask");
    expect(reason).not.toContain("--mode");
    expect((await reviewed("ask", "nobody", "keep").decide(W)).reason, "a question of the mode's").toStartWith("no one could answer, as this run has no prompt (allow it");
  });
  test("a question of the reviewer's that nobody saw in the background names it, and a mode isn't the advice", async () => {
    const e = reviewed("auto", "unattended", "ask"), { reason } = await e.decide(W);
    expect(reason).toStartWith("the action reviewer asked, and no one answered while this ran in the background (");
    expect(reason).toEndWith(": reviewer says ask: write a.txt");
    expect(reason).toContain("saved rule");
    expect(reason).not.toContain("permission mode");
    expect((await reviewed("ask", "unattended", "keep").decide(W)).reason, "a question of the mode's").toStartWith(Unattended.REASON);
  });
  test("a saved rule is the advice only where it answers the reviewer", async () => {
    for (const a of ["nobody", "unattended"] as const) {
      const said = async (o: Operation, v: Partial<Verdict> = {}): Promise<string> => {
        const e = engine("auto", a);
        e.reviewer = { review: async () => ({ ...verdict("ask"), ...v }) };
        return (await e.decide(o)).reason;
      };
      expect(await said(W), "the model's question").toContain("saved rule");
      expect(await said(W, { ruleCheck: true }), "a rule check asks despite one").not.toContain("saved rule");
      expect(await said(op("saveAgent", "config", "save agent x")), "none is ever saved").not.toContain("saved rule");
      expect(await said(W, { reason: "it failed, so you are asked", cause: "it failed" })).toEndWith(": it failed: write a.txt");
    }
  });
  test("aSavedRuleSkipsTheReviewersQuestion", async () => {
    const e = reviewed("ask", "always", "keep");
    await allowed(e.decide(W), true);
    await allowed(e.decide(W), true);
    expect(asked.length, "the saved rule answers the second time").toBe(1);
    await allowed(reviewed("ask", "deny", "ask").decide(W), true, "spec 132: the saved rule answers before the reviewer's model");
    expect(asked.length).toBe(1);
  });
  test("denyRefusesWithoutAsking", async () => {
    expect((await allowed(reviewed("auto", "once", "deny").decide(W), false)).reason).toBe("reviewer says deny: write a.txt");
    expect(asked).toEqual([]);
  });
  test("readsAndPlanModeAreNotReviewed", async () => {
    const e = reviewed("plan", "once", "keep");
    await allowed(e.decide(W), false);
    await allowed(e.decide(READ), true);
    expect(reviewedFor).toEqual([]);
  });
  test("theReviewerLearnsWhichAgentAsks", async () => {
    const e = reviewed("auto", "once", "keep");
    await e.decide(W);
    await Caller.as("sub-3", () => e.decide(W));
    expect(reviewedFor).toEqual(["main", "sub-3"]);
    expect(Caller.current(), "the mark ends with the call").toBe("main");
  });
  test("a reviewer that fails allows nothing (new here)", async () => {
    const e = engine("auto", "once");
    e.reviewer = { review: () => Promise.reject(new Error("model down")) };
    await expect(e.decide(W)).rejects.toThrow("model down");
  });
});

describe("SavedRuleOverReviewerTest", () => {
  let modelAsked: string[], checked: string[];
  beforeEach(() => { modelAsked = []; checked = []; });
  /** A reviewer whose model always gives `outcome`, and whose rule check asks about anything under .github/. */
  const fake = (outcome: Verdict["outcome"]): ActionReviewer => {
    const checks = (o: Operation): Verdict => {
      checked.push(o.summary);
      return String(o.detail?.["path"]).startsWith(".github/")
        ? { outcome: "ask", confidence: -1, reason: "rule check ci: this changes CI configuration" } : { outcome: "keep", confidence: -1, reason: "none matched" };
    };
    return { checks, review: async o => {
      const c = checks(o);
      if (c.outcome !== "keep") return c;
      modelAsked.push(o.summary);
      return verdict(outcome);
    } };
  };
  const reviewed = (m: string, a: Answer, outcome: Verdict["outcome"]): PermissionEngine => {
    const e = engine(m, a);
    e.reviewer = fake(outcome);
    return e;
  };
  const edit = (path: string): Operation => op("editFile", "write", "edit " + path, { path });
  const DOC = "docs/DESIGN.md";
  test("aSavedRuleAnswersBeforeTheModelInEveryMode", async () => {
    await save("write", DOC);
    for (const outcome of ["ask", "deny"] as const)
      for (const m of ["ask", "accept-edits", "auto"])
        expect((await allowed(reviewed(m, "deny", outcome).decide(edit(DOC)), true, m)).reason).toBe("saved project rule");
    expect([asked, modelAsked]).toEqual([[], []]);
  });
  test("theSkipIsLogged", async () => {
    await save("write", DOC);
    await reviewed("auto", "deny", "ask").decide(edit(DOC));
    expect(ofType("review.skipped").map(e => [e.agent, e.body])).toEqual([["main", { api: "editFile", kind: "write", reason: "saved project rule" }]]);
  });
  test("anotherPathStillGoesToTheModel", async () => {
    await save("write", DOC);
    await allowed(reviewed("auto", "deny", "ask").decide(edit("docs/OTHER.md")), false);
    expect(asked.length).toBe(1);
    expect(modelAsked).toEqual(["edit docs/OTHER.md"]);
    await allowed(reviewed("ask", "once", "deny").decide(edit("docs/OTHER.md")), false);
    expect(asked.length, "a refusal doesn't ask").toBe(1);
    await allowed(reviewed("auto", "deny", "keep").decide(edit("docs/OTHER.md")), true);
    expect(modelAsked.length).toBe(3);
    expect(ofType("review.skipped")).toEqual([]);
  });
  test("aRuleCheckStillAsks", async () => {
    await save("write", ".github/workflows/ci.yml");
    for (const m of ["ask", "accept-edits", "auto"]) {
      asked = [];
      await allowed(reviewed(m, "deny", "ask").decide(edit(".github/workflows/ci.yml")), false, m);
      expect(asked.map(o => (o.detail!["review"] as Verdict).reason)).toEqual(["rule check ci: this changes CI configuration"]);
    }
    expect(modelAsked, "the model is still skipped").toEqual([]);
    expect(ofType("review.skipped"), "nothing was skipped: the user was asked").toEqual([]);
  });
  test("configAndPlanAreUnchanged", async () => {
    await save("write", DOC);
    await allowed(reviewed("auto", "deny", "ask").decide(op("saveCommand", "config", "save /c-x", { path: DOC })), false);
    expect(asked.length, "a config change still asks").toBe(1);
    asked = [];
    modelAsked = [];
    checked = [];
    await allowed(reviewed("plan", "once", "ask").decide(edit(DOC)), false);
    expect([asked, modelAsked, checked], "plan mode refuses before the reviewer").toEqual([[], [], []]);
  });
  test("alwaysToTheReviewersQuestionTakesEffect", async () => {
    for (const m of ["ask", "accept-edits", "auto"]) {
      asked = [];
      modelAsked = [];
      const e = reviewed(m, "always", "ask");
      for (let i = 0; i < 3; i++) await allowed(e.decide(edit(`docs/${m}.md`)), true);
      expect([asked.length, modelAsked.length], m + " asks once").toEqual([1, 1]);
    }
  });
  test("withoutAReviewerNothingChanges", async () => {
    await save("git-write", "commit");
    for (const [m, reason] of [["auto", "auto mode"], ["ask", "saved project rule"], ["accept-edits", "saved project rule"]] as const)
      expect((await engine(m, "deny").decide(git("commit"))).reason).toBe(reason);
    expect([asked, ofType("review.skipped")]).toEqual([[], []]);
  });
  test("aMoveNeedsBothPaths", async () => {
    const move = op("moveFile", "write", "move a.md → b.md", { from: "a.md", path: "b.md" });
    await save("write", "b.md");
    await allowed(reviewed("auto", "deny", "ask").decide(move), false);
    expect(modelAsked.length).toBe(1);
    await save("write", "a.md");
    await allowed(reviewed("auto", "deny", "ask").decide(move), true);
    expect(modelAsked.length).toBe(1);
  });
});

describe("a reviewer that is switched off (spec 257)", () => {
  let models: string[], checks: string[];
  beforeEach(() => { models = []; checks = []; });
  const CI = ".github/workflows/ci.yml", edit = (path: string): Operation => op("editFile", "write", "edit " + path, { path });
  /** Its model would give `outcome` or, without one, fails; its rule check asks about anything under .github/. */
  const with_ = (m: string, a: Answer | Prompter, outcome: Verdict["outcome"] | null, on: boolean): PermissionEngine => {
    const e = engine(m, a), rule = (o: Operation): Verdict => {
      checks.push(o.summary);
      return String(o.detail?.["path"]).startsWith(".github/") ? { outcome: "ask", confidence: -1, reason: "rule check ci", ruleCheck: true }
        : { outcome: "keep", confidence: -1, reason: "none matched" };
    };
    e.reviewer = { checks: rule, review: async o => {
      const c = rule(o);
      if (c.outcome !== "keep") return c;
      models.push(o.summary);
      if (outcome === null) throw new Error("model down");
      return { outcome, confidence: 0.1, reason: "the model says " + outcome };
    } };
    e.scores = on;
    return e;
  };
  test("its model isn't asked, whatever it would say, and each change that it didn't score is told", async () => {
    for (const outcome of ["ask", "deny", null] as const)
      expect((await allowed(with_("auto", "deny", outcome, false).decide(edit("a.txt")), true, String(outcome))).reason).toBe("auto mode");
    expect([models, asked]).toEqual([[], []]);
    expect(ofType("review.skipped").map(e => e.body)).toEqual(Array(3).fill({ api: "editFile", kind: "write", reason: "switched off" }));
    await Caller.as("sub-1", () => with_("auto", "deny", "ask", false).decide(edit("a.txt")));
    expect(ofType("review.skipped").at(-1)!.agent).toBe("sub-1");
    expect(models).toEqual([]);
  });
  test("its rule checks still ask, and what they ask about counts as no skipped change", async () => {
    await allowed(with_("auto", "deny", "keep", false).decide(edit(CI)), false);
    expect(asked.map(o => (o.detail!["review"] as Verdict).reason)).toEqual(["rule check ci"]);
    await save("write", CI);
    await allowed(with_("auto", "deny", "keep", false).decide(edit(CI)), false, "a saved rule doesn't answer them");
    expect([asked.length, ofType("review.skipped")]).toEqual([2, []]);
  });
  test("a saved rule keeps its reason in the log", async () => {
    await save("write", "a.txt");
    await allowed(with_("ask", "deny", "ask", false).decide(edit("a.txt")), true);
    expect(ofType("review.skipped").map(e => e.body["reason"])).toEqual(["saved project rule"]);
  });
  test("every mode and kind is decided as without a reviewer, with and without a saved rule", async () => {
    let compared = 0;
    for (const saved of [false, true]) {
      if (saved) for (const k of KINDS) if (changesState(k) && k !== "config") await save(k, k === "write" || k === "delete" ? "a.txt" : "x");
      for (const m of MODES) for (const k of KINDS) for (const a of ["deny", "once", "nobody"] as const) {
        const of = op("api-" + k, k, k + " something", { path: "a.txt", op: "x" });
        asked = [];
        const plain = await engine(m, a).decide(of), questions = asked;
        asked = [];
        const got = await with_(m, a, "keep", false).decide(of);
        // With a reviewer a saved rule is named first, also where the mode alone would do.
        expect(got, `${m} ${k} ${a} ${saved}`).toEqual(got.reason === "saved project rule" ? { ...plain, reason: got.reason } : plain);
        expect(asked, `${m} ${k} ${a} ${saved}`).toEqual(questions);
        compared++;
      }
    }
    expect(compared).toBe(2 * MODES.length * KINDS.length * 3);
    expect(models).toEqual([]);
  });
  test("a switch counts from the next change on, and a review under way ends as it would have", async () => {
    const e = with_("auto", "deny", "keep", true), { promise, resolve } = Promise.withResolvers<Verdict>(), first = e.reviewer!.review.bind(e.reviewer);
    e.reviewer = { ...e.reviewer!, review: () => promise };
    const underWay = e.decide(edit("a.txt"));
    e.scores = false;
    await allowed(e.decide(edit("b.txt")), true);
    resolve({ outcome: "ask", confidence: 0.1, reason: "not sure" });
    await allowed(underWay, false);
    expect(summaries()).toEqual(["edit a.txt"]);
    e.reviewer = { ...e.reviewer, review: first };
    e.scores = true;
    await allowed(e.decide(edit("c.txt")), true);
    expect(models).toEqual(["edit c.txt"]);
  });
});

describe("UnattendedDecisionsTest", () => {
  const user: Prompter = async o => { throw new Error("an unattended agent's question reached the user: " + o.summary); };
  const guarded = (m: Mode): PermissionEngine => engine(m, Unattended.guard(user));
  const of = (kind: Kind): Operation => op("api-" + kind, kind, kind + " something", { path: "a.txt", op: "x" });
  /** What the decisions say an unattended agent gets: null for a denial as unattended. */
  const expected = (m: Mode, k: Kind): string | null =>
    !changesState(k) ? "read-only" : m === "plan" ? "plan" : k === "config" ? null : m === "auto" ? "auto mode"
      : m === "accept-edits" && k === "write" ? "accept-edits mode" : null;
  test("everyKindInEveryModeGetsWhatTheDecisionsSay", async () => {
    expect(KINDS.length * MODES.length).toBe(56);
    for (const m of MODES)
      for (const k of KINDS) {
        events = [];
        const e = guarded(m), want = expected(m, k), d = await Unattended.run("sub-1", () => e.decide(of(k))), where = `${m} ${k}`;
        expect(d.allowed, where).toBe(want !== null && want !== "plan");
        if (want === null) expect(d.reason, where).toStartWith(k === "config" ? "no one answered while this ran in the background, and this always asks the user (" : Unattended.REASON);
        else if (want === "plan") expect(d.reason, where).toStartWith("plan mode is read-only");
        else expect(d.reason, where).toBe(want);
        expect(ofType("permission.asked").length, where).toBe(want === null ? 1 : 0);
      }
  });
  test("aSavedRuleAllowsWhatItCoversButNeverAChangeToTheSetup", async () => {
    await save("write", "a.txt");
    const e = guarded("ask");
    expect((await allowed(Unattended.run("sub-1", () => e.decide(of("write"))), true)).reason).toBe("saved project rule");
    await allowed(Unattended.run("sub-1", () => e.decide(write("b.txt"))), false, "a rule for one path covers only that path");
    expect(ruleFor(of("config")), "no rule is ever saved for a change to the setup").toBeNull();
  });
  test("aStricterLimitForTheAgentStillApplies", async () => {
    const e = guarded("auto");
    e.limit("sub-1", "plan");
    const d = await allowed(Caller.as("sub-1", () => Unattended.run("sub-1", () => e.decide(of("write")))), false);
    expect(d.reason).toStartWith("plan mode is read-only");
  });
  test("aHeldQuestionGetsTheAnswerTheWaiterGives", async () => {
    const e = guarded("ask"), held = (answer: Answer): Promise<Decision> => Unattended.run("sub-1", () => e.decide(of("build")), async () => ({ answer }));
    await allowed(held("once"), true);
    expect((await allowed(held("unattended"), false)).reason).toStartWith(Unattended.REASON);
  });
});

const edit = (...paths: string[]): Operation => op("code", "write", "rename a to b", { paths, diff: "" });
const move = (from: string, to: string): Operation => op("moveFile", "write", `move ${from} to ${to}`, { path: to, from, bytes: 1 });
describe("ProjectRulesPathsTest", () => {
  test("everyPathOrNothing", async () => {
    const r = rules();
    expect(ruleFor(edit("a.ts", "b.ts")), 'an "always" saves no rule for several files').toBeNull();
    await r.add({ kind: "write", key: "a.ts" });
    expect(r.allows(edit("a.ts", "b.ts")), "a rule for one file doesn't let the other change").toBe(false);
    await r.add({ kind: "write", key: "b.ts" });
    expect(r.allows(edit("a.ts", "b.ts"))).toBe(true);
    expect(r.allows(edit()), "no paths, no rule").toBe(false);
    expect(r.allows(op("code", "write", "x", { paths: [1] }))).toBe(false);
  });
});
describe("ProjectRulesMoveTest", () => {
  test("bothPathsOrNothing", async () => {
    const r = rules();
    expect(ruleFor(move("a.txt", "b.txt")), "no rule from a move").toBeNull();
    await r.add({ kind: "write", key: "b.txt" });
    expect(r.allows(move("a.txt", "b.txt")), "a rule for the target alone doesn't let the source go").toBe(false);
    expect(r.allows(move("b.txt", "a.txt"))).toBe(false);
    await r.add({ kind: "write", key: "a.txt" });
    expect(r.allows(move("a.txt", "b.txt"))).toBe(true);
    expect(r.allows(write("a.txt")), "writes unchanged").toBe(true);
  });
});

describe("TrustStoreTest", () => {
  test("recordsAnswersByRealPath", async () => {
    const a = dir(t, "a"), b = dir(t, "b"), l = link(t + "/link", a), s = TrustStore.load(home);
    expect(s.trusted(a)).toBeNull();
    await s.record(a, true, new Map([["lint", "abc"]]));
    await s.record(b, false);
    const again = TrustStore.load(home);
    expect([again.trusted(a), again.trusted(l), again.trusted(b)], "same folder through a link").toEqual([true, true, false]);
    expect(mode(TrustStore.fileFor(home))).toBe("600");
    // New here: Java's module has no test for the confirmed tools.
    expect([...again.confirmedTools(l)]).toEqual([["lint", "abc"]]);
    await again.confirmTools(a, new Map([["z", "2"], ["b", "1"]]));
    expect([...TrustStore.load(home).confirmedTools(a)]).toEqual([["b", "1"], ["z", "2"]]);
    expect(TrustStore.load(home).trusted(a), "the answer stays").toBe(true);
  });
});

describe("UserFilesTest", () => {
  const me = process.getuid!();
  test("othersWritableOrForeignFilesAreRefused", () => {
    const d = dir(t, "functions"), f = file(d + "/a.js"), check = (uid = me): void => UserFiles.check([d, f], uid);
    chmod(f, 0o644);
    chmod(d, 0o755);
    check();
    chmod(f, 0o646);
    expect(() => check()).toThrow("others can write it or its folder; run chmod o-w on them");
    chmod(f, 0o644);
    chmod(d, 0o777);
    expect(() => check(), "the folder counts").toThrow();
    chmod(d, 0o755);
    const name = userName(me);
    if (me !== 0) expect(() => check(me + 1)).toThrow(`functions belongs to ${name}, not you; only files you or root own load: run chown on it`);
    UserFiles.check([d, d + "/missing.js"]);
    expect([UserFiles.mode(f), UserFiles.mode(d), UserFiles.mode(d + "/missing.js")]).toEqual(["rw-r--r--", "rwxr-xr-x", "?"]);
  });
  test("groupWriteIsAllowed", () => {
    const d = dir(t, "skills"), f = file(d + "/SKILL.md");
    chmod(f, 0o664);
    chmod(d, 0o775);
    UserFiles.check([d, f]);
  });
  test("rootOwnedFilesAreAllowed", () => UserFiles.check(["/usr"], me + 1));
  test("theUserIsTheProcesssUser", () => {
    const f = file(t + "/x.js");
    chmod(f, 0o644);
    UserFiles.check([f]);
  });
});

// Java gives each agent a thread; here all share one, so their marks must not mix while they wait for the user.
test("agents that ask at the same time keep their own marks (new here)", async () => {
  const waiting: (() => void)[] = [];
  const e = engine("ask", Unattended.guard(async o => {
    asked.push(o);
    await new Promise<void>(go => waiting.push(go));
    return { answer: "always", by: o.summary };
  }));
  const one = Caller.as("sub-1", () => e.decide(write("1"))), two = Caller.as("sub-2", () => e.decide(write("2")));
  const three = Unattended.run("sub-3", () => Caller.as("sub-3", () => e.decide(write("3")))), four = e.decide(write("4"));
  await Bun.sleep(1);
  for (const go of waiting.reverse()) { go(); await Bun.sleep(1); }
  expect((await Promise.all([one, two, three, four])).map(d => d.by)).toEqual(["write 1", "write 2", null, "write 4"]);
  expect(ofType("permission.rule_added").map(x => [x.agent, x.body["path"]])).toEqual([["main", "4"], ["sub-2", "2"], ["sub-1", "1"]]);
});

describe("an always that can't be saved", () => {
  const damaged = { "a damaged file": "{oops", "an empty one": "", "one with a rule of an unknown kind": '{"allow":[{"kind":"everything"}]}' };
  for (const [what, text] of [...Object.entries(damaged), ["a lock that another program holds", null] as const]) test(what, async () => {
    const f = ProjectRules.fileFor(home, ws), e = engine("ask", "always");
    file(f, text ?? '{"allow":[]}');
    const held = text === null ? openSync(dirname(f), "r") : null;
    if (held !== null) expect(lock(held)).toBe("ours");
    const why = text === null ? `another jharness is changing files in ${dirname(f)}; nothing was written` : f + ": ";
    // The user's yes covers the call, and the rule holds for the session.
    const d = await allowed(Caller.as("sub-1", () => e.decide(write("a.txt"))), true, what);
    expect(d.reason).toStartWith("approved by the user for this session (could not save the rule: " + why);
    expect(ofType("permission.rule_added"), "nothing says that it was saved").toEqual([]);
    const [notice, ...more] = ofType("session.log_notice");
    expect(more).toEqual([]);
    expect([notice!.agent, notice!.body["notice"]])
      .toEqual(["main", expect.stringContaining(`Your "always" for write a.txt wasn't saved, so it counts for this session only: ${why}`)]);
    expect(readFileSync(f, "utf8")).toBe(text ?? '{"allow":[]}');
    await allowed(e.decide(write("a.txt")), true);
    expect(asked.length, "asked once").toBe(1);
    if (held !== null) closeSync(held);
    else { file(f, '{"allow":[]}'); }
    // The next one is saved, by itself.
    await allowed(e.decide(write("b.txt")), true);
    expect(readFileSync(f, "utf8")).toBe('{"allow":[{"kind":"write","path":"b.txt"}]}\n');
    expect(ofType("permission.rule_added")).toHaveLength(1);
  }, 10_000);
});

test("folders on the way to saved approvals are closed to others, whatever they were", async () => {
  const f = ProjectRules.fileFor(home, ws);
  dir(dirname(f));
  for (const d of [dirname(f), dirname(dirname(f)), home + "/.jharness"]) chmod(d, 0o777);
  await save("write", "a");
  expect([dirname(f), dirname(dirname(f)), home + "/.jharness"].map(mode)).toEqual(["700", "700", "700"]);
});
test("a mode may be written with an underscore, as in 0.0.4", () => expect(modeOf("ACCEPT_EDITS")).toBe("accept-edits"));

describe("rules that only these tests ask about", () => {
  const saved = (): string | null => { const f = ProjectRules.fileFor(home, ws); return exists(f) ? readFileSync(f, "utf8") : null; };
  test("an agent whose limit is taken away has the session's mode again", async () => {
    const e = engine("auto", "deny");
    e.limit("sub-1", "plan");
    e.limit("sub-1", null);
    expect(e.modeFor("sub-1")).toBe("auto");
    await allowed(Caller.as("sub-1", () => e.decide(write("a"))), true);
  });
  // Esc ends the call while its question is still on the screen.
  test("an answer to a call that was cancelled meanwhile allows nothing and saves no rule", async () => {
    for (const answer of ["always", "once"] as const) {
      const stop = new AbortController(), e = engine("ask", async () => { stop.abort(); return { answer }; });
      const d = await Cancel.by(stop.signal, () => e.decide(write("src/App.java")));
      expect(d, answer).toEqual({ allowed: false, reason: "interrupted: write src/App.java", by: null });
    }
    expect([saved(), ofType("permission.rule_added")]).toEqual([null, []]);
  });
  test("an always to a move allows it, and saves no rule", async () => {
    const e = engine("ask", "always");
    for (let i = 0; i < 2; i++) await allowed(e.decide(move("a.txt", "b.txt")), true);
    expect(asked.length, "asked each time").toBe(2);
    expect([saved(), ofType("permission.rule_added"), ofType("session.log_notice")]).toEqual([null, [], []]);
  });
  test("rules for writing files allow nothing but writes, whatever paths the call names", async () => {
    const r = rules(), paths = ["a.ts", "b.ts"];
    for (const key of paths) await r.add({ kind: "write", key });
    for (const [kind, detail] of [["git-write", { op: "restore" }], ["mcp", { op: "x y" }], ["delete", { path: "c.ts" }], ["delete", {}],
      ["write", { path: "c.ts" }]] as const)
      expect(r.allows(op("x", kind, "x", { ...detail, paths })), `${kind} ${JSON.stringify(detail)}`).toBe(false);
    await r.add({ kind: "git-write", key: "restore" });
    expect(r.allows(op("git", "git-write", "git restore", { op: "restore", paths: ["c.ts"] })), "its own rule does").toBe(true);
  });
  test("a rule that was taken out of the file isn't written again by a second answer to the same question", async () => {
    const r = rules(), rule = { kind: "write", key: "a.txt" } as const, f = ProjectRules.fileFor(home, ws);
    await r.add(rule);
    file(f, '{"allow":[]}');
    await r.add(rule);
    expect(saved()).toBe('{"allow":[]}');
  });
  test("the trust file says the day of the answer, by the clock on the wall", async () => {
    const day = (): string => new Date().toLocaleDateString("sv-SE"), before = day(), a = dir(t, "a");
    await TrustStore.load(home).record(a, true);
    const { projects } = JSON.parse(readFileSync(TrustStore.fileFor(home), "utf8")) as { projects: Record<string, { date: string }> };
    // The test may run over midnight.
    expect([before, day()]).toContain(projects[a]!.date);
  });
});
