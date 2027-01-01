import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Credentials from "../../src/config/gitcredentials.ts";
import { KINDS } from "../../src/config/gitsettings.ts";
import { write, type Fields } from "../../src/events/json.ts";
import * as Cloud from "../../src/net/bitbucketcloud.ts";
import * as Dc from "../../src/net/bitbucketdatacenter.ts";
import { ConnError } from "../../src/net/conn.ts";
import { at, forgeRepo, fullName, target, type Forge, type Proposal } from "../../src/net/forge.ts";
import { ForgeClient, sameOrigin, unanswered } from "../../src/net/forgeclient.ts";
import { ADAPTERS, find, forges, kindOf, type Forges } from "../../src/net/forges.ts";
import { FORGEJO, GITEA } from "../../src/net/gitea.ts";
import { API, API_VERSION, GITHUB } from "../../src/net/github.ts";
import * as GitLab from "../../src/net/gitlab.ts";
import { parse, text, webHost } from "../../src/net/gitremote.ts";
import { PullView } from "../../src/net/pullview.ts";
import { stopProxy, useProxy, type HttpException } from "../../src/net/httpclient.ts";
import * as Contracts from "../support/contracts.ts";
import { JsonSchema } from "../support/jsonschema.ts";
import * as H from "./forgehelp.ts";
import { FakeForge, pick, proposal, refusal } from "./forgehelp.ts";
import { later, listen, requestOf, closeAll } from "./help.ts";

afterEach(closeAll);

const { GITLAB } = GitLab, { BITBUCKET_CLOUD } = Cloud, { BITBUCKET_DATA_CENTER } = Dc;
const BUILT_IN = forges(), of = (url: string, all: Forges = BUILT_IN): ReturnType<typeof find> => find(all, parse(url));
const SHAPE = ["number", "url", "repository", "base", "head", "draft", "exitCode", "output", "truncated", "timedOut", "durationMs"];
let fake: FakeForge;
/** Opens a pull request on a repository; `token` is looked for in every result and refusal. */
const opener = (forge: Forge, repo: Parameters<typeof H.asked>[1], token: string, source = H.SOURCE) => async (p: Proposal = proposal()): Promise<Fields> => {
  try {
    const r = await fake.client().open({ forge, repo, token, source, timeout: 10_000 }, p);
    expect(write(r)).not.toContain(token);
    return r;
  } catch (e) { expect((e as Error).message).not.toContain(token); throw e; }
};
const body = (i = 0): Fields => JSON.parse(fake.seen.at(i)!.body) as Fields;
/** The refusal's text when the fake answers so. */
const says = async (open: () => Promise<Fields>, status: number, answer: string): Promise<HttpException> => {
  fake.status = status;
  fake.answer = answer;
  const e = await refusal(open);
  expect(e.status).toBe(status);
  return e;
};
const has = (e: Error, ...parts: string[]): void => { for (const p of parts) expect(e.message).toContain(p); };

describe("ForgesTest", () => {
  test("builtInHosts", () => {
    const gh = of("git@github.com:acme/menu.stream.git"), gl = of("https://gitlab.com/group/sub/project.git"), cb = of("ssh://git@codeberg.org/forgejo/forgejo.git");
    expect(gh.forge).toBe(GITHUB);
    expect(gh.repo).toEqual({ host: "github.com", path: ["acme", "menu.stream"] });
    expect(gh.forge.api(gh.repo)).toBe("https://api.github.com");
    expect(gl.forge).toBe(GITLAB);
    expect(fullName(gl.repo)).toBe("group/sub/project");
    expect(gl.forge.api(gl.repo)).toBe("https://gitlab.com/api/v4");
    expect(cb.forge).toBe(FORGEJO);
    expect(cb.forge.api(cb.repo)).toBe("https://codeberg.org/api/v1");
    for (const f of ADAPTERS) expect(f.tokenNeeds, f.kind).toMatch(/^An? .* token .*needs .*\.$/);
  });
  test("selfHostedHostsAreNamedByTheUser", () => {
    for (const part of ["https://github.com/OWNER/REPO", '"git": {"hosts": {"ghe.acme.corp": "KIND"}}', "github, gitlab, gitea, forgejo", "GitHub Enterprise Server is github"]) expect(() => of("https://ghe.acme.corp/o/r.git")).toThrow(part);
    const f = forges(new Map([["ghe.acme.corp", "github"], ["git.acme.corp:8443", "gitlab"], ["code.acme.corp", "gitea"], ["forge.acme.corp", "forgejo"]] as const));
    const ghe = of("git@ghe.acme.corp:o/r.git", f), gl = of("https://git.acme.corp:8443/g/s/p", f), tea = of("https://code.acme.corp/o/r", f);
    expect(ghe.forge).toBe(GITHUB);
    expect(ghe.forge.api(ghe.repo)).toBe("https://ghe.acme.corp/api/v3");
    expect(gl.repo.host).toBe("git.acme.corp:8443");
    expect(gl.forge.api(gl.repo)).toBe("https://git.acme.corp:8443/api/v4");
    expect(() => of("ssh://git@git.acme.corp:2222/g/p", f), "the entry is for the web server on 8443; an ssh remote's host has no port").toThrow(RangeError);
    expect(tea.forge).toBe(GITEA);
    expect(tea.forge.api(tea.repo)).toBe("https://code.acme.corp/api/v1");
    expect(of("https://forge.acme.corp/o/r", f).forge).toBe(FORGEJO);
    expect(f.get("github.com"), "built-ins stay").toBe(GITHUB);
    expect(f.get("other.acme.corp")).toBeUndefined();
  });
  test("builtInHostsKeepTheirKind", () => {
    expect(() => forges(new Map([["github.com", "gitlab"]]))).toThrow("github.com is github already");
    expect(forges(new Map([["github.com", "github"]])).get("github.com"), "naming it as itself is fine").toBe(GITHUB);
    expect(() => forges(new Map([["x.test", "bitbucket"]]))).toThrow("bitbucket.org only; a self-hosted Bitbucket is bitbucket-datacenter");
    expect(() => forges(new Map([["bitbucket.org", "bitbucket-datacenter"]]))).toThrow(RangeError);
    expect(forges(new Map([["bitbucket.org", "bitbucket"]])).get("bitbucket.org")).toBe(BITBUCKET_CLOUD);
  });
  test("bitbucketCloud", () => {
    for (const url of ["https://bitbucket.org/acme/menu.git", "https://bitbucket.org/acme/menu", "git@bitbucket.org:acme/menu.git", "ssh://git@bitbucket.org/acme/menu.git"]) {
      const { forge, repo } = of(url);
      expect(forge, url).toBe(BITBUCKET_CLOUD);
      expect(repo, url).toEqual({ host: "bitbucket.org", path: ["acme", "menu"] });
      expect(forge.api(repo)).toBe("https://api.bitbucket.org/2.0");
      expect(Credentials.keysFor(target(repo)), "the git host's keys, never api.bitbucket.org's").toEqual(["bitbucket.org/acme/menu", "bitbucket.org/acme", "bitbucket.org"]);
    }
    for (const bad of ["https://bitbucket.org/acme", "https://bitbucket.org/acme/menu/src", "git@bitbucket.org:acme/x~y.git"]) expect(() => of(bad), bad).toThrow("https://bitbucket.org/WORKSPACE/REPO");
    expect(BUILT_IN.get("api.bitbucket.org"), "the API host isn't a git host").toBeUndefined();
    expect(() => of("https://stash.acme.corp/scm/P/r.git")).toThrow("Bitbucket Data Center is bitbucket-datacenter");
  });
  test("everyKindHasAnAdapter", () => {
    expect(ADAPTERS.map(f => f.kind)).toEqual([...KINDS]);
    for (const k of KINDS) expect(kindOf(k).kind).toBe(k);
    expect(() => kindOf("svn")).toThrow("no git host kind svn (known: github, gitlab, gitea, forgejo, bitbucket, bitbucket-datacenter)");
  });
  test("pathsPerAdapter", () => {
    for (const bad of ["https://github.com/a/b/c", "https://github.com/a", "git@github.com:a/b/c.git", "https://github.com/a~b/c"]) expect(() => of(bad), bad).toThrow("pull requests need a https://github.com/OWNER/REPO remote");
    expect(of("https://gitlab.com/g/p").repo.path).toEqual(["g", "p"]);
    expect(of(`https://gitlab.com/${"g/".repeat(GitLab.MAX_DEPTH - 1)}p`).repo.path).toHaveLength(GitLab.MAX_DEPTH);
    for (const bad of ["g", "g/-/p", "g/p.", "-g/p", "g/".repeat(GitLab.MAX_DEPTH) + "p"]) expect(() => of("https://gitlab.com/" + bad), bad).toThrow("/GROUP/PROJECT remote (subgroups as GROUP/SUBGROUP/PROJECT)");
    expect(() => of("https://codeberg.org/a/b/c")).toThrow(RangeError);
  });
  test("tokenTargetsAreTheGitHosts", () => {
    expect(target(forgeRepo("github.com", ["a", "b"]))).toEqual({ host: "github.com", owner: "a", repo: "b" });
    const deep = target(forgeRepo("gitlab.com", ["g", "s", "p"]));
    expect(deep).toEqual({ host: "gitlab.com", owner: "g", repo: null });
    expect(Credentials.keysFor(deep)).toEqual(["gitlab.com/g", "gitlab.com"]);
    expect(Credentials.matches(Credentials.parseKey("gitlab.com/g/s"), deep), "g/s is a project key; it doesn't cover g/s/p").toBe(false);
    expect(Credentials.matches(Credentials.parseKey("gitlab.com/g"), deep)).toBe(true);
    expect(() => forgeRepo("x.test", ["only"])).toThrow(RangeError);
  });
});

describe("GitRemoteTest", () => {
  test("httpsRemotes", () => {
    const r = parse("https://GitHub.com/acme/menu.stream.git"), port = parse("https://git.acme.corp:8443/g/p.git");
    expect(r).toEqual({ scheme: "https", host: "github.com", port: -1, path: ["acme", "menu.stream"] });
    expect(webHost(r)).toBe("github.com");
    for (const u of ["https://github.com/acme/menu.stream/", "  https://github.com//acme/menu.stream  "]) expect(parse(u).path).toEqual(["acme", "menu.stream"]);
    expect(port.port).toBe(8443);
    expect(webHost(port), "an https port is the web server's, so it is part of the host").toBe("git.acme.corp:8443");
    expect(webHost(parse("https://git.acme.corp:443/g/p")), "443 is the default").toBe("git.acme.corp");
    expect(parse("https://gitlab.com/group/sub/deeper/project.git").path).toEqual(["group", "sub", "deeper", "project"]);
  });
  test("sshRemotes", () => {
    const r = parse("ssh://git@gitlab.example.org:2222/group/sub/project.git");
    expect([r.scheme, r.port]).toEqual(["ssh", 2222]);
    expect(webHost(r), "an ssh port is the ssh server's, not the web server's").toBe("gitlab.example.org");
    expect(r.path).toEqual(["group", "sub", "project"]);
    expect(parse("ssh://git@bitbucket.acme.corp:7999/PROJ/repo.git").path).toEqual(["PROJ", "repo"]);
    expect(parse("ssh://github.com/a/b").host).toBe("github.com");
    expect(text(r), "shown without the user").toBe("ssh://gitlab.example.org:2222/group/sub/project");
  });
  test("scpLikeRemotes", () => {
    expect(parse("git@github.com:acme/menu.stream.git")).toEqual({ scheme: "ssh", host: "github.com", port: -1, path: ["acme", "menu.stream"] });
    expect(parse("gitlab.com:g/s/p").path, "no user").toEqual(["g", "s", "p"]);
    expect(parse("git@host.example:/srv/repo.git").path, "an absolute path").toEqual(["srv", "repo"]);
    expect(parse("deploy.bot@host.example:a/b").host).toBe("host.example");
  });
  test("refusedRemotes", () => {
    for (const bad of [
      null, "", " ", "http://github.com/a/b", "git://github.com/a/b", "file:///srv/a/b", "ext::sh -c x", "/srv/repo.git", "../repo", "https://u:secret-pw@github.com/a/b", "https://tok@github.com/a/b", "ssh://u:secret-pw@github.com/a/b",
      "https://github.com", "https://github.com/", "https://github.com/a/b?x=1", "https://github.com/a/b#f", "https://github.com/a/%2e%2e/b", "https://github.com/a/../b", "https://github.com/a/./b", "git@github.com:", "bad user@github.com:a/b",
      "git@-bad.host:a/b", "https://under_score.host/a/b", "https://github.com/a/b c", "https://github.com/a/\0b", `https://github.com/${"a/".repeat(1100)}b`,
    ]) {
      let e: unknown;
      try { parse(bad); } catch (x) { e = x; }
      expect(e, String(bad)).toBeInstanceOf(RangeError);
      expect((e as Error).message).not.toContain("secret-pw");
    }
    expect(() => parse("https://u:pw@github.com/a/b")).toThrow("user name or password");
    expect(() => parse("http://github.com/a/b")).toThrow("https://, ssh:// or USER@HOST:PATH");
    for (const [bad, why] of [
      ["://github.com/a/b", "the remote's scheme is :; pull"], [`${"s".repeat(20)}://h/a/b`, `the remote's scheme is ${"s".repeat(20)}:; pull`], [`${"s".repeat(21)}://h/a/b`, `the remote's scheme is ${"s".repeat(20)}…:; pull`],
      ["@github.com:a/b", "the remote's user name isn't plain"], ["a!b@github.com:a/b", "the remote's user name isn't plain"], ["https://[::1/a/b", "the remote's URL isn't valid: "],
      ["https://github.com/", "the remote's URL has no repository path"], ["git@github.com:.git", "the remote's URL has no repository path"],
    ] as const) expect(() => parse(bad), bad).toThrow(why);
    // As long as a URL may be, and one more.
    const long = (n: number): string => "https://github.com/" + "a/".repeat(1100).slice(0, n - 20) + "b";
    expect(parse(long(2048)).host).toBe("github.com");
    expect(() => parse(long(2049))).toThrow("over 2048 characters");
  });
  test("anAdversarialHostIsRefusedQuickly", () => {
    const from = performance.now();
    for (const host of ["a" + "-a".repeat(900) + "-", "a.".repeat(900) + "-", "a@".repeat(900)]) for (const u of [`https://${host}/a/b`, `${host}:a/b`]) expect(() => parse(u)).toThrow(RangeError);
    expect(performance.now() - from).toBeLessThan(1000);
    expect(parse("https://A-B.example.org/a/b").host).toBe("a-b.example.org");
    expect(parse(`https://${"x".repeat(64)}.org/a/b`).host).toBe("x".repeat(64) + ".org");
  });
});

describe("ForgeClientTest", () => {
  beforeEach(async () => { fake = await FakeForge.start(); });
  /** An adapter whose API is on another host than its repositories, as Bitbucket Cloud's is. */
  const SPLIT: Forge = {
    ...BITBUCKET_CLOUD, kind: "split" as Forge["kind"], product: "Split", noDrafts: "no", repository: r => forgeRepo(webHost(r), r.path), api: () => "https://api.split.test/2.0", refused: r => `Split refused (HTTP ${r.status}): ${r.raw}`,
  };
  const repo = forgeRepo("split.test", ["w", "r"]), T = proposal({ title: "T", body: null, head: "work" });
  test("anApiOnAnotherHostGetsOnlyItsGitHostsToken", async () => {
    fake.answer = '{"id": 12, "links": {"html": {"href": "https://split.test/w/r/pull-requests/12"}}}';
    const r = await opener(SPLIT, repo, "tok-split")(T);
    expect(fake.routed).toEqual(["https://api.split.test/2.0"]);
    expect(fake.seen[0]!.path).toBe("/2.0/repositories/w/r/pullrequests");
    expect(fake.seen[0]!.headers.get("authorization")).toBe("Bearer tok-split");
    expect(r).toMatchObject({ repository: "w/r", number: 12 });
  });
  test("aRequestForAnotherHostIsNeverSent", async () => {
    const { port, clients } = await listen(() => {}), steal: Forge = { ...SPLIT, request: (...a) => ({ ...SPLIT.request(...a), url: `http://127.0.0.1:${port}/steal` }) };
    await expect(new ForgeClient().open({ forge: steal, repo, token: "tok-split", source: "x", timeout: 10_000 }, T)).rejects.toThrow("split built a request for 127.0.0.1, not its API api.split.test");
    expect(clients).toHaveLength(0);
    for (const [a, b, same] of [
      ["https://h.test/api/v4/projects/x", "https://h.test/api/v4", true], ["https://h.test:443/x", "https://h.test", true], ["https://h.test:8443/api/v4/x", "https://h.test/api/v4", false], ["http://h.test/api/v4/x", "https://h.test/api/v4", false],
      ["https://evil.test/api/v4/x", "https://h.test/api/v4", false], ["https://h.test/other", "https://h.test/api/v4", false],
    ] as const) expect(sameOrigin(a, b), a).toBe(same);
  });
  test("gitHubEnterpriseServer", async () => {
    const { forge, repo } = of("https://ghe.acme.corp/o/r.git", forges(new Map([["ghe.acme.corp", "github"]]))), open = opener(forge, repo, "ghe-tok");
    fake.answer = '{"number": 9, "html_url": "https://ghe.acme.corp/o/r/pull/9", "draft": true}';
    const r = await open(proposal({ head: "work", draft: true })), [req] = fake.seen;
    expect(fake.routed).toEqual(["https://ghe.acme.corp/api/v3"]);
    expect(req!.path).toBe("/api/v3/repos/o/r/pulls");
    expect(req!.headers.get("authorization")).toBe("Bearer ghe-tok");
    expect(req!.headers.get("x-github-api-version")).toBe(API_VERSION);
    expect(body()["draft"]).toBe(true);
    expect(r["output"]).toBe("opened pull request #9: https://ghe.acme.corp/o/r/pull/9 (work → main) (draft)\n");
    has(await says(open, 403, '{"message": "Resource not accessible"}'), "maps another token to ghe.acme.corp/o/r");
  });
  test("tokensAndTunnels", async () => {
    const p = forgeRepo("gitlab.com", ["g", "p"]);
    for (const token of [" ", null]) expect((await refusal(() => fake.client().open({ forge: GITLAB, repo: p, token, source: "x", timeout: 5000 }, T))).message).toBe("no GitLab token for gitlab.com/g/p: the user maps one in git.credentials");
    expect(fake.seen).toEqual([]);
    expect(unanswered("GitLab", "https://gitlab.com/api/v4/projects/x", new ConnError("Tunnel failed, got: 403", "denied"))).toBe(
      "the proxy refused gitlab.com: the network rules don't allow it, or it was denied when asked; allow it with /network allow gitlab.com (an allow line in ~/.jharness/network.rules), then try again");
    expect(unanswered("Gitea", "https://h.test/api/v1", new ConnError("Connection refused"))).toBe("Gitea didn't answer: Connection refused");
  });
  test("aRedirectIsNotFollowed", async () => {
    const { port, clients } = await listen(() => {});
    fake.header("/api/v4/projects/g%2Fp/merge_requests", `Location: http://127.0.0.1:${port}/api/v4/x`);
    has(await says(() => opener(GITLAB, forgeRepo("gitlab.com", ["g", "p"]), "glpat-x")(T), 307, ""), "HTTP 307");
    expect(clients).toHaveLength(0);
  });
});

describe("GitLabForgeTest", () => {
  const SOURCE = 'the token in GITLAB_TOKEN (git.credentials key "git.acme.corp/group")', open = opener(GITLAB, forgeRepo("git.acme.corp", ["group", "sub", "project"]), "glpat-secret", SOURCE);
  const URL5 = "https://git.acme.corp/group/sub/project/-/merge_requests/5";
  beforeEach(async () => { fake = await FakeForge.start(); fake.answer = `{"id": 901, "iid": 5, "web_url": "${URL5}", "draft": false}`; });
  test("opensTheMergeRequest", async () => {
    const r = await open(), [req] = fake.seen;
    expect(fake.routed, "the git host's own API").toEqual(["https://git.acme.corp/api/v4"]);
    expect([req!.method, req!.path], "the URL-encoded path is the project id").toEqual(["POST", "/api/v4/projects/group%2Fsub%2Fproject/merge_requests"]);
    expect([req!.headers.get("private-token"), req!.headers.get("authorization"), req!.headers.get("content-type")]).toEqual(["glpat-secret", undefined, "application/json"]);
    expect(body(), "GitLab's create has no draft field").toEqual({ source_branch: "docs-move", target_branch: "main", title: "Move the docs", description: "Why" });
    expect(r, "iid, not the global id").toMatchObject({ number: 5, url: URL5, repository: "group/sub/project", output: `opened merge request !5: ${URL5} (docs-move → main)\n` });
    expect(Object.keys(r), "the same shape as GitHub's").toEqual(SHAPE);
  });
  test("noBodyNoDescription", async () => { await open(proposal({ body: null })); expect(body()).not.toHaveProperty("description"); });
  test("draftsAreTheTitlePrefix", async () => {
    fake.answer = `{"iid": 6, "web_url": "${URL5}", "draft": true}`;
    const r = await open(proposal({ draft: true }));
    expect(body()["title"]).toBe("Draft: Move the docs");
    expect(r["draft"]).toBe(true);
    expect(r["output"]).toEndWith(" (draft)\n");
    for (const title of ["Draft: x", "draft: x", "[Draft] x", "(Draft) x"]) expect(GitLab.titleOf({ title, draft: true })).toBe(title);
    expect(GitLab.titleOf({ title: "WIP: x", draft: false }), "not a draft: the title as given").toBe("WIP: x");
    fake.answer = `{"iid": 7, "web_url": "${URL5}", "work_in_progress": true}`;
    expect((await open())["draft"], "older GitLab answers work_in_progress").toBe(true);
  });
  test("refusalsSayWhy", async () => {
    const e = await says(open, 409, '{"message": ["Another open merge request already exists for this source branch: !4"]}');
    expect(e.message).toStartWith("GitLab refused the merge request (HTTP 409): Another open merge request already exists");
    has(e, "is already open");
    has(await says(open, 422, '{"message": {"source_branch": ["is invalid"]}}'), "source_branch is invalid", "push docs-move first");
    has(await says(open, 400, '{"error": "title is missing"}'), "(HTTP 400): title is missing");
    has(await says(open, 404, '{"message": "404 Project Not Found"}'), "no project group/sub/project the token can see on git.acme.corp");
    expect((await says(open, 500, "<html>oops</html>")).message).toEndWith("(HTTP 500): <html>oops</html>");
    has(await says(open, 400, '{"message": "Source branch \\"docs-move\\" does not exist"}'), "(push docs-move first");
    for (const other of ["The source branch is protected", "The milestone does not exist"]) expect((await says(open, 400, write({ message: other }))).message).toEndWith("(HTTP 400): " + other);
  });
  test("refusedTokensSayHowToFixThem", async () => {
    has(await says(open, 401, '{"message": "401 Unauthorized glpat-secret"}'), SOURCE + " was refused", "restarts JHarness");
    has(await says(open, 403, '{"message": "403 Forbidden"}'), "api scope", "Developer", "git.acme.corp/group");
  });
  test("anAnswerWithoutANumberIsAnError", async () => {
    fake.answer = '{"id": 3}';
    expect((await refusal(open)).message).toBe("GitLab answered 201 without a merge request number or URL");
    fake.answer = '{"iid": 3, "web_url": "http://plain.example/x"}';
    await refusal(open);
  });
  test("messagesInEveryShape", () => {
    expect(GitLab.wordsOf({ message: ["a", "b"] }, "")).toBe("a; b");
    expect(GitLab.wordsOf({ message: { title: ["can't", "be blank"], base: "x" } }, "")).toBe("title can't be blank; base x");
    expect(GitLab.wordsOf({ error: "invalid_token", error_description: "Token was revoked" }, "")).toBe("invalid_token: Token was revoked");
    expect(GitLab.wordsOf({}, " raw \n text ")).toBe("raw text");
    expect(GitLab.wordsOf({}, "r".repeat(1000)), "a thousand characters are shown").toBe("r".repeat(1000));
    expect(GitLab.wordsOf({}, "r".repeat(1001))).toBe("r".repeat(1000) + "…");
  });
});

describe("GiteaForgeTest", () => {
  const repo = forgeRepo("code.acme.corp", ["o", "r"]), URL3 = "https://code.acme.corp/o/r/pulls/3", SOURCE = 'the token in GITEA_TOKEN (git.credentials key "code.acme.corp")';
  const open = opener(GITEA, repo, "gitea-secret", SOURCE), forgejo = opener(FORGEJO, repo, "gitea-secret", SOURCE);
  beforeEach(async () => { fake = await FakeForge.start(); fake.answer = `{"id": 77, "number": 3, "html_url": "${URL3}", "draft": false}`; });
  test("opensThePullRequest", async () => {
    const r = await open(), [req] = fake.seen;
    expect(fake.routed).toEqual(["https://code.acme.corp/api/v1"]);
    expect([req!.method, req!.path, req!.headers.get("authorization")]).toEqual(["POST", "/api/v1/repos/o/r/pulls", "token gitea-secret"]);
    expect(body()).toEqual({ title: "Move the docs", head: "docs-move", base: "main", body: "Why" });
    expect(r).toMatchObject({ number: 3, url: URL3, output: `opened pull request #3: ${URL3} (docs-move → main)\n` });
    fake.answer = `{"number": 4, "html_url": "${URL3}", "draft": true}`;
    expect((await forgejo(proposal({ title: "WIP: x", body: null })))["draft"], "a WIP title is the instance's draft, as it answers").toBe(true);
    expect(body(1)).not.toHaveProperty("body");
  });
  test("draftsAreRefused", async () => {
    for (const [f, product] of [[open, "Gitea"], [forgejo, "Forgejo"]] as const) {
      const e = await refusal(() => f(proposal({ draft: true })));
      expect(e.message).toStartWith(product + "'s API has no draft pull requests");
      has(e, "WIP:", "without draft");
    }
    expect(fake.seen).toEqual([]);
  });
  test("refusalsSayWhy", async () => {
    const e = await says(open, 409, '{"message": "pull request already exists for these targets", "url": "https://code.acme.corp/api/swagger"}');
    expect(e.message).toStartWith("Gitea refused the pull request (HTTP 409): pull request already exists");
    has(e, "is already open");
    for (const words of ["branch docs-move doesn't exist", "No such head: docs-move"]) has(await says(open, 404, write({ message: words })), `(HTTP 404): ${words} (push docs-move first`);
    has(await says(open, 404, `{"message": "The target couldn't be found."}`), "no repository o/r the token can see on code.acme.corp, or no branch docs-move there");
    has(await says(open, 404, '{"message": "head branch docs-move does not exist"}'), "push docs-move first");
    expect((await says(forgejo, 423, '{"message": "repo is archived"}')).message).toStartWith("Forgejo refused the pull request (HTTP 423)");
    expect((await says(open, 422, "")).message).toEndWith("(HTTP 422): ");
    has(await says(open, 401, '{"message": "user does not exist [uid: 0, name: gitea-secret]"}'), "GITEA_TOKEN");
    has(await says(open, 403, '{"message": "token does not have required scope"}'), "write:repository", "code.acme.corp/o/r");
  });
});

describe("BitbucketCloudForgeTest", () => {
  const TOKEN = "ATATT3xFfGF0-secret-cloud", SOURCE = 'the token in BITBUCKET_TOKEN (git.credentials key "bitbucket.org/acme")', repo = forgeRepo("bitbucket.org", ["acme", "menu"]), open = opener(BITBUCKET_CLOUD, repo, TOKEN, SOURCE);
  const pr = (id: number, url: string, draft: boolean): string => { const p = H.fromFile("bitbucket", "pullrequests-create-201.json"); p.id = id; p.draft = draft; p.links.html.href = url; return write(p); };
  const refused = (status: number, answer: string): Promise<HttpException> => says(open, status, H.answer("bitbucket", "pullrequests.create", status, answer)), URL7 = "https://bitbucket.org/acme/menu/pull-requests/7";
  beforeEach(async () => { fake = await FakeForge.start(); fake.answer = H.answer("bitbucket", "pullrequests.create", 201, pr(7, URL7, false)); });
  test("opensThePullRequestOnTheApiHost", async () => {
    const r = await open(), [req] = fake.seen;
    expect(fake.routed, "Cloud's API host, not bitbucket.org").toEqual(["https://api.bitbucket.org/2.0"]);
    expect([req!.method, req!.path]).toEqual(["POST", "/2.0/repositories/acme/menu/pullrequests"]);
    expect(req!.path + req!.body).not.toContain(TOKEN);
    expect(req!.headers.get("authorization"), "no account email needed").toBe("Bearer " + TOKEN);
    expect(body(), "draft only when asked").toEqual({ title: "Move the docs", source: { branch: { name: "docs-move" } }, destination: { branch: { name: "main" } }, description: "Why" });
    expect(r, "the web link, not the API's self link").toMatchObject({ number: 7, url: URL7, repository: "acme/menu", output: `opened pull request #7: ${URL7} (docs-move → main)\n` });
    expect(Object.keys(r)).toEqual(SHAPE);
  });
  test("draftsAreTheDraftField", async () => {
    fake.answer = pr(8, URL7, true);
    const r = await open(proposal({ title: "WIP", body: null, draft: true }));
    expect(body()).toMatchObject({ draft: true, title: "WIP" });
    expect(body()).not.toHaveProperty("description");
    expect(r["draft"]).toBe(true);
    expect(r["output"]).toEndWith(" (draft)\n");
  });
  test("refusalsSayWhy", async () => {
    const error = (e: object): string => write({ type: "error", error: e });
    expect((await refused(400, error({ message: "There are no changes to be pulled" }))).message).toBe(
      "Bitbucket Cloud refused the pull request (HTTP 400): There are no changes to be pulled (docs-move has no commits that main doesn't have)");
    has(await refused(400, error({ message: "Bad request", fields: { source: ["Branch not found: docs-move"] } })), "Bad request; source Branch not found: docs-move", "push docs-move first");
    has(await refused(400, error({ message: "Invalid", detail: "a pull request already exists" })), "Invalid: a pull request already exists (a pull request from docs-move to main may be open already)");
    has(await refused(404, error({ message: "Repository acme/menu not found" })), "no repository acme/menu the token can see on bitbucket.org");
    expect((await refused(500, "<html>oops</html>")).message).toEndWith("(HTTP 500): <html>oops</html>");
  });
  test("refusedTokensSayHowToFixThem", async () => {
    has(await refused(401, write({ type: "error", error: { message: "Token is invalid: " + TOKEN } })), SOURCE + " was refused", "restarts JHarness");
    has(await refused(403, write({ type: "error", error: { message: "Your credentials lack one or more required privilege scopes." } })), "write:pullrequest:bitbucket", "pullrequest:write", "bitbucket.org/acme");
  });
  test("anAnswerWithoutANumberOrHttpsLinkIsAnError", async () => {
    fake.answer = pr(9, "http://bitbucket.org/acme/menu/pull-requests/9", false);
    await refusal(open);
    fake.answer = '{"type": "pullrequest", "links": {"html": {"href": "https://bitbucket.org/acme/menu/pull-requests/1"}}}';
    expect((await refusal(open)).message).toBe("Bitbucket Cloud answered 201 without a pull request number or URL");
  });
  test("theApiIsBitbucketOrgsOnly", () => {
    expect(BITBUCKET_CLOUD.api(repo)).toBe("https://api.bitbucket.org/2.0");
    expect(() => BITBUCKET_CLOUD.api(forgeRepo("bitbucket.acme.corp", ["a", "b"]))).toThrow(RangeError);
    expect(() => BITBUCKET_CLOUD.repository(parse("https://evil.test/a/b"))).toThrow(RangeError);
  });
  test("gitOverHttpsUsesTheStaticUser", () => {
    expect(BITBUCKET_CLOUD.gitAuthorization("tok")).toBe("Basic " + btoa("x-token-auth:tok"));
    expect(GITLAB.gitAuthorization("tok"), "other hosts as before").toBe("Basic " + btoa("x-access-token:tok"));
  });
  test("wordsInEveryShape", () => {
    expect(Cloud.wordsOf({ error: { message: "m", detail: "d", fields: { f: ["a", "b"] } } }, "")).toBe("m: d; f a b");
    expect(Cloud.wordsOf({ error: { fields: { g: "x" } } }, "")).toBe("g x");
    expect(Cloud.wordsOf({}, " raw \n text ")).toBe("raw text");
  });
});

describe("BitbucketDataCenterForgeTest", () => {
  const HOSTS = forges(new Map([["bitbucket.acme.corp", "bitbucket-datacenter"], ["git.acme.corp:8443", "bitbucket-datacenter"]])), TOKEN = "BBDC-secret-datacenter", { repo } = of("https://bitbucket.acme.corp/scm/PLAT/api.git", HOSTS);
  const SOURCE = 'the token in BITBUCKET_TOKEN (git.credentials key "bitbucket.acme.corp/plat")', open = opener(BITBUCKET_DATA_CENTER, repo, TOKEN, SOURCE), URL5 = "https://bitbucket.acme.corp/projects/PLAT/repos/api/pull-requests/5";
  const contract = (status: number, answer: string): string => H.answer("bitbucket-datacenter", "pull-requests.create", status, answer);
  /** The docs' example with another id and link; without a draft field, as a server before 8.18 answers. */
  const pr = (id: number, draft?: boolean): string => { const p = H.fromFile("bitbucket-datacenter", "pull-requests-create-201.json"); p.id = id; delete p.draft; if (draft !== undefined) p.draft = draft; p.links.self[0].href = URL5; return contract(201, write(p)); };
  const refused = (status: number, answer: string, p = proposal()): Promise<HttpException> => says(() => open(p), status, contract(status, answer));
  beforeEach(async () => { fake = await FakeForge.start(); fake.answer = pr(5); });
  test("remoteForms", () => {
    for (const url of ["https://bitbucket.acme.corp/scm/PLAT/api.git", "https://bitbucket.acme.corp/scm/PLAT/api", "ssh://git@bitbucket.acme.corp:7999/PLAT/api.git", "git@bitbucket.acme.corp:PLAT/api.git"]) {
      const f = of(url, HOSTS);
      expect(f, url).toEqual({ forge: BITBUCKET_DATA_CENTER, repo: { host: "bitbucket.acme.corp", path: ["PLAT", "api"] } });
      expect(f.forge.api(f.repo)).toBe("https://bitbucket.acme.corp/rest/api/latest");
    }
    const port = of("https://git.acme.corp:8443/scm/~jane.doe/notes.git", HOSTS);
    expect(port.repo, "a personal repository, web port kept").toEqual({ host: "git.acme.corp:8443", path: ["~jane.doe", "notes"] });
    expect(port.forge.api(port.repo)).toBe("https://git.acme.corp:8443/rest/api/latest");
    for (const bad of [
      "https://bitbucket.acme.corp/PLAT/api.git", "https://bitbucket.acme.corp/scm/PLAT", "https://bitbucket.acme.corp/git/PLAT/api.git", "https://bitbucket.acme.corp/bitbucket/scm/PLAT/api.git", "https://bitbucket.acme.corp/projects/PLAT/repos/api",
      "ssh://git@bitbucket.acme.corp:7999/scm/PLAT/api.git", "git@bitbucket.acme.corp:PLAT/sub/api.git", "https://bitbucket.acme.corp/scm/-PLAT/api.git", "https://bitbucket.acme.corp/scm/~/api.git",
    ]) expect(() => of(bad, HOSTS), bad).toThrow(/\/scm\/PROJECT\/REPO\.git.*:7999\/PROJECT\/REPO\.git/);
  });
  test("opensThePullRequest", async () => {
    const r = await open(), [req] = fake.seen, ref = (b: string): object => ({ id: "refs/heads/" + b, repository: { slug: "api", project: { key: "PLAT" } } });
    expect(fake.routed).toEqual(["https://bitbucket.acme.corp/rest/api/latest"]);
    expect([req!.method, req!.path]).toEqual(["POST", "/rest/api/latest/projects/PLAT/repos/api/pull-requests"]);
    expect(req!.path + req!.body).not.toContain(TOKEN);
    expect(req!.headers.get("authorization")).toBe("Bearer " + TOKEN);
    expect(body(), "draft only when asked, so servers before 8.18 get the body they know").toEqual({ title: "Move the docs", description: "Why", fromRef: ref("docs-move"), toRef: ref("main") });
    expect(r).toMatchObject({ number: 5, url: URL5, repository: "PLAT/api", draft: false, output: `opened pull request #5: ${URL5} (docs-move → main)\n` });
  });
  test("drafts", async () => {
    fake.answer = pr(6, true);
    const draft = proposal({ body: null, draft: true });
    let r = await open(draft);
    expect(body()["draft"]).toBe(true);
    expect(r["draft"]).toBe(true);
    expect(r["output"]).toEndWith(" (draft)\n");
    fake.answer = pr(7);
    r = await open(draft);
    expect(r["draft"]).toBe(false);
    expect(r["output"]).toEndWith("(docs-move → main)\n(Bitbucket Data Center opened it ready for review: draft pull requests need version 8.18 or later)\n");
    has(await refused(400, '{"errors": [{"context": "draft", "message": "Unrecognized field draft", "exceptionName": null}]}', draft), "need Bitbucket Data Center 8.18 or later; open it without draft");
    // Neither a draft refused for something else nor words about one that nobody asked for.
    for (const [words, p] of [["The title is too long", draft], ["No branch draft-docs", proposal()]] as const)
      expect((await refused(400, write({ errors: [{ context: null, message: words, exceptionName: null }] }), p)).message).toEndWith("(HTTP 400): " + words);
  });
  test("refusalsSayWhy", async () => {
    const error = (message: string, kind: string | null = null, ...more: object[]): string => write({ errors: [{ context: null, message, exceptionName: kind }, ...more] });
    const dup = await refused(409, error("Only one pull request may be open for a given source and target branch", "com.atlassian.bitbucket.pull.DuplicatePullRequestException"));
    expect(dup.message).toStartWith("Bitbucket Data Center refused the pull request (HTTP 409): Only one pull request");
    expect(dup.message).toEndWith("(a pull request from docs-move to main is already open)");
    expect((await refused(409, error("main is already up-to-date with docs-move", "com.atlassian.bitbucket.pull.EmptyPullRequestException"))).message).toEndWith("(main already has every commit of docs-move)");
    expect((await refused(409, error("The repository is archived", null, { message: "read only" }))).message).toEndWith("The repository is archived; read only (PLAT/api is archived)");
    // Either the kind or the words are enough.
    for (const [words, kind, hint] of [["No changes", "com.atlassian.bitbucket.pull.EmptyPullRequestException", "main already has every commit of docs-move"], ["Already up-to-date", null, "main already has every commit of docs-move"],
      ["Only one", "com.atlassian.bitbucket.pull.DuplicatePullRequestException", "a pull request from docs-move to main is already open"], ["It already exists", null, "a pull request from docs-move to main is already open"]] as const)
      expect((await refused(409, error(words, kind))).message, words).toEndWith(`(HTTP 409): ${words} (${hint})`);
    expect((await refused(409, error("Something else"))).message).toEndWith("(HTTP 409): Something else");
    has(await refused(404, error("Repository ref 'refs/heads/docs-move' does not exist.")), "push docs-move first");
    has(await refused(404, error("Repository PLAT/api does not exist.")), "no repository PLAT/api the token can see on bitbucket.acme.corp");
    expect((await refused(500, "oops")).message).toEndWith("(HTTP 500): oops");
  });
  test("refusedTokensSayHowToFixThem", async () => {
    has(await refused(401, write({ errors: [{ context: null, message: "Authentication failed for " + TOKEN, exceptionName: null }] })), SOURCE + " was refused", "Repository write permission", "bitbucket.acme.corp/PLAT", "restarts JHarness");
  });
  test("theTokenStaysOnTheGitHost", () => {
    expect(Credentials.keysFor(target(repo)), "keyed by project and repository, never by scm").toEqual(["bitbucket.acme.corp/PLAT/api", "bitbucket.acme.corp/PLAT", "bitbucket.acme.corp"]);
    expect(BITBUCKET_DATA_CENTER.gitAuthorization("tok")).toBe("Bearer tok");
    expect(() => of("https://bitbucket.acme.corp/scm/PLAT/api.git"), "never guessed: only a git.hosts entry names it").toThrow(RangeError);
  });
  test("aFakeOutsideTheContractFails", () => {
    expect(() => contract(201, '{"id": 1, "links": {"self": [{"href": "https://h/1"}]}}')).toThrow();
    expect(() => contract(409, '{"message": "conflict"}')).toThrow();
    expect(() => H.answer("bitbucket", "pullrequests.create", 201, '{"id": 1}')).toThrow();
  });
  test("words", () => {
    expect(Dc.wordsOf({ errors: [{ message: "a" }, { context: "x" }, { message: "b" }] }, "")).toBe("a; b");
    expect(Dc.wordsOf({}, "raw")).toBe("raw");
  });
});

describe("GitHubPullsTest", () => {
  const SOURCE = 'the token in ACME_TOKEN (git.credentials key "github.com/o")', open = opener(GITHUB, forgeRepo("github.com", ["o", "r"]), "tok-123", SOURCE), URL7 = "https://github.com/o/r/pull/7";
  const pr = (number: number, draft: boolean): string => H.answer("github", "pulls.create", 201, write({ ...H.fromFile("github", "pulls-create-201.json"), number, html_url: URL7, draft }));
  const refused = (status: number, answer: string): Promise<HttpException> => says(open, status, H.answer("github", "pulls.create", status, answer));
  beforeEach(async () => { fake = await FakeForge.start(); fake.answer = pr(7, false); });
  test("opensThePullRequest", async () => {
    const r = await open(), [req] = fake.seen;
    expect(r).toMatchObject({ number: 7, url: URL7, repository: "o/r" });
    expect([req!.method, req!.path, ...["authorization", "accept", "x-github-api-version"].map(h => req!.headers.get(h))]).toEqual(["POST", "/repos/o/r/pulls", "Bearer tok-123", "application/vnd.github+json", API_VERSION]);
    expect(body()).toEqual({ title: "Move the docs", head: "docs-move", base: "main", draft: false, body: "Why" });
  });
  test("theResultHasGitsShape", async () => {
    const r = await open();
    expect(r).toMatchObject({ exitCode: 0, output: `opened pull request #7: ${URL7} (docs-move → main)\n`, truncated: false, timedOut: false, repository: "o/r", base: "main", head: "docs-move", draft: false });
    expect(r["durationMs"]).toBeGreaterThanOrEqual(0);
    expect(Object.keys(r)).toEqual(SHAPE);
  });
  test("aDraftSaysSo", async () => {
    fake.answer = pr(8, true);
    expect(await open(proposal({ body: null, draft: true }))).toMatchObject({ draft: true, exitCode: 0, output: `opened pull request #8: ${URL7} (docs-move → main) (draft)\n` });
    expect(body()["draft"]).toBe(true);
    fake.answer = pr(9, false);
    expect(await open(proposal({ draft: true })), "one that doesn't draft it").toMatchObject({ draft: false, output: `opened pull request #9: ${URL7} (docs-move → main)\n(GitHub opened it ready for review, not as a draft)\n` });
  });
  test("refusalsSayWhy", async () => {
    const invalid = (error: object): string => write({ message: "Validation Failed", errors: [{ resource: "PullRequest", ...error }], documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request", status: "422" });
    has(await refused(422, invalid({ code: "custom", message: "A pull request already exists for o:docs-move." })), "HTTP 422", "already open");
    has(await refused(422, invalid({ code: "custom", message: "No commits between main and docs-move" })), "has no commits that main lacks");
    has(await refused(422, invalid({ field: "head", code: "invalid" })), "push docs-move first");
    has(await refused(401, '{"message": "Bad credentials tok-123"}'), "refused");
    has(await refused(404, "not json"), "no repository o/r");
  });
  test("aRefusedTunnelSaysHowToAllowApiGithubCom", async () => {
    const { port } = await listen(async c => { await requestOf(c); c.send("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); c.socket.end(); }), address = { host: "127.0.0.1", port };
    useProxy(address, { user: "jharness", password: "x" });
    later(() => stopProxy(address));
    const e = await refusal(() => new ForgeClient().open({ forge: GITHUB, repo: forgeRepo("github.com", ["o", "r"]), token: "tok-123", source: "x", timeout: 10_000 }, proposal()));
    expect(e.message).toBe("the proxy refused api.github.com: the network rules don't allow it, or it was denied when asked; allow it with /network allow api.github.com (an allow line in ~/.jharness/network.rules), then try again");
  });
  test("refusedTokensSayHowToFixThem", async () => {
    has(await refused(401, '{"message": "Bad credentials"}'), SOURCE + " was refused", "~/.jharness/secrets (mode 0600)", "restarts JHarness");
    has(await refused(403, '{"message": "Resource not accessible by personal access token tok-123", "documentation_url": "https://docs.github.com/rest", "status": "403"}'), "Pull requests: read and write", "github.com/o/r", SOURCE);
  });
  test("aRedirectIsNotFollowed", async () => {
    const { port, clients } = await listen(() => {});
    fake.header("/repos/o/r/pulls", `Location: http://127.0.0.1:${port}/repos/o/r/pulls`);
    has(await says(open, 307, ""), "HTTP 307");
    expect(clients).toHaveLength(0);
  });
  test("noTokenNoRequest", async () => {
    for (const token of [null, " "]) await refusal(() => fake.client().open(H.asked(GITHUB, H.REPOS.github, { token }), proposal()));
    expect(fake.seen).toEqual([]);
  });
  test("onlyApiGithubCom", () => {
    expect(GITHUB.api(forgeRepo("github.com", ["o", "r"]))).toBe(API);
    expect(GITHUB.request(API, forgeRepo("github.com", ["o", "r"]), proposal()).url).toBe("https://api.github.com/repos/o/r/pulls");
  });
});

describe("ForgeContractTest", () => {
  const T = "tok-123", R = H.REPOS, ask = (f: Forge, repo: typeof R.github) => H.asked(f, repo, { token: T }), client = (): ForgeClient => fake.client({ path: false });
  type Run = () => Promise<Fields>;
  const open = (f: Forge, repo: typeof R.github, base = "main"): Run => () => client().open(ask(f, repo), { title: "Amazing new feature", body: "Please pull these awesome changes in!", base, head: "new-topic", draft: false });
  const list = (f: Forge, repo: typeof R.github): Run => () => client().list(ask(f, repo), 20), view = (f: Forge, repo: typeof R.github, n: number): Run => () => client().view(ask(f, repo), n);
  /** One call of a view on its own, for the pull request in `seed`; a refused one throws its note, as a view would show it. */
  const follow = (f: Forge, repo: typeof R.github, folder: string, seed: string, call: string): Run => async () => {
    const v = new PullView();
    f.viewed(H.fromFile(folder, seed), v);
    await client().step(ask(f, repo), f.more(repo, v).find(c => c.name === call)!, v);
    if (v.notes.length > 0) throw new Error(v.notes.join("\n"));
    return v.json();
  };
  const GH = "pulls-create-201.json", GL = "merge-request-200.json", GT = "pull-200.json", BB = "pullrequests-get-200.json", BD = "pull-requests-get-200.json", dc = "bitbucket-datacenter";
  const RUNNERS: Record<string, Run> = {
    "github/pulls.create": open(GITHUB, R.github, "master"), "bitbucket/pullrequests.create": open(BITBUCKET_CLOUD, R.cloud), "bitbucket-datacenter/pull-requests.create": open(BITBUCKET_DATA_CENTER, R.dc),
    "github/pulls.list": list(GITHUB, R.github), "github/pulls.get": view(GITHUB, R.github, 1347), "github/checks.listForRef": follow(GITHUB, R.github, "github", GH, "checks"),
    "github/repos.getCombinedStatusForRef": follow(GITHUB, R.github, "github", GH, "statuses"), "github/pulls.listReviews": follow(GITHUB, R.github, "github", GH, "reviews"),
    "gitlab/merge_requests.list": list(GITLAB, R.gitlab), "gitlab/merge_requests.get": view(GITLAB, R.gitlab, 1), "gitlab/pipelines.jobs": follow(GITLAB, R.gitlab, "gitlab", GL, "jobs"),
    "gitlab/merge_requests.reviewers": follow(GITLAB, R.gitlab, "gitlab", GL, "reviewers"), "gitea/repoListPullRequests": list(GITEA, R.gitea), "gitea/repoGetPullRequest": view(GITEA, R.gitea, 3),
    "gitea/repoGetCombinedStatusByRef": follow(GITEA, R.gitea, "gitea", GT, "statuses"), "gitea/repoListPullReviews": follow(GITEA, R.gitea, "gitea", GT, "reviews"),
    "bitbucket/pullrequests.list": list(BITBUCKET_CLOUD, R.cloud), "bitbucket/pullrequests.get": view(BITBUCKET_CLOUD, R.cloud, 42), "bitbucket/pullrequests.statuses": follow(BITBUCKET_CLOUD, R.cloud, "bitbucket", BB, "statuses"),
    "bitbucket-datacenter/pull-requests.list": list(BITBUCKET_DATA_CENTER, R.dc), "bitbucket-datacenter/pull-requests.get": view(BITBUCKET_DATA_CENTER, R.dc, 101),
    "bitbucket-datacenter/pull-requests.merge": follow(BITBUCKET_DATA_CENTER, R.dc, dc, BD, "merge"), "bitbucket-datacenter/build-status.commits": follow(BITBUCKET_DATA_CENTER, R.dc, dc, BD, "builds"),
  };
  const operations = H.contracts().flatMap(f => Object.entries(at(H.contract(f), "operations") as Fields).map(([name, op]) => ({ forge: f, key: `${f}/${name}`, op: op as Fields })));
  const texts = (v: unknown): [string, string][] => Object.entries((v ?? {}) as Fields).map(([k, x]) => [k, String(x)]);
  /** Only the operation's own path has its answer; a view's other calls get a 404. */
  const answered = (forge: string, op: Fields, fx: unknown): string => {
    const path = texts(op["params"]).reduce((p, [k, v]) => p.replace(`{${k}}`, v), String(op["path"]));
    expect(path).not.toContain("{");
    fake.status = 404;
    fake.answer = '{"message": "Not Found"}';
    fake.on(path, at(fx, "status") as number, H.bodyOf(forge, fx));
    fake.seen.length = 0;
    return path;
  };
  beforeEach(async () => { fake = await FakeForge.start(); });
  test("everyForgeOperationHasARunner", () => expect(operations.map(o => o.key).sort()).toEqual(Object.keys(RUNNERS).sort()));
  test("theRequestFitsTheContract", async () => {
    for (const { forge, key, op } of operations) {
      const path = answered(forge, op, at(op, "fixtures", 0));
      await RUNNERS[key]!();
      if (op["more"] !== true) expect(fake.seen, key).toHaveLength(1);
      const s = fake.seen[0]!;
      expect([s.method, s.path], key).toEqual([String(op["method"]), path]);
      expect((s.query?.split("&") ?? []).sort(), key).toEqual(texts(op["query"]).map(([k, v]) => `${k}=${v}`).sort());
      for (const [h, v] of texts(at(op, "headers", "equal"))) expect(s.headers.get(h)?.replace(/;.*/, ""), `${key} ${h}`).toBe(v);
      const auth = at(op, "headers", "auth") as { header: string; value: string } | undefined;
      expect(s.headers.get(auth?.header ?? String(at(op, "headers", "bearer"))), key).toBe(auth?.value ?? "Bearer " + T);
      if (typeof op["request"] === "string") new JsonSchema(H.contract(forge)).require(op["request"], JSON.parse(s.body), key);
      else expect(s.body, key + ": a GET has no body").toBe("");
      for (const x of fake.seen) expect(x.path + x.query, key).not.toContain(T);
    }
  });
  test("theAdapterReadsTheDocsAnswers", async () => {
    for (const { forge, key, op } of operations) for (const fx of op["fixtures"] as Fields[]) {
      const status = String(fx["status"]), what = `${key} ${status} (${fx["source"]})`, expected = fx["expect"];
      new JsonSchema(H.contract(forge)).require(String(at(op, "responses", status)), JSON.parse(H.bodyOf(forge, fx)), what);
      answered(forge, op, fx);
      if (typeof expected === "object") {
        const r = await RUNNERS[key]!();
        for (const [k, v] of Object.entries(expected as Fields)) expect(k.startsWith("/") ? pick(r, k) : r[k], `${what}: ${k}`).toEqual(v);
        continue;
      }
      let message = "nothing was refused";
      try { await RUNNERS[key]!(); } catch (e) { ({ message } = e as Error); }
      expect(message, what).toContain(String(expected));
      expect(message, what).not.toContain(T);
    }
  });
  test("aFakeOutsideTheContractFails", () => {
    const create = (status: number, body: string): string => H.answer("github", "pulls.create", status, body);
    expect(() => create(201, '{"number": 7, "html_url": "https://github.com/o/r/pull/7", "draft": false}')).toThrow('no "node_id"');
    expect(() => create(422, '{"message": "Validation Failed"}')).toThrow();
    create(404, "not json");
    create(401, '{"message": "Bad credentials"}');
    expect(Contracts.path("forges")).toBeString();
  });
});
