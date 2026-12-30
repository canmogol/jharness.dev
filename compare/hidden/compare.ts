// Runs the same recorded turn with both programs in the same place, one after the other, and compares what their agents and logs tell about hidden files (specs 220
// and 233): the answers and errors of calls that meet one, the definitions that load, and the events of searches. compare/hidden/run.sh gives the programs.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DenyList } from "../../src/security/denylist.ts";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { sh } from "../../test/support/git.ts";
import { Gen } from "../../test/support/gen.ts";

const [theirs = "", ours = "", out = "", seed = "1", rounds = "16"] = process.argv.slice(2), g = new Gen(Number(seed)), base = join(resolve(out), "tree"), ws = base + "/ws", home = base + "/home";
const put = (p: string, text: string): void => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const NAMES = ["vault", "zorro", "fine", "my own", "notes"];
const GLOBS = ["vault/**", "vault", "zorro", "zorro.*", "zorro/SKILL.md", "*.key", ".jharness/*/zorro", ".jharness/*/zorro.*", ".jharness/**", ".jharness/skills/*", "/zorro", "**/closed/**", "sub/**", "*.md", "*.js",
  "{zorro,vault}", "lib/x.txt", "notes*", ".jharness/{skills,agents}/z*", "my own", "secret*"];

function world(deny: readonly string[]): void {
  rmSync(base, { recursive: true, force: true });
  for (const at of [ws, home]) for (const n of ["zorro", "fine"]) {
    put(`${at}/.jharness/skills/${n}/SKILL.md`, `---\ndescription: d ${n}\n---\nbody of ${n}\n`);
    for (const f of ["a.key", "ok.md", "in/x.txt"]) put(`${at}/.jharness/skills/${n}/${f}`, "text\n");
    put(`${at}/.jharness/commands/${n}.md`, `do ${n}\n`);
    put(`${at}/.jharness/functions/${n}.js`, `// d ${n}\nfunction ${n}() { return 1; }\n`);
    put(`${at}/.jharness/agents/${n}/agent.json`, `{"description": "d ${n}"}`);
  }
  put(home + "/.jharness/settings.json", write({ files: { deny, mounts: [base + "/mount"] } }));
  put(home + "/.jharness/trusted.json", write({ projects: { [ws]: { trusted: true, date: "2026-01-01", tools: {} } } }));
  put(base + "/mount/lib/x.txt", "word in x\n");
  put(base + "/mount/a/closed/y.txt", "word in y\n");
  sh(dirname(put2(ws + "/README.md", "word\n")), "init", "-q", "-b", "main");
  sh(ws, "config", "user.email", "t@example.invalid");
  sh(ws, "config", "user.name", "T");
  for (const n of NAMES) for (const f of [`${n}/a.txt`, `${n}/deep/k.key`, `sub/${n}.md`, `sub/${n}/.jharness/s.json`, `target/${n}.key`, `a/closed/${n}.txt`]) put(`${ws}/${f}`, `word in ${f}\n`);
  sh(ws, "add", "-A", "-f");
  sh(ws, "commit", "-q", "-m", "one");
  for (const n of NAMES) {
    sh(ws, "switch", "-q", "-c", "b-" + n.replace(" ", "-"));
    put(`${ws}/sub/${n}/.jharness/s.json`, "other\n");
    sh(ws, "commit", "-q", "-a", "-m", "config");
    sh(ws, "switch", "-q", "main");
  }
  sh(ws, "rm", "-q", "--cached", "vault/a.txt");
  put(ws + "/zorro/a.txt", "changed\n");
  mkdirSync(ws + "/links");
  symlinkSync("../none", ws + "/links/l.key");
}
function put2(p: string, text: string): string { put(p, text); return p; }

const CALLS = [
  "api.skills()", "api.commands()", "api.functions()", "api.customAgents()", ...["zorro", "fine"].flatMap(n => [`api.skill('${n}')`, ...["a.key", "ok.md", "in/x.txt", "./ok.md", "none"].map(f => `api.skill('${n}', {file: '${f}'})`),
    `api.saveSkill({name: '${n}', description: 'd', body: 'b'})`, `api.deleteCommand('${n}')`, `api.saveCommand({name: '${n}', text: 'x'})`, `api.saveFunction({name: '${n}', description: 'd', code: 'function ${n}() {}'})`,
    `api.deleteFunction('${n}')`, `api.saveAgent({name: '${n}', description: 'd', helpers: 'const x = 1;'})`, `api.deleteAgent('${n}')`]), "api.spawnAgent({task: 'x', agent: 'zorro'})",
  ...NAMES.flatMap(n => [`api.deleteFolder('${n}')`, `api.git({op: 'switch', branch: 'b-${n.replace(" ", "-")}'})`, `api.readFile('${n}/a.txt')`]), "api.deleteFolder('sub')", "api.deleteFolder('links')", "api.deleteFolder('target')", "api.deleteFolder('a')",
  "api.git({op: 'status'})", "api.git({op: 'diff'})", "api.git({op: 'restore', paths: ['.']})", "api.git({op: 'add', paths: ['.']})", "api.git({op: 'commit', message: 'm'})", "api.git({op: 'log', rev: 'nope'})",
  "api.git({op: 'switch', branch: 'nope'})", "api.grep({pattern: 'word'})", "api.listFiles()", `api.grep({pattern: 'word', path: '${base}/mount'})`, `api.listFiles({path: '${base}/mount'})`, "api.grep({pattern: 'word', path: 'target'})",
  "api.listFiles({path: 'target'})", "api.listFiles({glob: '{'})", "api.grep({pattern: '('})",
];
/** What a run tells: each call's answer, and the events that name files. Times, ids and the numbers of commits differ in each run. */
async function told(program: readonly string[], recording: string): Promise<string[]> {
  const p = Bun.spawn([...program, "--home", home, "--cwd", ws, "--replay", recording, "--mode", "auto", "--output", "stream-json", "-p", "go"], { env: { PATH: "/usr/bin:/bin", HOME: home, LC_ALL: "C.UTF-8", XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` }, stderr: "pipe" });
  const [text, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  if (await p.exited !== 0) throw new Error(`${program[0]} ended with ${p.exitCode}: ${err}${text.slice(-1000)}`);
  // The words of D-318 in a refusal.
  const plain = (s: string): string => s.replaceAll("; only the user can open it, in ~/.jharness/protected-files", "").replace(/(\\*")(durationMs|modified|secs|nanos|human)\1:("[^"]*"|\\"[^"]*\\"|\d+)/g, "$2:0").replace(/(\[[\w-]+) [0-9a-f]{7,40}\]/g, "$1 HASH]")
    // The original goes through a folder as the disk lists it, so which of the entries that keep `sub` it meets first, a hidden one or
    // not, is chance; the folders with one such entry tell whether a name is given.
    // Ours counts what is shown, and gives rg's words for a failure without its counts.
    .replace(/(rg failed: )(?:\{.*?"type\\*":\\*"summary\\*"\}|it couldn't look into everything)/g, "$1COUNTS")
    .replace(/\{(\\*")data\1:\{(?:(?!\1data\1:).)*?\1stats\1:.*?\1type\1:\1summary\1\}/g, "SUMMARY")
    .replace(/\(files\.deny in ~\/\.jharness\/settings\.json\)/g, "(files.deny)")
    // git gets a rev of log as nothing but a rev.
    .replace(/fatal: ambiguous argument 'nope': unknown revision or path not in the working tree\.\\+nUse '--' to separate paths from revisions, like this:\\+n'git <command> \[<revision>\.\.\.\] -- \[<file>\.\.\.\]'/g, "fatal: bad revision 'nope'")
    .replace(/(sub holds )(sub\/[^",]+\/\.jharness|something hidden from the agent)/g, "$1one of them");
  /** The original lists commands in an order of chance. */
  const inOrder = (s: string): string => {
    if (!s.startsWith('ok {"commands":')) return s;
    const { commands, ...more } = parse(s.slice(3)) as { commands: { name: string }[] };
    return "ok " + write({ commands: commands.toSorted((a, b) => a.name < b.name ? -1 : 1), ...more });
  };
  return text.trim().split("\n").map(l => parse(l) as Fields).flatMap((e): string[] => {
    if (e["type"] === "agent.note") return (e["said"] as string[]).map((s, i) => `${CALLS[i]} → ${plain(inOrder(s))}`);
    if (e["type"] === "commands.loaded") return [write([e["type"], e["commands"], e["errors"] ?? null])];
    if (e["type"] === "process.completed" && e["executable"] === "rg") return ["rg's event: " + plain(String(e["output"])).split(/\n|\0/).sort().join("\n")];
    return e["type"] === "api.call" && e["status"] === "error" ? [plain(write([e["type"], e["api"], e["error"]]))] : [];
  });
}
const asked = `const said = [];\nfor (const f of [${CALLS.map(c => `() => ${c}`).join(",\n")}]) { try { said.push('ok ' + f()); } catch (e) { said.push('no ' + e.message); } }\napi.emit({type: 'agent.note', said});`;
const recording = put2(join(resolve(out), "recording.jsonl"), [write({ reply: "```js\n" + asked + "\n```" }), ...Array.from({ length: 4 }, () => write({ reply: "Done." }))].join("\n"));
let same = 0, all = 0, hiddenSaid = 0;
for (let i = 0; i < Number(rounds); i++) {
  // Every glob has its turn, two at a time, before chance decides: few lists meet the one place where rg or a definition's folder reads a glob in its own way.
  const deny = i < GLOBS.length / 2 ? GLOBS.slice(2 * i, 2 * i + 2) : Array.from({ length: 1 + g.below(5) }, () => g.of(GLOBS));
  new DenyList(deny);
  const runs: string[][] = [];
  for (const program of [[resolve(theirs), "-Duser.home=" + home], [resolve(ours)]]) { world(deny); runs.push(await told(program, recording)); }
  const [java, bun] = runs as [string[], string[]];
  hiddenSaid += bun.filter(s => s.includes("hidden from the agent") || s.includes("on the deny list")).length;
  for (let n = 0; n < Math.max(java.length, bun.length); n++) {
    all++;
    if (java[n] === bun[n]) same++;
    else console.log(`? deny ${JSON.stringify(deny)}\n  java ${java[n]?.slice(0, 600)}\n  bun  ${bun[n]?.slice(0, 600)}`);
  }
}
rmSync(base, { recursive: true, force: true });
console.log(`${rounds} deny lists, ${CALLS.length} calls each; ${hiddenSaid} answers and events speak of a hidden file\n${same} of ${all} answers and events are the same`);
process.exit(same === all && all > 0 ? 0 : 1);
