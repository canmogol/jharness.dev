// What a release is made of: the installer against a stand-in release and a stand-in gh, the notices, the bill of materials, the version, and the workflows.
// The archives of the real programs are checked by scripts/release-check.sh, by hand.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
  for (const bad of ["9.2.0-preview.1", "9.2.0-beta.1", "9.2.0-snapshot"]) expect(sh("set-version.sh", bad).code, bad).toBe(2);
  expect(sh("set-version.sh", "9.3.0-SNAPSHOT").code).toBe(0);
  file(join(at, "docs/releases/v9.3.0-SNAPSHOT.md"), "Notes.");
  expect(sh("release-version.sh", "v9.3.0-SNAPSHOT").out, "what lies between releases isn't one").toContain("isn't vX.Y.Z");
});
test("a release is made of a commit that master has", () => {
  const at = temp(), up = join(at, "up"), here = join(at, "here"), git = (cwd: string, ...args: string[]): string => {
    const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "init.defaultBranch=master", "-c", "commit.gpgSign=false", "-c", "protocol.file.allow=always", ...args],
      { cwd, env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    expect(r.exitCode, args.join(" ") + r.stderr.toString()).toBe(0);
    return r.stdout.toString().trim();
  }, commit = (what: string): string => { git(up, "commit", "-q", "--allow-empty", "-m", what); return git(up, "rev-parse", "HEAD"); };
  file(join(up, "x"), "");
  git(up, "init", "-q");
  const first = commit("one"), head = commit("two");
  git(up, "checkout", "-q", "-b", "other");
  const aside = commit("aside");
  git(up, "tag", "-a", "v9.9.9", "-m", "x");
  git(up, "checkout", "-q", "master");
  git(at, "clone", "-q", up, here);
  const asked = (cwd: string, commitOrTag: string): ReturnType<typeof ran> => { git(cwd, "checkout", "-q", "--detach", commitOrTag); return ran(["bash", join(ROOT, "scripts/release-on-master.sh")], cwd); };
  expect(asked(here, head)).toEqual({ code: 0, out: "" });
  expect(asked(here, first), "behind master's head").toEqual({ code: 0, out: "" });
  for (const t of [aside, "v9.9.9"]) expect(asked(here, t), t).toEqual({ code: 1, out: expect.stringContaining(`${aside} isn't on master`) });
  // A local branch or a tag of the name isn't what the server has.
  git(here, "tag", "origin/master", aside);
  git(here, "branch", "-f", "master", aside);
  expect(asked(here, aside).code).toBe(1);
  const why = expect.stringContaining("can't be told");
  // As much as a checkout has when nobody asks for more.
  git(at, "clone", "-q", "--depth", "1", "file://" + up, join(at, "shallow"));
  expect(asked(join(at, "shallow"), head)).toEqual({ code: 1, out: why });
  git(here, "update-ref", "-d", "refs/remotes/origin/master");
  expect(asked(here, head)).toEqual({ code: 1, out: why });
  file(join(at, "none/x"), "");
  // Also where the temporary folder lies in a checkout.
  const none = Bun.spawnSync(["bash", join(ROOT, "scripts/release-on-master.sh")], { cwd: join(at, "none"), env: { ...env, GIT_CEILING_DIRECTORIES: at } });
  expect([none.exitCode, none.stderr.toString()]).toEqual([1, expect.stringContaining("there is no repository")]);
});
test("the bill of materials names the pinned Bun, and nothing else, as there is nothing else", () => {
  expect(pkg).not.toHaveProperty("dependencies");
  const at = join(temp(), "s.json"), bun = /^B=([0-9.]+);/m.exec(text("scripts/setup.sh"))![1]!;
  for (const t of ["linux-amd64", "linux-aarch64", "macos-aarch64"]) {
    const { code, out } = ran(["python3", "-I", "scripts/sbom.py", "write", t]), s = JSON.parse(out) as { components: { name: string; version: string;
      hashes: { content: string }[] }[] };
    expect(code).toBe(0);
    expect(s.components.map(c => [c.name, c.version])).toEqual([["bun", bun]]);
    expect(text("scripts/bun.sha256")).toContain(s.components[0]!.hashes[0]!.content);
    expect(ran(["python3", "-I", "scripts/sbom.py", "check", file(at, out)]).code).toBe(0);
    expect(ran(["python3", "-I", "scripts/sbom.py", "check", file(at, out.replace(bun, "0.0.1"))]).code).toBe(1);
  }
  expect(bun).toBe(Bun.version);
});
test("the image's bill of materials has the archive's and each Debian package", () => {
  const rows = Array.from({ length: 60 }, (_, i) => `lib${i}\t1:2.${i}+dfsg~b1-1\tamd64\tsource${i}\t2.${i}`), list = file(join(temp(), "p"), rows.join("\n") + "\n"),
    made = (from: string, ...args: string[]): ReturnType<typeof ran> => ran(["sh", "-c", `python3 -I scripts/sbom.py image "$2" < "$1"`, "sh", from, ...args]),
    { code, out } = made(list, "linux-amd64");
  expect(code, out).toBe(0);
  const s = JSON.parse(out) as { metadata: { component: { type: string } }; components: { name: string; purl?: string; components?: { name: string }[] }[]; dependencies: { ref: string; dependsOn: string[] }[] };
  expect(s.metadata.component.type).toBe("container");
  // What actions/attest asks of a CycloneDX file before it signs it: without one of them the release stops after the image was pushed.
  expect(s).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.6", serialNumber: expect.stringMatching(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) });
  const again = (from: string, target = "linux-amd64"): string => (JSON.parse(made(from, target).out) as { serialNumber: string }).serialNumber;
  expect(again(list), "the same image has the same number").toBe((s as unknown as { serialNumber: string }).serialNumber);
  expect(again(file(join(temp(), "p"), rows.slice(1).join("\n") + "\n"))).not.toBe(again(list));
  expect(again(list, "linux-aarch64")).not.toBe(again(list));
  expect(s.components[0]).toMatchObject({ name: "jharness", components: [{ name: "bun" }] });
  expect(s.components).toHaveLength(62);
  expect(s.components[2]!.purl).toBe("pkg:deb/debian/lib0@1%3A2.0%2Bdfsg~b1-1?arch=amd64&distro=debian-13");
  expect(s.dependencies[0]!.dependsOn).toHaveLength(61);
  expect(made(file(join(temp(), "p"), rows.slice(0, 3).join("\n")), "linux-amd64").code, "a list that broke off").toBe(1);
  expect(made(list, "macos-aarch64").code).toBe(2);
});
test("nothing builds, fetches or packs a third program", () => {
  const at = temp(), bin = join(at, "bin");
  for (const p of ["jharness", "jharness-engine", "jharness-model-helper"]) file(join(bin, p), "a program");
  expect(ran(["sh", "scripts/package.sh", bin, "linux-amd64", join(at, "out")]).code).toBe(0);
  const held = ran(["tar", "-tzf", join(at, "out/jharness-linux-amd64.tar.gz")]).out.split("\n").filter(f => /^[^/]+\/jharness[^/]*$/.test(f));
  expect(held.sort()).toEqual(["jharness-linux-amd64/jharness", "jharness-linux-amd64/jharness-engine"]);
  // Only the installer knows its name still, to place an old archive's and to take ours away, and what tests that.
  // Read from the disk and not asked of git, as the copies that faults are planted in have no repository.
  const all = ["scripts", "src", ".github", "website"].flatMap(d => (readdirSync(join(ROOT, d), { recursive: true }) as string[]).map(f => join(d, f)));
  const files = ["build.sh", ...all].filter(f => statSync(join(ROOT, f)).isFile()).sort();
  expect(files.length).toBeGreaterThan(400);
  expect(files.filter(f => text(f).includes("model-helper"))).toEqual([
    ".github/workflows/release.yml", "scripts/build-jharness.sh", "scripts/install-check.sh", "scripts/install.sh"]);
});
test("the local reviewer's module is built by a compiler with a checksum", () => {
  const at = temp(), other = join(at, "bin"), script = file(join(at, "scripts/kernel-check.sh"), text("scripts/kernel-check.sh"));
  file(join(at, "scripts/zig.sha256"), text("scripts/zig.sha256"));
  for (const [name, body] of [["curl", 'while [ $# -gt 1 ]; do [ "$1" = -o ] && echo other > "$2"; shift; done'], ["tar", `touch "${at}/unpacked"`]])
    Bun.spawnSync(["chmod", "+x", file(join(other, name!), `#!/bin/sh\n${body}\n`)]);
  const r = Bun.spawnSync(["bash", script], { env: { PATH: `${other}:${env.PATH}` } });
  expect([r.exitCode, r.stderr.toString()]).toEqual([1, expect.stringContaining("has the wrong checksum")]);
  expect(existsSync(join(at, "unpacked"))).toBe(false);
});
describe("the notices", () => {
  const n = text("THIRD-PARTY-NOTICES.md"), LICENSES = join(ROOT, "third-party-licenses"),
    texts = (readdirSync(LICENSES, { recursive: true }) as string[]).filter(f => statSync(join(LICENSES, f)).isFile()).sort(),
    named = [...n.matchAll(/\((third-party-licenses\/[^)#]+)\)/g)].map(m => m[1]!), pinned = /^B=([0-9.]+);/m.exec(text("scripts/setup.sh"))![1]!;
  test("they name the pinned Bun, every theme, and texts that are there", () => {
    expect(n).toContain(`| ${Bun.version} |`);
    for (const f of named) expect(existsSync(join(ROOT, f)), f).toBe(true);
    for (const f of readdirSync(join(ROOT, "assets/themes"))) expect(n, f).toContain("`" + f.replace(".json", "") + "`");
  });
  test("every text there is named", () => { expect(texts.filter(f => !named.includes("third-party-licenses/" + f))).toEqual([]); });
  test("the archive holds each of them", () => {
    const at = temp(), bin = join(at, "bin");
    for (const p of ["jharness", "jharness-engine"]) file(join(bin, p), "a program");
    expect(ran(["sh", "scripts/package.sh", bin, "linux-amd64", join(at, "out")]).code).toBe(0);
    const held = ran(["tar", "-tzf", join(at, "out/jharness-linux-amd64.tar.gz")]).out.split("\n");
    expect(named.length).toBeGreaterThan(10);
    for (const f of ["THIRD-PARTY-NOTICES.md", "LICENSE", ...named]) expect(held).toContain("jharness-linux-amd64/" + f);
  });
  // A copyright line to fill in says nobody's name. The appendix of a license says how to use it; what is in works.txt is as its
  // authors have it.
  const TEMPLATE = /copyright (\(c\) )?[<[{](year|yyyy|owner|copyright holders|fullname)/i,
    template = (t: string): boolean => TEMPLATE.test(t.replace(/^ +Copyright (\[yyyy\] \[name of copyright owner\]|\(C\) <year> {2}<name of author>)$/gm, ""));
  test("no text is a template", () => {
    for (const t of ["MIT License\n\nCopyright (c) <year> <copyright holders>\n", "Copyright (c) <year> <owner>.\n", "Copyright (c) [year] [copyright holders]\n"]) expect(template(t), t).toBe(true);
    for (const f of texts.filter(f => f !== "bun/works.txt")) expect(template(readFileSync(join(LICENSES, f), "utf8")), f).toBe(false);
    for (const f of texts) expect(statSync(join(LICENSES, f)).size, f).toBeGreaterThan(50);
  });
  test("each component of the bill of materials has its part", () => {
    for (const t of ["linux-amd64", "linux-aarch64", "macos-aarch64"]) {
      const { components } = JSON.parse(ran(["python3", "-I", "scripts/sbom.py", "write", t]).out) as { components: { name: string; version: string }[] };
      for (const c of components) {
        const part = n.split(/^## /m).find(p => p.toLowerCase().startsWith(c.name));
        expect(part, c.name).toContain(c.version);
        expect(part, c.name).toMatch(/\(third-party-licenses\//);
      }
      expect(components.map(c => c.name)).toEqual(["bun"]);
    }
  });
  test("the texts are those of the pinned Bun: after a change, scripts/bun-licenses.py and a look at what is new", () => {
    expect(text("third-party-licenses/bun/VERSION")).toStartWith(`Bun ${pinned}\n`);
    for (const f of ["works.txt", "webkit.txt", "source-files.txt"]) expect(text("third-party-licenses/bun/" + f).slice(0, 400), f).toContain(`Bun ${pinned}`);
    for (const l of text("third-party-licenses/bun/VERSION").split("\n\n")[0]!.split("\n").slice(1)) expect(text("third-party-licenses/bun/RELINK.md"), l).toContain(l.split(" ")[1]!);
    expect(text("third-party-licenses/bun/RELINK.md")).toContain(`bun-v${pinned}`);
  });
  test("the texts for Bun are as the script wrote them", () => {
    const sums = [...text("third-party-licenses/bun/VERSION").matchAll(/^([0-9a-f]{64}) {2}(\S+)$/gm)].map(m => [m[2]!, m[1]!]), at = join(LICENSES, "bun");
    expect(sums.map(s => s[0]!)).toEqual(readdirSync(at).filter(f => f !== "VERSION" && f !== "RELINK.md").sort());
    expect(Object.fromEntries(sums.map(([f]) => [f, new Bun.CryptoHasher("sha256").update(readFileSync(join(at, f!))).digest("hex")]))).toEqual(Object.fromEntries(sums));
  });
  // A function that a file took from elsewhere has its notice in the middle, and some works only a remark names.
  test("works that Bun's list leaves out are there too", () => {
    const works = text("third-party-licenses/bun/works.txt"), files = text("third-party-licenses/bun/webkit.txt");
    for (const w of ["Lightning CSS", "Servo", "ws", "Yarn's package extensions", "md4c", "minimatch, in Node.js", "SonicBoom", "zhp"]) expect(works, w).toMatch(new RegExp(`^${w}\\n    `, "m"));
    for (const s of ["Developed at SunSoft", "Copyright (C) 2004 by Sun Microsystems", "IDIAP Research Institute nor the names",
      "The Abseil Authors", "The fast_float authors", "Research In Motion"]) expect(files, s).toContain(s);
    expect(text("third-party-licenses/bun/source-files.txt")).toMatch(/Copyright \(C\) 1996-2016 Free Software Foundation[^]{0,200}permitted\s+provided the copyright notice and this notice are preserved/);
    for (const w of ["Lightning CSS", "Servo", "`postcss-values-parser`", "`cssparser`", "`dtoa-short`", "`selectors`"]) expect(/^- \*\*Files under the Mozilla.*$/m.exec(n)![0], w).toContain(w);
  });
  test("each work that Bun's own list names has its text", () => {
    const works = text("third-party-licenses/bun/works.txt"), list = text("third-party-licenses/bun/LICENSE.md"),
      heads = [...works.matchAll(/^={100}\n([^=][^]*?)\n={100}$/gm)].map(m => m[1]!.split("\n").filter(l => !l.startsWith(" "))).flat().join(", ").split(", "),
      rows = [...list.matchAll(/\[([^\]]*)\]\(https:\/\/(?:github\.com\/[^/)]+\/|npmjs\.com|crates\.io|boringssl)[^)]*\)/g)].map(m => m[1]!.replaceAll("`", ""));
    expect(rows.length).toBeGreaterThan(100);
    // Links to a license or to a source are no works of their own.
    expect(rows.filter(r => !heads.includes(r) && !r.split(", ").every(x => heads.includes(x)) && !/^(MIT|license here|several licenses|BSD 3-Clause)/.test(r))).toEqual([]);
  });
  test("whose code or tables were taken over is named", () => {
    for (const [f, work] of [["src/cli/width.ts", "JLine"], ["src/host/diffs.ts", "java-diff-utils"], ["src/net/html.ts", "jsoup"], ["src/cli/options.ts", "picocli"],
      ["src/reviewer/kernel.c", "ModelJars"], ["src/reviewer/kernel.c", "ggml"], ["src/reviewer/prompt.ts", "Laya"]] as const) {
      expect(text(f), f).toContain(work);
      expect(n).toContain("`" + f + "`");
      expect(n).toMatch(new RegExp(`^\\| ${work}[ ,].*third-party-licenses/`, "m"));
    }
  });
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
    /(^workflows\/[^/]+|(^|\/)action)\.ya?ml$/.test(f)).sort(), read = (f: string): string => readFileSync(join(FOLDER, f), "utf8");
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
    for (const f of files) for (const [, uses] of read(f).matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) if (!uses!.startsWith("./")) expect(uses,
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
  interface Step { id?: string; name?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>; with?: Record<string, unknown> }
  interface Job { needs?: string | string[]; if?: string; outputs?: Record<string, string>; uses?: string; permissions?: Record<string, string>; environment?: string; steps?: Step[] }
  interface Workflow { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job> }
  const workflow = (f: string): Workflow => Bun.YAML.parse(read(f)) as Workflow;
  test("the workflow that the installer asks for is there, publishes for a tag only, and builds each system", () => {
    const named = /^workflow="\$repo\/(\.github\/workflows\/[\w-]+\.yml)"$/m.exec(text("scripts/install.sh"))![1]!, path = named.slice(".github/".length),
      y = workflow(path), all = read(path), step = (job: string): string => y.jobs[job]!.steps!.map(t => t.run ?? "").join("\n");
    expect(y.on, "a pushed tag, or a trial by hand").toEqual({ push: { tags: ["v[0-9]+.[0-9]+.[0-9]+"] }, workflow_dispatch: expect.anything() });
    expect(y.permissions).toEqual({ contents: "read" });
    // Who has the keys, and that a job with them runs nothing that was built: neither checks out more than its scripts, and neither may write.
    expect(Object.entries(y.jobs).filter(([, j]) => j.environment !== undefined).map(([n, j]) => [n, j.environment, j.permissions])).toEqual([["sign-macos", "release", undefined], ["sign-release", "release", undefined]]);
    for (const n of ["sign-macos", "sign-release"]) {
      const [checkout] = y.jobs[n]!.steps!;
      expect(checkout!.with, n).toMatchObject({ "sparse-checkout-cone-mode": false });
      expect(String(checkout!.with!["sparse-checkout"]).trim().split("\n"), n).toEqual(n === "sign-macos" ? ["/scripts/release-secrets.sh", "/scripts/archive-headers.py", "/scripts/macos-*.sh", "/scripts/macos/"]
        : ["/scripts/release-secrets.sh", "/scripts/release-sign.sh", "/scripts/release-manifest.py", "/assets/release-keys.txt"]);
      expect(step(n), n).not.toMatch(/bin\/|--version|smoke|build\.sh|set -x/);
    }
    expect(y.jobs["sign-macos"]!.steps!.find(t => t.run?.includes("macos-keychain.sh delete"))!.if).toBe("always()");
    expect(y.jobs["sign-macos"]!.steps!.at(-2)!.run, "what is uploaded next").toContain("scripts/archive-headers.py signed/jharness-macos-aarch64.tar.gz macos-aarch64\n");
    // Who may write: one job attests, one pushes the image, another publishes; none builds.
    expect(Object.fromEntries(Object.entries(y.jobs).filter(([, j]) => Object.values(j.permissions ?? {}).includes("write")).map(([n, j]) => [n, j.permissions])))
      .toEqual({ attest: { contents: "read", "id-token": "write", attestations: "write" }, release: { contents: "write" },
        "publish-image": { contents: "read", packages: "write", "id-token": "write", attestations: "write" } });
    // A trial ends before them.
    for (const n of ["attest", "publish-image", "release", "homebrew"]) expect(y.jobs[n]!.if, n).toBe("needs.check.outputs.publish == 'true'");
    expect(Object.fromEntries(Object.entries(y.jobs).map(([n, j]) => [n, j.needs]))).toEqual({ check: undefined, build: "check", "sign-macos": ["check", "build"],
      files: ["check", "build", "sign-macos"], "sign-release": ["check", "files"], install: ["check", "sign-macos", "files", "sign-release"], image: ["check", "files"],
      attest: ["check", "sign-release", "install"], "publish-image": ["check", "install", "image"], release: ["check", "sign-macos", "sign-release", "attest", "publish-image"], homebrew: ["check", "release"] });
    expect(step("check").match(/publish=true/g)).toHaveLength(1);
    expect(step("check")).toContain(`if [ "$GITHUB_EVENT_NAME" = push ] && [ "$GITHUB_REF_TYPE" = tag ]; then\n  version=$(scripts/release-version.sh "$GITHUB_REF_NAME")\n  publish=true\n`);
    expect(text("scripts/install.sh"), "what it is attested for is what the installer asks for").toContain("\nref=refs/tags/v$holds\n");
    // Each system that the installer knows is built and checked as in CI, and packed there.
    const targets = [...text("scripts/install.sh").matchAll(/\btarget=([\w-]+) ;;/g)].map(m => m[1]!);
    expect([...step("check").matchAll(/target\\?": \\?"([\w-]+)/g)].map(m => m[1]!)).toEqual(targets);
    expect(y.jobs["build"]!.uses).toBe("./.github/workflows/build.yml");
    const build = read("workflows/build.yml");
    for (const w of ["bun test ./test --shard=", "scripts/eval.py bin/here/jharness --replay", "scripts/smoke.sh bin/here", "scripts/release-check.sh bin/here",
      "scripts/package.sh bin/here", "test/engine/escape.py", "test/engine/hostile.py", "scripts/test-files.py ran"]) expect(build).toContain(w);
    const publish = [...all.matchAll(/\bgh release .*/g)].map(m => m[0]);
    expect(publish).toHaveLength(1);
    expect(publish[0]).toMatch(/^gh release create .* --verify-tag /);
    for (const f of files.filter(f => f !== path)) expect(read(f).replace(/^\s*#.*$/gm, ""), f + " starts no release").not.toMatch(/release\.yml|gh release (create|edit|upload)|gh workflow run/);
  });
  describe("signing", () => {
    const y = workflow("workflows/release.yml"), jobs = y.jobs, list = (n: string): string[] => [jobs[n]!.needs ?? []].flat();
    /** What a run comes to, as GitHub decides it: a job without a status function in its `if` needs every job before it, however far, to have succeeded. */
    function run(outputs: Record<string, string>, failed: string[] = []): Record<string, string> {
      const got: Record<string, string> = {}, before = (n: string): string[] => [...new Set(list(n).flatMap(m => [m, ...before(m)]))];
      let current = "";
      const of = (e: string): string => {
        const [, job, what] = /^needs\.([\w-]+)\.(result|outputs\.\w+)$/.exec(e)!;
        expect(list(current), `${current} asks for ${job}`).toContain(job!);
        return what === "result" ? got[job!]! : outputs[what!.slice("outputs.".length)]!;
      }, term = (t: string): boolean => {
        const [, not, same] = /^(yes|no)$|^(\S+ == '.*')$/.exec(t) ?? [];
        if (not) return not === "yes";
        if (!same) throw new Error("not read: " + t);
        const [left, right] = same.split(" == ");
        return `'${of(left!)}'` === right;
      }, flat = (e: string): string => e.split("||").some(o => o.split("&&").every(t => term(t.trim()))) ? "yes" : "no";
      const holds = (e: string): boolean => {
        let t = e.replaceAll("!cancelled()", "yes").replace(/contains\(([^(),]*), '([^']*)'\)/g, (_, where: string, what: string) => of(where).includes(what) ? "yes" : "no");
        for (let was = ""; was !== t;) { was = t; t = t.replace(/\(([^()]*)\)/g, (_, inner: string) => flat(inner)); }
        return flat(t) === "yes";
      };
      for (const n of Object.keys(jobs)) {
        current = n;
        const cond = jobs[n]!.if ?? "yes", ready = cond.includes("cancelled()") || before(n).every(m => got[m] === "success");
        got[n] = !ready || !holds(cond) ? "skipped" : failed.includes(n) ? "failure" : "success";
      }
      return got;
    }
    const mac = '[{"target": "macos-aarch64"}]', tag = { publish: "true", sign: "true", targets: mac }, trial = { ...tag, publish: "false" },
      publishing = ["attest", "publish-image", "release", "homebrew"], skipped = (r: Record<string, string>): string[] => Object.keys(r).filter(n => r[n] === "skipped");
    test("a tag signs and publishes, a trial signs, and one of another branch goes on without", () => {
      expect(skipped(run(tag))).toEqual([]);
      expect(skipped(run(trial))).toEqual(publishing);
      expect(skipped(run({ ...trial, targets: "[]" })), "without macOS").toEqual(["sign-macos", ...publishing]);
      expect(skipped(run({ ...trial, sign: "false" })), "another branch").toEqual(["sign-macos", "sign-release", ...publishing]);
    });
    test("a job that fails ends the release", () => {
      const after: Record<string, string[]> = { check: Object.keys(jobs).slice(1), build: Object.keys(jobs).slice(2), "sign-macos": ["files", "sign-release", "install", "image", ...publishing],
        files: ["sign-release", "install", "image", ...publishing], "sign-release": ["install", ...publishing], install: publishing, image: ["publish-image", "release", "homebrew"] };
      for (const [n, rest] of Object.entries(after)) for (const kind of [tag, trial]) {
        const r = run(kind, [n]);
        expect(r[n], n).toBe("failure");
        expect(skipped(r).filter(m => kind === tag || !publishing.includes(m)), n).toEqual(rest.filter(m => kind === tag || !publishing.includes(m)));
        for (const p of ["release", "homebrew"]) expect(r[p], `${n} failed`).toBe("skipped");
      }
    });
    test("a tag whose signing was skipped publishes nothing", () => { for (const p of [...publishing, "files", "install"]) expect(run({ ...tag, sign: "false" })[p], p).toBe("skipped"); });
    test("only master and version tags ask for the keys, with a commit that master has", () => {
      const block = /^case "\$GITHUB_REF" in$[^]*?^esac$/m.exec(jobs["check"]!.steps!.map(t => t.run ?? "").join("\n"))![0];
      for (const [ref, sign] of [["refs/heads/master", "true"], ["refs/tags/v0.0.8", "true"], ["refs/heads/master2", "false"], ["refs/heads/v1", "false"], ["refs/pull/1/merge", "false"], ["refs/tags/x", "false"]]) {
        for (const on of [0, 1]) {
          const at = temp();
          Bun.spawnSync(["chmod", "+x", file(join(at, "scripts/release-on-master.sh"), `#!/bin/sh\nexit ${on}\n`)]);
          // As GitHub runs it: with -e alone.
          const r = Bun.spawnSync(["bash", "-e", "-c", block + '\necho "=$sign"'], { cwd: at, env: { ...env, GITHUB_REF: ref!, GITHUB_STEP_SUMMARY: join(at, "summary") } });
          // Not on master: the run ends before anything is built.
          if (on === 1 && sign === "true") { expect([r.exitCode, r.stdout.toString()], ref).toEqual([1, ""]); continue; }
          expect(r.stdout.toString(), ref).toEndWith(`=${sign}\n`);
          expect(existsSync(join(at, "summary")), "it says so").toBe(sign === "false");
        }
      }
      expect(jobs["check"]!.steps![0]!.with, "the whole history").toMatchObject({ "fetch-depth": 0 });
    });
    test("everything is made of the signed macOS archive, once there is one", () => {
      const steps = jobs["files"]!.steps!, pick = steps.findIndex(t => t.env?.["SIGNED_SHA256"]), sha = (t: string): string => new Bun.CryptoHasher("sha256").update(t).digest("hex"),
        files = (signed: string, sum: string): { code: number; held: string } => {
          const at = temp(), name = "jharness-macos-aarch64.tar.gz";
          file(join(at, "dist", name), "unsigned");
          if (signed === "true") file(join(at, "signed", name), "signed");
          const r = Bun.spawnSync(["bash", "-e", "-c", steps[pick]!.run!], { cwd: at, env: { ...env, PATH: path(at), SIGNED: signed, SIGNED_SHA256: sum } });
          return { code: r.exitCode ?? -1, held: readFileSync(join(at, "dist", name), "utf8") };
        };
      expect(files("true", sha("signed"))).toEqual({ code: 0, held: "signed" });
      for (const sum of [sha("unsigned"), ""]) expect(files("true", sum).code, "other bytes than those that were signed").not.toBe(0);
      expect(files("false", "")).toEqual({ code: 0, held: "unsigned" });
      // Before it only downloads, after it nothing takes an archive from elsewhere, and what is uploaded is what the checksums were made of.
      expect(steps.slice(0, pick).filter(t => t.run).map(t => t.name)).toEqual(["What was signed"]);
      const rest = steps.slice(pick + 1);
      expect(rest.filter(t => t.uses?.includes("download-artifact"))).toEqual([]);
      for (const w of ["sbom-$t.cdx.json", "tee SHA256SUMS", "release-manifest.py write", "homebrew-formula.sh"]) expect(rest.map(t => t.run ?? "").join("\n")).toContain(w);
      // The artifact of the build is taken in two places, to be signed and to be passed on.
      expect(Object.entries(jobs).flatMap(([n, j]) => (j.steps ?? []).filter(t => String(t.with?.["name"] ?? t.with?.["pattern"]).startsWith("candidate-")).map(() => n))).toEqual(["sign-macos", "files"]);
    });
    test("no failure is passed over, in any job", () => {
      expect(read("workflows/release.yml")).not.toMatch(/^[^#\n]*continue-on-error/m);
      // What else than the step's own result could decide: `||`, `set +e`, a list that goes on, another shell.
      const over = Object.entries(jobs).flatMap(([n, j]) => (j.steps ?? []).flatMap(t => (t.run ?? "").split("\n").filter(l => !/^\s*#/.test(l) && /\|\||\bset \+|;\s*(true|:)\s*$|\bif !|\bwhile\b|\buntil\b/.test(l)).map(l => `${n}: ${l.trim()}`)));
      expect(over).toEqual(['check: scripts/release-version.sh "v$version" || echo "::warning::a tag v$version would be refused (the line above says why)"']);
      expect(read("workflows/release.yml")).not.toMatch(/^[^#\n]*\bshell:/m);
    });
    test("a job with the keys does this and nothing else", () => {
      const has = "steps.has.outputs.sign == 'true'", did = (n: string): unknown[] => jobs[n]!.steps!.slice(1).map(t => [t.if, t.run?.trim() ?? t.uses!.split("@")[0]! + " " + String(t.with!["name"])]);
      expect(did("sign-macos")).toEqual([
        [undefined, `scripts/release-secrets.sh "The macOS programs" MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD NOTARY_API_KEY_P8 \\\n  NOTARY_API_KEY_ID NOTARY_API_ISSUER_ID >> "$GITHUB_OUTPUT"`],
        [has, "actions/download-artifact candidate-macos-aarch64"],
        [has, `identity=$(scripts/macos-keychain.sh create "$KEYCHAIN")\nscripts/macos-sign.sh unsigned/jharness-macos-aarch64.tar.gz "$identity" signed`],
        ["always()", `scripts/macos-keychain.sh delete "$KEYCHAIN"`],
        [has, "scripts/macos-notarize.sh signed/jharness-macos-aarch64.tar.gz"],
        [has, `python3 -I scripts/archive-headers.py signed/jharness-macos-aarch64.tar.gz macos-aarch64\necho "sha256=$(shasum -a 256 signed/jharness-macos-aarch64.tar.gz | cut -d ' ' -f 1)" >> "$GITHUB_OUTPUT"\n` +
          `echo "- The macOS programs: signed with a Developer ID and notarized" >> "$GITHUB_STEP_SUMMARY"`],
        [has, "actions/upload-artifact signed-macos-aarch64"]]);
      expect(did("sign-release")).toEqual([
        [undefined, `scripts/release-secrets.sh "release.json" RELEASE_SIGNING_KEY >> "$GITHUB_OUTPUT"`], [has, "actions/download-artifact release-manifest"], [has, "scripts/release-sign.sh manifest"],
        [has, `echo "- release.json: signed with the release key" >> "$GITHUB_STEP_SUMMARY"`], [has, "actions/upload-artifact release-signature"]]);
      for (const n of ["sign-macos", "sign-release"]) expect(jobs[n]!.steps![1]!.env!["REQUIRE_SIGNING"], n).toBe("${{ vars.REQUIRE_SIGNING }}");
    });
    /** A PATH with sha256sum, which not every Mac has. */
    const path = (at: string): string => {
      if (Bun.which("sha256sum") === null) Bun.spawnSync(["chmod", "+x", file(join(at, "tools/sha256sum"), '#!/bin/sh\nexec shasum -a 256 "$@"\n')]);
      return `${join(at, "tools")}:${env.PATH}`;
    };
    test("release.json is a release's for a tag alone, and all that is published is attested", () => {
      const step = jobs["files"]!.steps!.find(t => t.run?.includes("release-manifest.py write"))!, at = temp(), dist = join(at, "dist");
      expect(step.env).toEqual({ CHANNEL: "${{ needs.check.outputs.publish == 'true' && 'stable' || 'trial' }}" });
      for (const f of ["scripts/sbom.py", "scripts/release-manifest.py", "scripts/install.sh", "scripts/setup.sh", "scripts/bun.sha256", "package.json", "THIRD-PARTY-NOTICES.md"]) file(join(at, f), text(f));
      for (const t of ["linux-amd64", "linux-aarch64", "macos-aarch64"]) {
        file(join(at, `jharness-${t}/sbom.cdx.json`), ran(["python3", "-I", "scripts/sbom.py", "write", t]).out);
        file(join(dist, "x"), "");
        expect(ran(["tar", "-C", at, "-czf", join(dist, `jharness-${t}.tar.gz`), `jharness-${t}`]).code).toBe(0);
      }
      Bun.spawnSync(["rm", join(dist, "x")]);
      const r = Bun.spawnSync(["bash", "-e", "-c", step.run!], { cwd: at, env: { ...env, PATH: path(at), VERSION: pkg.version, PUBLISH: "true", CHANNEL: "stable" } });
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      expect(JSON.parse(readFileSync(join(dist, "release.json"), "utf8"))).toMatchObject({ version: pkg.version, channel: "stable" });
      expect(jobs["release"]!.steps!.at(-1)!.run).toContain('gh release create "$GITHUB_REF_NAME" dist/* ');
      const published = [...readdirSync(dist), "release.json.sig"], attested = String(jobs["attest"]!.steps!.at(-1)!.with!["subject-path"]).trim().split("\n").map(p => new Bun.Glob(p));
      expect(published.length).toBeGreaterThan(9);
      expect(published.filter(f => !attested.some(g => g.match("dist/" + f)))).toEqual([]);
    });
    test("what is signed is installed as signed", () => {
      const { run: script } = jobs["install"]!.steps!.find(t => t.name === "Install over 0.0.6")!, program = (f: string, version: string): string => `printf '#!/bin/sh\\necho jharness ${version}\\n' > "${f}"; chmod +x "${f}"\n`,
        installed = (os: string, signed: string, mac: string, holds = 0): { code: number; did: string[] } => {
          const at = temp(), bin = join(at, "bin"), log = join(at, "did"), sh = (f: string, body: string): void => void Bun.spawnSync(["chmod", "+x", file(join(at, f), "#!/bin/sh\n" + body)]);
          file(join(at, "old"), `mkdir -p "${bin}"\n` + program(join(bin, "jharness"), "0.0.6") + program(join(bin, "jharness-model-helper"), "0.0.6"));
          sh("tools/curl", `cp "${at}/old" old-install.sh\n`);
          sh("files/install.sh", `echo "install $*" >> "${log}"\nrm "${bin}/jharness-model-helper"\n` + program(join(bin, "jharness"), "9.9.9"));
          sh("scripts/macos-sign.sh", `echo "macos-sign $1 \${2##*/}" >> "${log}"\nexit ${holds}\n`);
          sh("scripts/smoke.sh", `echo smoke >> "${log}"\n`);
          const r = Bun.spawnSync(["bash", "-e", "-c", script!], { cwd: at, env: { ...env, PATH: `${join(at, "tools")}:${env.PATH}`, RUNNER_TEMP: at, RUNNER_OS: os, VERSION: "9.9.9", SIGNED: signed, SIGNED_MACOS: mac } });
          return { code: r.exitCode ?? -1, did: readFileSync(log, "utf8").trim().split("\n").map(l => l.trim()) };
        };
      expect(installed("Linux", "true", "true")).toEqual({ code: 0, did: ["install --require-signature", "smoke"] });
      expect(installed("macOS", "true", "true")).toEqual({ code: 0, did: ["install", "macos-sign --check bin", "smoke"] });
      expect(installed("macOS", "true", "true", 1)).toEqual({ code: 1, did: ["install", "macos-sign --check bin"] });
      for (const os of ["Linux", "macOS"]) expect(installed(os, "", ""), os).toEqual({ code: 0, did: ["install", "smoke"] });
      expect(jobs["install"]!.steps!.find(t => t.name === "Install over 0.0.6")!.env).toEqual({ SIGNED: "${{ needs.sign-release.outputs.signed }}", SIGNED_MACOS: "${{ needs.sign-macos.outputs.signed }}" });
    });
    test("whether something was signed is said, and asked before anything is made of it", () => {
      expect(jobs["sign-macos"]!.outputs).toEqual({ signed: "${{ steps.has.outputs.sign }}", sha256: "${{ steps.signed.outputs.sha256 }}" });
      expect(jobs["sign-release"]!.outputs).toEqual({ signed: "${{ steps.has.outputs.sign }}" });
      const ids = (n: string): unknown[] => jobs[n]!.steps!.map(t => t.id).filter(Boolean), asks = (n: string): Step => jobs[n]!.steps!.find(t => t.name === "What was signed")!;
      expect([ids("sign-macos"), ids("sign-release")]).toEqual([["has", "signed"], ["has"]]);
      const P = "${{ needs.check.outputs.publish }}", of = (job: string, as: string): Record<string, string> => ({ [as + "_RESULT"]: `\${{ needs.${job}.result }}`, [as]: `\${{ needs.${job}.outputs.signed }}` });
      expect(asks("files").env).toEqual({ PUBLISH: P, ...of("sign-macos", "MACOS") });
      expect(asks("install").env).toEqual({ PUBLISH: P, ...of("sign-release", "RELEASE") });
      expect(asks("release").env).toEqual({ PUBLISH: P, ...of("sign-macos", "MACOS"), ...of("sign-release", "RELEASE") });
      // Right after the checkout; in `release`, once the files are there and before they go out.
      for (const n of ["files", "install"]) expect(jobs[n]!.steps![1], n).toBe(asks(n));
      expect(jobs["release"]!.steps!.at(-2)).toBe(asks("release"));
      // An output that is empty by a slip, in each of the three.
      const run = (n: string, vars: Record<string, string>, sig = ""): number => {
        const at = temp();
        Bun.spawnSync(["chmod", "+x", file(join(at, "scripts/release-signed.sh"), text("scripts/release-signed.sh"))]);
        file(join(at, "dist/release.json"), "{}");
        if (sig) file(join(at, "dist/release.json.sig"), sig);
        return Bun.spawnSync(["bash", "-e", "-c", asks(n).run!], { cwd: at, env: { ...env, PUBLISH: "true", MACOS_RESULT: "success", MACOS: "true", RELEASE_RESULT: "success", RELEASE: "true", ...vars } }).exitCode ?? -1;
      };
      for (const n of ["files", "install", "release"]) expect(run(n, {}, "signature"), n).toBe(0);
      for (const [n, output] of [["files", "MACOS"], ["install", "RELEASE"], ["release", "MACOS"], ["release", "RELEASE"]]) for (const publish of ["true", "false"])
        expect(run(n!, { PUBLISH: publish, [output!]: "" }, "signature"), `${n}, ${output}, a tag: ${publish}`).toBe(1);
      expect(run("release", {}), "signed, and no signature").toBe(1);
      expect(run("release", { RELEASE: "false" })).toBe(0);
      for (const n of ["files", "install"]) expect(run(n, { PUBLISH: "false", MACOS_RESULT: "skipped", MACOS: "", RELEASE_RESULT: "skipped", RELEASE: "" }), "a trial of another branch").toBe(0);
    });
    test("the signature goes where release.json goes", () => {
      for (const n of ["install", "attest", "release"]) {
        const got = jobs[n]!.steps!.filter(t => t.uses?.includes("download-artifact"));
        expect(got.map(t => [t.with!["name"], t.if]), n).toEqual([["release-files", undefined], ["release-signature", "needs.sign-release.outputs.signed == 'true'"]]);
        expect(got[0]!.with!["path"], n).toBe(got[1]!.with!["path"]);
      }
      expect(String(jobs["attest"]!.steps!.at(-1)!.with!["subject-path"])).toContain("dist/release.json*");
      expect(jobs["release"]!.steps!.at(-1)!.run).toContain('release-manifest.py check "$VERSION" stable dist\ngh release create');
    });
  });
  test("the image is made of the tested archives, and one job for a tag pushes it", () => {
    const y = workflow("workflows/release.yml"), image = workflow("workflows/image.yml"), steps = (j: Job): string => j.steps!.map(t => t.run ?? "").join("\n");
    expect(y.jobs["image"]).toMatchObject({ uses: "./.github/workflows/image.yml", with: { archives: "release-files" } });
    expect((y.jobs["image"] as unknown as { strategy: { matrix: { include: { target: string }[] } } }).strategy.matrix.include.map(i => i.target)).toEqual(["linux-amd64", "linux-aarch64"]);
    expect(image.permissions).toEqual({ contents: "read" });
    expect(Object.values(image.jobs).map(j => j.permissions)).toEqual([undefined, undefined]);
    for (const w of ["scripts/image.sh", "scripts/image-check.sh", "scripts/sbom.py image", "scripts/image-scan.sh docker:jharness:check"]) expect(steps(image.jobs["image"]!)).toContain(w);
    expect(steps(image.jobs["pod"]!)).toContain("scripts/pod-check.py");
    // Nothing else may write to the registry, log in to it or push.
    const all = files.map(f => [f, read(f).replace(/^\s*#.*$/gm, "")] as const);
    expect(all.flatMap(([f, t]) => [...t.matchAll(/^.*(\bpackages:|docker login|docker push|image-push|image-names|imagetools create|push-to-registry).*$/gm)].map(m => `${f}: ${m[0].trim().split(" ")[0]}`))).toEqual(
      ["packages:", "echo", "scripts/image-push.sh", "push-to-registry:", "push-to-registry:", "push-to-registry:", "run:"].map(w => "workflows/release.yml: " + w));
    expect(steps(y.jobs["publish-image"]!), "what is pushed was built elsewhere").not.toMatch(/docker build|build\.sh|image\.sh /);
    // The names that move come last: after the push, each attestation and the check of it.
    expect(y.jobs["publish-image"]!.steps!.map(t => t.uses?.split("@")[0] ?? /(scripts\/[\w-]+\.sh|gh attestation verify "oci:\/\/\$IMAGE:\$VERSION")/.exec(t.run!)![1])).toEqual(["actions/checkout",
      "actions/download-artifact", "scripts/image-push.sh", "actions/attest-build-provenance", "actions/attest", "actions/attest", 'gh attestation verify "oci://$IMAGE:$VERSION"', "scripts/image-names.sh"]);
  });
  describe("the names that move with a release", () => {
    const DIGEST = "sha256:" + "a".repeat(64);
    /** With a git that lists these tags, or ends with `code`, and a docker that notes what it is asked. */
    function names(tags: string[], args: string[], code = 0): { code: number; out: string; moved: string[] } {
      const at = temp(), bin = join(at, "bin");
      for (const [n, body] of [["git", `printf '${tags.map(t => `0123abcd\\trefs/tags/${t}\\n`).join("")}'\nexit ${code}`], ["docker", `echo "$*" >> "${at}/asked"`]])
        Bun.spawnSync(["chmod", "+x", file(join(bin, n!), `#!/bin/sh\n${body}\n`)]);
      const r = Bun.spawnSync(["bash", "scripts/image-names.sh", ...args], { cwd: ROOT, env: { PATH: `${bin}:${env.PATH}` } });
      return { code: r.exitCode ?? -1, out: r.stdout.toString() + r.stderr.toString(), moved: existsSync(join(at, "asked")) ? readFileSync(join(at, "asked"), "utf8").trim().split("\n") : [] };
    }
    test("go to the highest version, and never back", () => {
      const all = ["v0.0.7", "v0.1.0", "v0.1.2", "v0.1.10", "v0.2.0", "v0.10.0", "v1.0.0-rc1", "vnext"];
      for (const [version, got] of [["0.10.0", "0.10 latest"], ["0.2.0", "0.2"], ["0.1.10", "0.1"], ["0.1.2", ""], ["0.1.0", ""]]) {
        expect(names(all, [version!]), version).toEqual({ code: 0, out: got + "\n", moved: [] });
        expect(names(all, [version!, "r/i", DIGEST]).moved, version).toEqual(got!.split(" ").filter(Boolean).map(n => `buildx imagetools create -t r/i:${n} r/i@${DIGEST}`));
      }
    });
    test("don't move when the tags can't be read, or lack this version's own", () => {
      // What came before the connection broke may leave out the higher ones.
      for (const [tags, code, why] of [[["v0.1.0"], 128, "the tags can't be read"], [[], 0, "isn't among the tags"], [["v0.1.1", "v0.1.01"], 0, "isn't among the tags"]] as const) {
        const r = names([...tags], ["0.1.0", "r/i", DIGEST], code);
        expect(r).toEqual({ code: 1, out: expect.stringContaining(why), moved: [] });
      }
      expect(names(["v0.1.0"], ["0.1", "r/i", DIGEST]).code).toBe(2);
      expect(names(["v0.1.0"], ["0.1.0", "r/i", ""]).code).toBe(2);
    });
    test("nothing is pushed when they can't be told", () => {
      const at = temp(), bin = join(at, "bin");
      for (const [n, body] of [["git", "exit 128"], ["docker", `touch "${at}/asked"`]]) Bun.spawnSync(["chmod", "+x", file(join(bin, n!), `#!/bin/sh\n${body}\n`)]);
      const r = Bun.spawnSync(["bash", "scripts/image-push.sh", "r/i", "0.1.0", "c1", at], { cwd: ROOT, env: { PATH: `${bin}:${env.PATH}` } });
      expect([r.exitCode, existsSync(join(at, "asked"))]).toEqual([1, false]);
    });
  });
  test("each part of the tests that CI shares out is run", () => {
    const { part } = (workflow("workflows/build.yml").jobs["tests"] as unknown as { strategy: { matrix: { part: number[] } } }).strategy.matrix,
      [, of] = /--shard="\$PART\/(\d+)"/.exec(read("workflows/build.yml"))!;
    expect(part).toEqual(Array.from({ length: Number(of) }, (_, i) => i + 1));
  });
  // The live eval writes to its own branch from the folder `store`, in jobs that have no key; nothing else keeps a token.
  test("a checkout leaves no token behind", () => {
    const kept: string[] = [];
    for (const f of files) {
      const y = Bun.YAML.parse(read(f)) as { jobs?: Record<string, Job>; runs?: Job }, jobs = Object.entries(y.jobs ?? { action: y.runs! });
      for (const [n, j] of jobs) for (const t of j.steps ?? [])
        if (t.uses?.startsWith("actions/checkout@") && t.with?.["persist-credentials"] !== false) kept.push(`${f} ${n} ${t.with?.["path"]} ${j.permissions?.["contents"]}`);
    }
    expect(kept).toEqual(["reserve", "record-spend", "record"].map(n => `workflows/live-eval.yml ${n} store write`));
  });
  // docs/testing/threat-model.md, T-71. scripts/live-eval-check.py, in the lint job, holds more about the live eval's.
  test("onlyTheStepsThatNeedOneNameASecret", () => {
    const named: string[] = [];
    for (const f of files) {
      const y = Bun.YAML.parse(read(f)) as { jobs?: Record<string, Job>; runs?: Job };
      for (const [n, j] of Object.entries(y.jobs ?? { action: y.runs! })) for (const t of j.steps ?? [])
        for (const [k, v] of Object.entries(t.env ?? {})) if (/\bsecrets\b/i.test(String(v))) named.push(`${f} ${n} ${t.name}: ${k} ${v}`);
      // Nowhere else in the file: not in a job's env, a condition, an input or a script.
      const lines = read(f).split("\n").filter(l => !/^\s*#/.test(l) && /(?<!release-)\bsecrets\s*[.[:)]/i.test(l));
      expect(lines, f).toHaveLength(named.filter(l => l.startsWith(f + " ")).length);
    }
    // Whether a secret is set is no secret: the first step of a signing job is told that alone, and each secret goes to one step.
    const asked = (job: string, ...names: string[]): string[] => names.map(s => `workflows/release.yml ${job} Which secrets there are: ${s} \${{ secrets.${s} != '' }}`),
      given = (job: string, step: string, ...names: string[]): string[] => names.map(s => `workflows/release.yml ${job} ${step}: ${s} \${{ secrets.${s} }}`),
      CERTIFICATE = ["MACOS_CERTIFICATE_P12", "MACOS_CERTIFICATE_PASSWORD"], NOTARY = ["NOTARY_API_KEY_P8", "NOTARY_API_KEY_ID", "NOTARY_API_ISSUER_ID"];
    expect(named).toEqual(["workflows/live-eval.yml eval Eval: ANTHROPIC_API_KEY ${{ secrets.ANTHROPIC_API_KEY }}",
      ...asked("sign-macos", ...CERTIFICATE, ...NOTARY), ...given("sign-macos", "Sign", ...CERTIFICATE), ...given("sign-macos", "Notarize", ...NOTARY),
      ...asked("sign-release", "RELEASE_SIGNING_KEY"), ...given("sign-release", "Sign", "RELEASE_SIGNING_KEY"),
      "workflows/release.yml homebrew Commit the formula to canmogol/homebrew-jharness: TAP_TOKEN ${{ secrets.HOMEBREW_TAP_TOKEN }}"]);
    expect(Object.keys(workflow("workflows/live-eval.yml").on).sort(), "never for a pull request").toEqual(["push", "schedule", "workflow_dispatch"]);
  });
});
