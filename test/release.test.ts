// What a release is made of: the installer against a stand-in release and a stand-in gh, the notices, the bill of materials, the version, and the workflows.
// The archives of the real programs are checked by scripts/release-check.sh, by hand.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json";
import { bench } from "./support/bench.ts";
import { cleanUp, file, temp } from "./support/help.ts";

afterEach(cleanUp);
const ROOT = join(import.meta.dir, ".."), text = (path: string): string => readFileSync(join(ROOT, path), "utf8"),
  env = { PATH: process.env["PATH"]!, HOME: "/nonexistent" };
const ran = (cmd: string[], cwd = ROOT): { code: number; out: string } => { const r = Bun.spawnSync(cmd, { cwd, env });
  return { code: r.exitCode ?? -1, out: r.stdout.toString() + r.stderr.toString() }; };

test("the installer takes only what is whole, attested as asked, and has both programs",
  () => { expect(ran(["sh", "scripts/install-check.sh"])).toEqual({ code: 0, out: "install-check: pass\n" }); }, 60_000);
test("the installer asks nothing of an address without TLS", async () => {
  let asked = 0;
  using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { asked++; return new Response("x"); } });
  const tmp = temp(), p = Bun.spawn(["sh", "scripts/install.sh"], { cwd: ROOT, stdout: "pipe", stderr: "pipe", env: { ...env, HOME: tmp,
    JHARNESS_DOWNLOAD_BASE: `http://127.0.0.1:${server.port}`, JHARNESS_INSTALL_DIR: join(tmp, "bin"), JHARNESS_GH: "/nonexistent/gh" } });
  expect(await new Response(p.stderr).text()).toContain("couldn't download http://127.0.0.1:");
  expect(await p.exited).toBe(1);
  expect(asked).toBe(0);
  expect(existsSync(join(tmp, "bin"))).toBe(false);
});
test("the version is set and read in package.json, and a tag must match it and have notes", () => {
  const at = temp(), sh = (script: string, ...args: string[]): { code: number; out: string } => ran(["sh", join(at, "scripts", script), ...args], at);
  for (const f of ["package.json", "scripts/release-version.sh", "scripts/set-version.sh"]) file(join(at, f), text(f));
  Bun.spawnSync(["chmod", "+x", join(at, "scripts/release-version.sh")]);
  expect(sh("release-version.sh", "--current")).toEqual({ code: 0, out: pkg.version + "\n" });
  expect(sh("set-version.sh", "9.1.0")).toEqual({ code: 0, out: `${pkg.version} -> 9.1.0\n` });
  expect(JSON.parse(readFileSync(join(at, "package.json"), "utf8"))).toEqual({ ...pkg, version: "9.1.0" });
  for (const bad of ["9.1", "v9.1.0", "9.1.0\nx", "9.1.0|x", ""]) expect(sh("set-version.sh", bad).code, bad).toBe(2);
  expect(sh("release-version.sh", "v9.1.1").out).toContain("doesn't match");
  expect(sh("release-version.sh", "v9.1.0").out).toContain("the release notes, is missing");
  file(join(at, "docs/releases/v9.1.0.md"), "Notes.");
  expect(sh("release-version.sh", "v9.1.0")).toEqual({ code: 0, out: "9.1.0\n" });
  expect(sh("set-version.sh", "9.2.0-preview.1").code).toBe(0);
  file(join(at, "docs/releases/v9.2.0-preview.1.md"), "Notes.");
  expect(sh("release-version.sh", "v9.2.0-preview.1")).toEqual({ code: 0, out: "9.2.0-preview.1\n" });
  for (const bad of ["9.2.0-preview", "9.2.0-preview.0", "9.2.0-beta.1", "9.2.0-preview.1.x"]) expect(sh("set-version.sh", bad).code, bad).toBe(2);
  expect(sh("set-version.sh", "9.3.0-SNAPSHOT").code).toBe(0);
  file(join(at, "docs/releases/v9.3.0-SNAPSHOT.md"), "Notes.");
  expect(sh("release-version.sh", "v9.3.0-SNAPSHOT").out, "what lies between releases isn't one").toContain("isn't vX.Y.Z");
});
test("the bill of materials names the pinned Bun and the model helper, and nothing else, as there is nothing else", () => {
  expect(pkg).not.toHaveProperty("dependencies");
  const at = join(temp(), "s.json"), bun = /^B=([0-9.]+);/m.exec(text("scripts/setup.sh"))![1]!;
  for (const t of ["linux-amd64", "linux-aarch64", "macos-aarch64"]) {
    const { code, out } = ran(["python3", "-I", "scripts/sbom.py", "write", t]), s = JSON.parse(out) as { components: { name: string; version: string;
      hashes: { content: string }[] }[] };
    expect(code).toBe(0);
    expect(s.components.map(c => [c.name, c.version])).toEqual([["bun", bun], ["jharness-model-helper", "0.0.6"]]);
    expect(out).toContain(new RegExp(`^([0-9a-f]{64})  jharness-${t}\\.tar\\.gz$`, "m").exec(text("scripts/model-helper.sha256"))![1]!);
    expect(text("scripts/bun.sha256")).toContain(s.components[0]!.hashes[0]!.content);
    expect(ran(["python3", "-I", "scripts/sbom.py", "check", file(at, out)]).code).toBe(0);
    expect(ran(["python3", "-I", "scripts/sbom.py", "check", file(at, out.replace(bun, "0.0.1"))]).code).toBe(1);
  }
  expect(bun).toBe(Bun.version);
});
test("the model helper comes only from an archive with the right checksum", () => {
  const at = temp(), out = join(at, "out");
  file(join(at, "jharness-linux-amd64.tar.gz"), "another archive");
  const { code } = ran(["env", `JHARNESS_HELPER_BASE=file://${at}`, "sh", "scripts/model-helper.sh", "linux-amd64", out]);
  expect(code).toBe(1);
  expect(readdirSync(out)).toEqual([]);
});
test("the notices name the pinned Bun and every theme, and link to files that are there", () => {
  const n = text("THIRD-PARTY-NOTICES.md");
  expect(n).toContain(`| ${Bun.version} |`);
  for (const [, f] of n.matchAll(/\((third-party-licenses\/[^)]+)\)/g)) expect(f!.endsWith("/") || existsSync(join(ROOT, f!)), f!).toBe(true);
  for (const f of readdirSync(join(ROOT, "assets/themes"))) expect(n, f).toContain("`" + f.replace(".json", "") + "`");
});

describe("BenchTest", () => {
  test("printsEveryCreationAndRunTime", async () => {
    const r = await bench(3);
    expect(r).toMatchObject({ bench: "isolates", runs: 3 });
    for (const times of [r.createMs, r.runMs]) { expect(times).toHaveLength(4); for (const t of times) expect(t).toBeGreaterThan(0); }
  });
  test("refusesNoRuns", async () => { for (const n of [0, NaN, 1.5]) await expect(bench(n)).rejects.toThrow("--bench needs at least 1 run"); });
});

describe("WorkflowSafetyTest", () => {
  const FOLDER = join(ROOT, ".github"), files = (readdirSync(FOLDER, { recursive: true }) as string[]).filter(f =>
    /(^workflows\/[^/]+|(^|\/)action)\.ya?ml$/.test(f)), read = (f: string): string => readFileSync(join(FOLDER, f), "utf8");
  /** The expressions inside `run:` blocks: what the shell sees pasted in. */
  function pasted(yaml: string): string[] {
    const lines = yaml.split("\n"), out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)(- )?run:\s*(.*)$/.exec(lines[i]!);
      if (!m) continue;
      const indent = m[1]!.length + (m[2] ? 2 : 0), block = [m[3]!];
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === "" || lines[i + 1]!.search(/\S/) > indent)) block.push(lines[++i]!);
      for (const [, e] of block.join("\n").matchAll(/\$\{\{([^}]*)}}/g)) out.push(e!.trim());
    }
    return out;
  }
  test("everyWorkflowNamesItsPermissionsAndNoneRunsOnPullRequestTarget", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) { if (f.startsWith("workflows/")) expect(read(f), f).toMatch(/^permissions:/m);
      expect(read(f), f).not.toContain("pull_request_target"); }
  });
  // Branch names, titles and the like are text of whoever opened the pull request: they go through env, quoted in the script.
  test("noRunBlockPastesGitHubContextIntoTheShell", () => { for (const f of files) expect(pasted(read(f)).filter(e => /\bgithub\s*\./.test(e)), f).toEqual([]);
    });
  test("theScanFindsRunBlockExpressions", () => {
    expect(pasted(`jobs:\n  a:\n    steps:\n      - name: one\n        run: echo "\${{ github.head_ref }}"\n      - name: two\n        env:\n          REF: \${{ github.head_ref }}\n        run: |\n          echo "$REF"
          echo "\${{ github.event.pull_request.title }}"\n          echo \${{ matrix.target }}\n      - uses: x/y@0123\n        with:\n          a: \${{ github.event.issue.body }}\n`)).toEqual(["github.head_ref", "github.event.pull_request.title", "matrix.target"]);
  });
  test("everyActionIsPinnedByItsCommit", () => {
    for (const f of files) for (const [, uses] of read(f).matchAll(/\buses:\s*(\S+)/g)) if (!uses!.startsWith("./")) expect(uses,
      f).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
  });
  test("whatIsFetchedToBuildWithIsChecked", () => {
    const at = temp(), other = join(at, "bin"), setup = file(join(at, "scripts/setup.sh"), text("scripts/setup.sh"));
    // A server that gives another file: setup ends before it is unpacked.
    file(join(at, "env.sh"), "");
    file(join(at, "scripts/bun.sha256"), text("scripts/bun.sha256"));
    for (const [name, body] of [["curl", 'while [ $# -gt 1 ]; do [ "$1" = -o ] && echo other > "$2"; shift; done'],
      ["unzip", `touch "${at}/unpacked"`]]) Bun.spawnSync(["chmod", "+x", file(join(other, name!), `#!/bin/sh\n${body}\n`)]);
    const r = Bun.spawnSync(["bash", setup], { env: { PATH: `${other}:${env.PATH}` } });
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout.toString()).toContain("has the wrong checksum");
    expect(existsSync(join(at, "unpacked"))).toBe(false);
  });
  test("the workflow that the installer asks for is there, starts by hand only, and ends in a draft", () => {
    const named = /^workflow="\$repo\/(\.github\/workflows\/[\w-]+\.yml)"$/m.exec(text("scripts/install.sh"))![1]!, y = Bun.YAML.parse(text(named)) as {
      on: Record<string, unknown>; permissions: object; jobs: Record<string, { needs?: string; permissions: Record<string, string>;
        strategy?: { matrix: { include: { target: string }[] } }; steps: { run?: string; uses?: string }[] }> }, all = text(named);
    expect(Object.keys(y.on), "no push, tag, schedule or call of another workflow").toEqual(["workflow_dispatch"]);
    expect(y.permissions).toEqual({});
    expect(Object.fromEntries(Object.entries(y.jobs).map(([n, j]) => [n, j.permissions]))).toEqual({ check: { contents: "read" }, build: { contents: "read" },
      attest: { contents: "read", "id-token": "write", attestations: "write" }, draft: { contents: "write" } });
    expect(Object.entries(y.jobs).map(([n, j]) => [n, j.needs])).toEqual([["check", undefined], ["build", "check"], ["attest", "build"], ["draft", "attest"]]);
    // Each system that the installer knows is built, checked and packed.
    const targets = [...text("scripts/install.sh").matchAll(/\btarget=([\w-]+) ;;/g)].map(m => m[1]!), build = y.jobs["build"]!;
    expect(build.strategy!.matrix.include.map(m => m.target)).toEqual(targets);
    const runs = build.steps.map(t => t.run ?? "").join("\n");
    for (const s of ["bun test ./test", "scripts/eval.py --replay", "scripts/smoke.sh bin/here", "scripts/release-check.sh bin/here",
      "scripts/package.sh bin/here"])
      expect(runs).toContain(s);
    expect(y.jobs["check"]!.steps.at(-1)!.run).toContain('[ "$GITHUB_REF" = refs/heads/master ]');
    expect(y.jobs["check"]!.steps.at(-1)!.run).toContain('scripts/release-version.sh "v$VERSION"');
    expect(text("scripts/install.sh"), "what it is run on is what the installer asks for").toContain("\nref=refs/heads/master\n");
    const publish = [...all.matchAll(/\bgh release .*/g)].map(m => m[0]);
    expect(publish).toHaveLength(1);
    expect(publish[0]).toStartWith("gh release create ");
    expect(publish[0]).toContain(" --draft ");
    // Only the runners' own tools fetch anything else, and setup.sh checks what it gets.
    expect(all).not.toMatch(/\b(curl|wget|npm|npx|pip)\s+(-|install|i\b|http)/);
    for (const f of files.filter(f => f !== named.slice(".github/".length))) expect(read(f),
      f + " starts no release").not.toMatch(/release\.yml|gh (release|workflow)/);
  });
  test("a checkout leaves no token behind", () => {
    for (const f of files) for (const [step] of read(f).matchAll(/uses: actions\/checkout@.*\n.*/g)) expect(step, f).toContain("persist-credentials: false");
  });
  test("noWorkflowUsesASecret", () => { for (const f of files) expect(read(f), f).not.toMatch(/\bsecrets\s*[.[]/); });
});
