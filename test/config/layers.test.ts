import { describe, expect, test } from "bun:test";
import { chmodSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ProjectFolder from "../../src/config/projectfolder.ts";
import * as S from "../../src/config/settings.ts";
import { pathFor } from "../../src/config/websettings.ts";
import { dir, file, link, temp } from "../support/help.ts";
import { allBad, layers, LOCAL, parse, refusal } from "./help.ts";

const USER = {
  model: "local", models: { local: { ...LOCAL, model: "qwen" }, claude: { provider: "anthropic", model: "c-1" } }, sandbox: { main: { "sandbox.MaxCPUTime": "20s" } }, files: { deny: ["user-secret/**"] }, agent: { maxSteps: 10 },
};
const PROJECT = {
  model: "claude", models: { claude: { provider: "anthropic", model: "c-2" } }, sandbox: { main: { "sandbox.MaxCPUTime": "60s" } }, permissions: { mode: "auto" }, files: { deny: ["build/**"] },
};

describe("LayeredSettingsTest", () => {
  test("trustedProjectOverridesUserAndSessionWins", () => {
    const { settings: s, ignored } = layers(temp(), USER, PROJECT).get(true, { agent: { maxSteps: 3 } });
    expect([s.models.defaultName, s.models.resolve("claude").model, s.models.resolve("local").model]).toEqual(["claude", "c-2", "qwen"]);
    expect([s.sandbox.main.values["sandbox.MaxCPUTime"], s.permissions.mode, s.files.deny, s.agent.maxSteps, ignored]).toEqual(["60s", "auto", ["user-secret/**", "build/**"], 3, []]);
  });
  test("untrustedProjectOnlyTightens", () => {
    const { settings: s, ignored, reason } = layers(temp(), USER, PROJECT).get(false);
    expect([s.models.defaultName, s.models.resolve("claude").model, s.sandbox.main.values["sandbox.MaxCPUTime"], s.permissions.mode, s.files.deny]).toEqual(["local", "c-1", "20s", "ask", ["user-secret/**", "build/**"]]);
    expect([ignored, reason]).toEqual([["model", "models.claude", "sandbox.main", "permissions.mode"], "the project is not trusted"]);
  });
  test("untrustedPlanModeApplies", () => {
    const { settings, ignored } = layers(temp(), USER, { permissions: { mode: "plan" } }).get(false);
    expect([settings.permissions.mode, ignored]).toEqual(["plan", []]);
  });
  test("offlineAndGitCredentialLayers", () => {
    for (const [user, project] of [[{ "GitHub.com": "GITHUB_TOKEN" }, { "evil.test": "ANTHROPIC_API_KEY" }],
      // Spec 134: owner and repository keys are the user's too; a trusted project can't add or override one.
      [{ "github.com/acme/x": "GITHUB_TOKEN" }, { "github.com/acme/x": "ANTHROPIC_API_KEY", "github.com/acme": "OPENAI_API_KEY" }]]) for (const trusted of [true, false]) {
      const { settings, ignored } = layers(temp(), { git: { credentials: user } }, { offline: true, git: { credentials: project } }).get(trusted);
      expect(settings.offline).toBe(true);
      expect([...settings.git.credentials]).toEqual(Object.entries(user!).map(([k, v]) => [k.toLowerCase(), v]));
      expect(ignored).toEqual(["git"]);
    }
    const off = layers(temp(), { offline: true }, { offline: false });
    expect([off.get(false).settings.offline, off.get(true).settings.offline]).toEqual([true, false]);
    expect(layers(temp(), {}, { offline: false }).get(true, { offline: true }).settings.offline).toBe(true);
  });
  test("projectErrorsNameTheProjectFile", () => {
    for (const [project, trusted, says] of [[{ sandbox: { main: { "sandbox.MaxThreads": "4" } } }, true, "fixed"], [{ files: { deny: [""] } }, false, "non-empty"], ["not json", true, "invalid JSON"]] as const) {
      const l = layers(temp(), USER, project), message = refusal(() => l.get(trusted));
      expect(message).toContain(S.projectFile(l.ws));
      expect(message).toContain(says);
    }
  });
  // Ours: a project's list is matched against every path before anyone trusts the project, so its size is bounded. The user's own isn't.
  test("a project's deny list has limits", () => {
    const list = (deny: string[]): (() => unknown) => { const l = layers(temp(), { files: { deny: ["a".repeat(5000)] } }, { files: { deny } }); return () => l.get(false); };
    list(Array.from({ length: 500 }, (_, i) => "g" + i))();
    list(["a".repeat(500)])();
    for (const [deny, says] of [[Array.from({ length: 501 }, (_, i) => "g" + i), "501 globs; a project's deny list may have at most 500"], [["ok", "a".repeat(501)], "a glob of 501 characters; in a project's deny list one may have at most 500"],
      [Array.from({ length: 41 }, (_, i) => String(i).padEnd(490, "x")), "20090 characters in all; a project's deny list may have at most 20000"]] as const) {
      const said = refusal(list([...deny]));
      expect(said).toContain(".jharness/settings.json: files.deny has " + says);
      expect(said.length).toBeLessThan(400);
    }
  });
  test("which globs only the project's file has is kept", () => {
    const { settings } = layers(temp(), { files: { deny: ["mine", "both"] } }, { files: { deny: ["both", "theirs"] } }).get(false);
    expect(settings.files).toMatchObject({ deny: ["mine", "both", "theirs"], projectDeny: ["theirs"] });
  });
  test("missingFilesMeanDefaults", () => {
    const t = temp(), { settings } = S.layered(dir(t, "nohome"), dir(t, "empty"), false);
    expect([settings.permissions.mode, settings.models.defaultName]).toEqual(["ask", null]);
  });
  /** A repository that hides what the agent changes in it would hide it from the user. */
  test("a project never chooses how much of a change shows", () => {
    const l = layers(temp(), { ui: { diffs: "short" } }, { ui: { diffs: "hide", events: "details" } });
    expect(l.get()).toMatchObject({ settings: { ui: { diffs: "short", events: "details" } }, ignored: ["ui.diffs"], reason: "a project can't set these" });
    expect(l.get(false)).toMatchObject({ settings: { ui: { diffs: "short", events: "steps" } }, ignored: ["ui.diffs", "ui.events"] });
    expect(layers(temp(), {}, { ui: { diffs: "hide" } }).get().settings.ui.diffs).toBe("show");
  });
  test("aProjectNeverSetsWebHosts", () => {
    const hosts = ["mac-mini.tail1a2b3.ts.net"], l = layers(temp(), { web: { hosts, port: 8700 } }, { web: { hosts: ["evil.example"], port: 8765, path: "/site" } });
    expect(l.get()).toMatchObject({ settings: { web: { hosts, port: 8765, path: "/site" } }, ignored: ["web.hosts"], reason: "a project can't set these" });
    expect(l.get(false).settings.web).toEqual({ hosts, port: 8700, path: null });
  });
  test("webSettingsAreChecked", () => {
    const d = parse({}).web;
    expect(d).toEqual({ port: 0, path: null, hosts: [] });
    expect(["My Website", "jharness.dev", "…"].map(n => pathFor(d, n))).toEqual(["/my-website", "/jharness.dev", "/jharness"]);
    const { web } = parse({ web: { port: 8765, path: "/a/b-c", hosts: ["Mac-Mini.tail1a2b3.ts.net"] } });
    expect([web.hosts, pathFor(web, "ignored")]).toEqual([["mac-mini.tail1a2b3.ts.net"], "/a/b-c"]);
    allBad("web", [...[{ port: 80 }, { port: 70000 }, { port: "8765" }].map(v => [v, "web.port="] as const), ...["site", "/site/", "/a b"].map(path => [{ path }, "web.path="] as const),
      ...["localhost", "http://x.ts.net", "nodot"].map(h => [{ hosts: [h] }, "is not a host name"] as const), [{ hosts: "x.ts.net" }, "a list"], [{ other: 1 }, "web.other"]]);
  });
  test("settingsBehindALinkOnlyTighten", () => {
    const json = { model: "claude", offline: true, git: {}, permissions: { mode: "auto" }, files: { deny: ["build/**"], mounts: ["/usr/share"] } };
    for (const inside of [true, false]) for (const folder of [true, false]) {
      const t = temp(), { home } = layers(t, USER), w = dir(t, "w"), target = dir(inside ? w : t, "target"), at = `inside ${inside}, folder ${folder}`;
      file(target + "/settings.json", JSON.stringify(json));
      if (folder) link(w + "/.jharness", target); else link(join(dir(w, ".jharness"), "settings.json"), target + "/settings.json");
      const { settings: s, ignored, reason } = S.layered(home, w, true);
      expect([s.models.defaultName, s.permissions.mode, s.files.mounts, s.files.deny, s.offline], at).toEqual(["local", "ask", [], ["user-secret/**", "build/**"], true]);
      expect(ignored).toEqual(["git", "model", "permissions.mode", "files.mounts"]);
      expect(reason).toBe(folder ? ".jharness is a link" : ".jharness/settings.json is a link");
      file(target + "/settings.json", JSON.stringify({ permissions: { mode: "plan" } }));
      expect(S.layered(home, w, true).settings.permissions.mode, at).toBe("plan");
    }
  });
  test("aLinkToTheUsersSettingsIsStillTheUsers", () => {
    const l = layers(temp(), USER);
    link(S.projectFile(l.ws), S.userFile(l.home));
    const { settings, ignored } = l.get();
    expect([ignored, settings.models.defaultName, settings.agent.maxSteps]).toEqual([[], "local", 10]);
  });
  test("theStricterModeCountsBehindALink", () => {
    const strictFirst = ["plan", "ask", "accept-edits", "auto"], t = temp(), l = layers(t), target = t + "/shared.json", mode = (m: string): string => JSON.stringify({ permissions: { mode: m } });
    link(S.projectFile(l.ws), target);
    for (const [u, user] of strictFirst.entries()) for (const [p, project] of strictFirst.entries()) {
      file(S.userFile(l.home), mode(user));
      file(target, mode(project));
      const { settings, ignored } = l.get(), what = `user ${user}, project ${project}`;
      expect([settings.permissions.mode as string, ignored], what).toEqual(p <= u ? [project, []] : [user, ["permissions.mode"]]);
      // An untrusted project's file only turns plan mode on.
      expect(l.get(false).settings.permissions.mode as string, what).toBe(project === "plan" ? "plan" : user);
    }
    file(S.userFile(l.home), "{}");
    file(target, mode("accept-edits"));
    expect(l.get().settings.permissions.mode).toBe("ask");
  });
  test("settingsThatLeadToNoPlainFileStopTheStart", () => {
    const t = temp(), l = layers(t, USER), f = S.projectFile(l.ws), fifo = t + "/fifo", big = file(t + "/big.json");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    truncateSync(big, ProjectFolder.MAX_FILE_BYTES + 1);
    for (const [to, why] of [[fifo, "it isn't a regular file"], [t, "it isn't a regular file"], [big, "it is larger than 8 MB"], ["/dev/zero", "it isn't a regular file"], [f, `${f}: Too many levels of symbolic links`]] as const) {
      rmSync(f, { force: true });
      symlinkSync(to, f);
      for (const trusted of [true, false]) {
        const message = refusal(() => l.get(trusted), to);
        expect(message).toStartWith(`cannot read ${f}: ${why}`);
        expect(message).toEndWith(". Put a real file in its place, or remove it if the project needs none");
      }
    }
    rmSync(f);
    link(f, t + "/nothing");
    expect(l.get().ignored).toEqual([]);
  });
});
test("a user's settings file that is a pipe is refused, not waited for", () => {
  const { home } = layers(temp()), f = S.userFile(home);
  expect(Bun.spawnSync(["mkfifo", f]).exitCode).toBe(0);
  expect(refusal(() => S.load(home))).toBe(`cannot read ${f}: it isn't a regular file`);
  rmSync(f);
  writeFileSync(f, Buffer.from('{"offline": "\xff"}', "latin1"));
  expect(refusal(() => S.load(home))).toBe(`cannot read ${f}: it isn't valid UTF-8`);
});

describe("ProjectFolderTest", () => {
  const folders = (): { t: string; home: string; ws: string; plant: (name: string) => void } => {
    const t = temp(), ws = dir(t, "ws");
    return { t, home: dir(t, "home"), ws, plant: name => { dir(join(ws, ".jharness", name, "..")); link(join(ws, ".jharness", name), t + "/nowhere"); } };
  };
  test("theNoticeNamesWhatDoesNotLoadAndNothingElse", () => {
    const { home, ws, plant } = folders(), notice = (): string | null => ProjectFolder.linkNotice(home, ws);
    expect(notice()).toBeNull();
    for (const other of ["README.md", "tools/notes.txt", "agents/.cache", "plugins/p/data.txt"]) plant(other);
    expect(notice()).toBeNull();
    plant("agents/a/agent.json");
    expect(notice()).toBe(".jharness/agents/a/agent.json is a link, and a project's configuration loads only from a real .jharness folder with real files in it. To load it, replace the link with the real file or folder.");
    plant("settings.json");
    const two = notice();
    expect(two).toStartWith(".jharness/settings.json, .jharness/agents/a/agent.json are links");
    expect(two).toContain('of linked settings only files.deny, a stricter permission mode, "offline": true and "folderInstructions": false count');
    expect(two).not.toContain("network");
    plant("network.rules");
    expect(notice()).toContain("of linked network rules only deny lines and a stricter default count");
    rmSync(ws + "/.jharness/network.rules");
    for (let i = 0; i < 12; i++) plant(`hooks/h${i}.js`);
    expect(notice()).toContain(" and 4 more are links");
  });
  test("whatIsTheUsersOwnIsNotNamed", () => {
    const t = temp(), home = dir(t, "home"), real = dir(t, "dotfiles"), whole = dir(t, "whole"), part = dir(t, "part");
    dir(real, "tools");
    dir(part, ".jharness");
    link(home + "/.jharness", real);
    link(whole + "/.jharness", real);
    link(part + "/.jharness/tools", real + "/tools");
    for (const ws of [home, whole, part]) {
      expect(ProjectFolder.linkNotice(home, ws), ws).toBeNull();
      expect(ProjectFolder.loads(home, ws, "tools"), ws).toBe(false);
    }
  });
  test("linksDeepInASkillAndBesideAnUnreadableFolderAreNamed", () => {
    const { home, ws, plant } = folders(), deep = [".jharness/skills/z/ref/a/b/c/deep.md"];
    for (const p of ["deep.md", "d/too-deep.md"]) plant("skills/z/ref/a/b/c/" + p);
    plant("skills/z/ref/.hidden/x.md");
    expect(ProjectFolder.links(home, ws)).toEqual(deep);
    const no = dir(ws, ".jharness/skills/a");
    chmodSync(no, 0);
    try { expect(ProjectFolder.links(home, ws)).toEqual(deep); }
    finally { chmodSync(no, 0o700); }
  });
});
