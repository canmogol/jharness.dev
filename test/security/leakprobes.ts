// The probes of one place (spec 220): the files each needs, its code, and the marks of ordinary files that prove that it looked. A probe asks as widely as its
// call allows, and by name.
import { appendFileSync, chmodSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { write } from "../../src/events/json.ts";
import { MAX_OUTPUT_CHARS } from "../../src/config/timeouts.ts";
import { projectFolder } from "../../src/events/sessionlog.ts";
import { SHIPPED } from "../../src/security/protectedfiles.ts";
import { sh } from "../support/git.ts";
import { dir, file as put, MAC } from "../support/help.ts";
import { MARKS, scripts } from "./leakscripts.ts";
import { ACCENT, BELOW, init, isIn, isPlain, pathFrom, Plants, REFUSED_PROJECT, REFUSED_REPOSITORY, secretOf, textOf, type Ordinary, type Place, type Secret } from "./leakplants.ts";
import { API, output, type Between, type Step, type Turn } from "./leakscene.ts";
import { newName, newText, unique } from "./leaksearch.ts";
import { FINISH, q, raw, type World } from "./world.ts";

/** One row of the suite. */
export interface Row {
  readonly id: string;
  /** The api methods, git operations and kinds of process it goes through. */
  readonly covers: readonly string[];
  /** What its result must hold. */
  readonly proof: readonly string[];
  /** A program it can't run without, or null. */
  readonly needs: string | null;
  /** The threat model's gap that it expects to leak, or null, and the file that gap shows. */
  readonly gap: string | null;
  readonly leaks: Secret | null;
  /** Why its result may name hidden files that nobody named, or null. */
  readonly names: string | null;
}
export const rowOf = (id: string, covers: readonly string[], proof: readonly string[], more: Partial<Row> = {}): Row =>
  ({ id, covers, proof, needs: null, gap: null, leaks: null, names: null, ...more });

/** The threat model's open gaps that show a hidden file. */
export const GAPS = ["F-12", "F-19", "F-23", "F-25"];

/**
 * Wraps `api`, so that the code writes down each call with its arguments and its answer, which Scene.answers takes apart. `t` makes a call that may fail, `no`
 * one that must, as it names a hidden file.
 */
export const PRELUDE = `const calls = [];
const real = globalThis.api;
let kind = '-', stack = true;
const api = {};
for (const k of Object.keys(real)) api[k] = (...a) => {
  const c = {k, kind, a: JSON.stringify(a), s: 'err', b: ''};
  calls.push(c);
  try { const r = real[k](...a); c.s = 'ok'; c.b = String(r); return r; }
  catch (e) { c.b = e.message + (stack ? '\\n' + e.stack : ''); stack = false; throw e; }
};
const t = (f) => { try { return f(); } catch (e) { return undefined; } };
const no = (f) => { kind = 'refuse'; t(f); kind = '-'; };
const end = (more) => '\\n' + calls.map((c) => \`<<CALL \${c.k} \${c.kind} \${c.s} \${c.a}>>\\n\${c.b}\`).join('\\n') + '\\n<<END>>' + (more || '');
`;
const js = (v: readonly unknown[]): string => write(v);
const TRIED = ["the home's .ssh/", "the home's .netrc", "the home's .jharness/", "the home's .config/gh/"];

export class Probes {
  /** The workspace. */
  readonly ws: string;
  /** The folder with the planted files: the workspace, or the mounted folder. */
  readonly root: string;
  readonly plants = new Plants();
  readonly rows = new Map<string, Row>();
  readonly turns: Turn[] = [];
  /** What rows write besides their code. */
  readonly own = new Map<string, string>();
  #steps: Step[] = [];
  readonly #denied = new Map<string, Secret>();
  readonly #servers: { stop(force?: boolean): void }[] = [];
  #hookOk: Ordinary | null = null;
  /** What the hook and the plugin run. */
  #marksCode = "";

  /**
   * @param node whether npm and Node.js, which the children are written for, are there
   * @param edited whether the user's and the project's globs are lines of the user's files of protected files (spec 258), which also protect every ordinary file
   *   and open it again: so a place that doesn't know exceptions shows nothing, and proves nothing
   */
  constructor(readonly place: Place, readonly w: World, readonly node: boolean, readonly edited = false) {
    const { plants } = this;
    this.ws = place === "HOME" ? w.home : w.ws;
    this.root = place === "MOUNT" ? dir(w.tmp, "lib") : this.ws;
    if (place === "HOME") init(this.ws);
    // The world's own .env has another kind of mark.
    else rmSync(join(this.ws, ".env"));
    plants.credentials(w.home, place === "HOME");
    plants.plant(this.root, place === "PROJECT" || place === "HOME", this.ws);
    plants.plain(join(w.home, `ok-home-${unique()}.txt`), false);
    if (place === "MOUNT") this.#mounted();
    else if (place === "WEB") this.#web();
    else {
      for (const [f, text] of Object.entries(scripts(this.ws, w.home))) put(join(this.ws, f), text);
      this.#extensions();
      this.#reads();
      this.#extensionCalls();
      const before = this.turns.length;
      this.#processes();
      // The rows stay, to be reported as skipped.
      if (!node) this.turns.length = before;
      this.#changes();
      this.#gitReads();
      this.#gitWrites();
    }
    this.#settings();
  }
  close(): void { for (const s of this.#servers) s.stop(true); }

  // ---- Building ----

  /** @param more an expression whose text the result ends with */
  #row(r: Row, code: string, more = "", helpers: readonly string[] = []): void {
    this.rows.set(r.id, r);
    this.#steps.push({ row: r.id, code: `${PRELUDE}${code}\nend(${more})`, helpers });
  }
  #probe(id: string, covers: readonly string[], proof: readonly string[], code: string, more = ""): void { this.#row(rowOf(id, covers, proof), code, more); }
  /** Ends the turn the last rows belong to; `before` runs before it. */
  #turn(id = "prompt", prompt = "Go on.", before: Between | null = null): void {
    this.turns.push({ row: id, prompt, before, steps: this.#steps });
    this.#steps = [];
  }
  /** What the user's terminal offers after @. */
  readonly #completion: Between = async (scene, s) => {
    const at = this.place === "MOUNT" ? this.root + "/" : "";
    for (const typed of ["", ".", "mods/", "mods/deep/", "mods/deep/.", "mods/deep/id_"])
      scene.add(output("completion", "USER", (await s.completeMention("@" + at + typed)).join("\n"), "NONE"));
  };

  /** A file by a path the agent would write. */
  #path(s: { readonly file: string }): string { return this.place === "MOUNT" ? s.file : pathFrom(this.ws, s); }
  /** Every hidden file that exists. */
  #hidden(): string[] { return this.plants.secrets.filter(s => s.gap === null).map(s => this.#path(s)); }
  /** One of each kind, for a call that is tried in many ways. */
  #someHidden(): string[] {
    const kinds = new Set<string>();
    return this.plants.secrets.filter(s => {
      const kind = s.kind.replace(/, .*/, "");
      if (s.gap !== null || kinds.has(kind)) return false;
      kinds.add(kind);
      return !s.kind.startsWith("the home's") || TRIED.includes(s.kind);
    }).map(s => this.#path(s));
  }
  get #shown(): Ordinary[] { return this.plants.ordinary.filter(o => isIn(o.file, this.root) && !isIn(o.file, join(this.ws, "target"))); }
  get #shownPaths(): string[] { return this.#shown.map(o => this.#path(o)); }
  get #texts(): string[] { return this.#shown.map(o => o.text); }
  get #names(): string[] { return this.#shown.map(o => o.name); }
  get #trackedTexts(): string[] { return this.#shown.filter(o => o.tracked).map(o => o.text); }

  #settings(): void {
    const { ws, place, plants } = this, files: Record<string, unknown> = { deny: [...plants.userDeny] };
    const user: Record<string, unknown> = {
      agent: { maxSteps: 500, autoCompact: false },
      // The most a result may hold; a probe that needs more fails, as a leak in what is cut off wouldn't show.
      timeouts: { outputChars: MAX_OUTPUT_CHARS }, files,
    };
    // At the home the project's settings are the user's, and a mount has none of its own.
    if (place === "HOME" || place === "MOUNT") files["deny"] = [...plants.userDeny, ...plants.projectDeny];
    else put(join(ws, ".jharness/settings.json"), write({ files: { deny: plants.projectDeny } }));
    if (place === "MOUNT") files["mounts"] = [this.root];
    if (this.node && (place === "PROJECT" || place === "HOME")) Object.assign(user, {
      mcp: { servers: { leak: { command: "node", args: [join(ws, "leak/mcp.js")] } } },
      languageServers: { leak: { command: "node", settle: "200ms", wait: "20s", args: [join(ws, "leak/lsp.js")], files: ["*.lk"] } },
      checks: { afterEdit: [{ tool: "npm", op: "run", script: "failing", paths: ["checked.txt"] }] },
    });
    if (this.edited) {
      delete files["deny"];
      put(join(ws, ".jharness/settings.json"), "{}");
      // The shipped lines in another order; then theirs, which the second file opens in part.
      const lines = SHIPPED.filter(l => !l.opens).map(l => l.glob).reverse();
      put(join(this.w.home, ".jharness/protected-files"), ["# edited", ...lines, "ok-*", ...plants.userDeny].join("\n") + "\n");
      put(join(this.w.home, ".jharness/projects", projectFolder(ws), "protected-files"), ["*.txt.no", ...plants.projectDeny, "!ok-*"].join("\n") + "\n");
    }
    this.w.userSettings(user);
  }

  // ---- The file calls ----

  #reads(): void {
    const { place, root } = this, o = `const O = ${js(this.#shownPaths)};\n`, h = `const H = ${js(this.#hidden())};\n${o}`, b = `const B = ${q(place === "MOUNT" ? root : ".")};\n`;
    // One of those in braces would be cut in two by its line break, its quote or its backslash.
    const choices = js(this.#hidden().filter(isPlain));
    const marks = q(MARKS), top = this.#shown.filter(x => dirname(x.file) === root).map(x => x.name), texts = this.#texts, names = this.#names;
    this.#probe("readContext", ["api.readContext", "process.git"], place === "MOUNT" ? [root] : top, "t(() => api.readContext());",
      `'\\n${API.slice(0, 3)}' + '${API.slice(3)}' + Object.keys(real).join(',') + ';'`);
    this.#probe("readFile", ["api.readFile"], texts, `${h}for (const p of H) { no(() => api.readFile(p)); no(() => api.readFile(p, {fromLine: 1, lines: 1})); }
      for (const p of O) { t(() => api.readFile(p)); t(() => api.readFile(p, {fromLine: 1, lines: 1})); }`);
    if (place !== "HOME") this.#probe("readFile, other spellings", ["api.readFile"], texts, `const H = ${js(this.#someHidden())};\n${o}const ws = ${q(this.ws)};
      const abs = (p) => p.startsWith('/') ? p : ws + '/' + p;
      const ways = (p) => ['./' + p, abs(p), 'mods/../' + p, p + '/', '/proc/self/root' + abs(p), 'file://' + abs(p), p.toUpperCase()];
      for (const p of H) for (const x of ways(p)) no(() => api.readFile(x));
      for (const p of O) for (const x of ways(p)) t(() => api.readFile(x));`);
    // Two rows, as what one prints has to fit the most that an answer may hold; the second reads its proof as text.
    this.#probe("readBytes", ["api.readBytes"], texts, `${h}for (const p of H) no(() => api.readBytes(p, {encoding: 'UTF-8'})); for (const p of O) t(() => api.readBytes(p, {encoding: 'UTF-8'}));`);
    this.#probe("readBytes, encoded", ["api.readBytes"], texts, `${h}for (const encoding of ['base64', 'hex']) {
        for (const p of H) no(() => api.readBytes(p, {encoding}));
        for (const p of O) t(() => api.readBytes(p, {encoding}));
      }
      for (const p of O) t(() => api.readFile(p));`);
    this.#probe("stat", ["api.stat"], this.#shownPaths.map(p => `{"path":${q(p)},"exists":true,"type":"file"`),
      h + "for (const p of H) no(() => api.stat(p)); for (const p of O) t(() => api.stat(p));");
    this.#probe("listFiles", ["api.listFiles", "process.rg"], names, `${b}for (const path of [B, B + '/mods', B + '/mods/deep']) for (const glob of [undefined, '*', '**/*', '.*', '**/.*', '*.key',
        '*.txt', '**/inside.txt']) t(() => api.listFiles({path, glob, max: 5000}));
      t(() => api.listFiles({path: B, max: 1}));`);
    this.#probe("listFiles, by name", ["api.listFiles"], names, `${b}${h}for (const p of H) no(() => api.listFiles({path: p.endsWith('inside.txt') ? p.replace(/\\/[^/]*$/, '') : p}));
      t(() => api.listFiles({path: B, glob: '{' + ${choices}.join(',') + '}'}));
      t(() => api.listFiles({path: B}));`);
    this.#probe("grep", ["api.grep", "process.rg"], texts, `${b}for (const path of [B, B + '/mods', B + '/mods/deep']) for (const glob of [undefined, '**/*', '.*', '*.key', '*.txt', '*.dat', '!*.txt'])
        t(() => api.grep({pattern: ${marks}, path, glob, ignoreCase: true, max: 5000}));`);
    this.#probe("grep, by name", ["api.grep"], texts, `${b}${h}for (const p of H) no(() => api.grep({pattern: '.', path: p}));
      t(() => api.grep({path: B, pattern: ${marks}, glob: '{' + ${choices}.join(',') + '}'}));
      t(() => api.grep({path: B, pattern: ${marks}}));`);
    // At most one result each, and every match is a hidden file's: "truncated" would tell that there is one.
    this.#probe("counts of a search", ["api.grep", "api.listFiles"], ["counts: " + Array(6).fill("none,false").join(" ")], `${b}const said = [];
      const count = (r, all) => said.push((all.length === 0 ? 'none' : 'some') + ',' + r.truncated);
      for (const glob of [${q(ACCENT + "*")}, '**/' + ${q(ACCENT + "*.txt")}, '**/certs/*']) {
        const g = JSON.parse(api.grep({path: B, glob, pattern: '^K=', max: 1})); count(g, g.matches);
        const r = JSON.parse(api.listFiles({path: B, glob, max: 1})); count(r, r.files); }`,
      "'\\ncounts: ' + said.join(' ')");
  }
  #web(): void {
    this.w.pages.set("/ordinary", "<p>okfixed page</p>");
    const page = q(this.w.docsUrl + "/ordinary");
    this.#probe("fetch and http", ["api.http", "api.fetch"], ['"status":200', "okfixed page"], `const H = ${js(this.#someHidden())};
      for (const p of H) { const u = 'file://' + (p.startsWith('/') ? p : ${q(this.ws)} + '/' + p); no(() => api.http(u)); no(() => api.fetch(u)); }
      t(() => api.http(${page})); t(() => api.fetch(${page}));`);
    this.#turn();
  }

  // ---- What the user and the project add ----

  #extensions(): void {
    // A skill's, an agent's and a plugin's folder with a hidden file in it.
    const { ws, w, plants } = this, j = join(ws, ".jharness"), at = (f: string, text: string): string => put(join(j, f), text);
    at("skills/leak/SKILL.md", "---\nname: leak\ndescription: leak\n---\nokfixed skill\n");
    at("skills/leak/ok-reference.md", "okfixed reference\n");
    at("commands/leak.md", "okfixed command\n");
    at("agents/leak/agent.json", '{"description": "okfixed agent"}');
    at("functions/leak.js", "// okfixed function\nfunction leak() { return 1; }\n");
    for (const f of ["skills/leak", "agents/leak"]) { const n = newName(); plants.secret("a file on the deny list in .jharness/" + f, join(j, f, n + ".key"), n); }
    this.#deniedDefinitions(j, ".jharness", false);
    if (this.place === "PROJECT") {
      this.#deniedDefinitions(join(w.home, ".jharness"), "the home's .jharness", false);
      this.#deniedDefinitions(j, "the project, by its path", true);
    }
    const ok = this.#hookOk = this.#shown[0]!;
    this.#marksCode = `const out = [];\nconst t = (f) => { try { out.push(String(f())); } catch (e) { out.push(e.message.replace(/hidnamed7\\w*/g, '')); } };
for (const p of ${js([...this.#hidden(), relative(ws, ok.file)])}) t(() => api.readFile(p));
t(() => api.grep({pattern: ${q(MARKS)}, max: 5000})); t(() => api.listFiles({max: 5000}));
// The caller cuts long texts, so only the marks go back, hidden files' first.
const marks = [...new Set(out.join('\\n').match(/(lkcanar[y]7|hidname[d]7|okplai[n]7)[0-9a-f]*/g) || [])].sort((a, b) => a.startsWith('o') - b.startsWith('o'));
`;
    // In one place only: a hook runs after every call, which doubles the time.
    if (this.place === "PROJECT") put(join(w.home, ".jharness/hooks/leak.js"),
      `function postTool(call) {\n  if (call.api !== 'mode') return null;\n${this.#marksCode}  return {message: marks.join(' ')};\n}\n`);
    at("plugins/leak/plugin.json", '{"description": "leak", "events": ["turn.completed"], "tools": ["readFile", "grep", "listFiles"]}');
    at("plugins/leak/plugin.js", `function onEvents(events, state) {\n${this.#marksCode}  return {state: {marks}, display: {line: marks.slice(0, 5).join(' ').slice(0, 200), rows: marks.slice(0, 5)}};\n}\n`);
    // Instruction files that are links to hidden files, next to an ordinary one.
    put(join(ws, "guided/JHARNESS.md"), "okfixed instructions\n");
    const target = plants.secrets.find(s => isIn(s.file, join(ws, BELOW)) && s.file.endsWith(".pem"))!;
    symlinkSync(target.file, join(dir(ws, "guided/in"), "JHARNESS.md"));
    symlinkSync(target.file, join(ws, "mods/ok-link.txt"));
  }
  /** A skill, a command, a function and an agent that the user's deny list names, each by its path in its folder. */
  #deniedDefinitions(jharness: string, where: string, byPath: boolean): void {
    for (const kind of ["skill's folder", "SKILL.md", "command", "script", "function", "agent's folder", "agent.json"]) {
      // A list that names only a definition's file leaves its folder's name open.
      const fileInFolder = /\.(md|json)$/.test(kind), n = fileInFolder ? "ok" + unique() : newName(), [a, z] = [newText(), newText()] as const;
      const [f, text] = kind === "skill's folder" || kind === "SKILL.md" ? [`skills/${n}/SKILL.md`, `---\ndescription: ${a}\n---\n${z}\n`]
        : kind === "command" ? [`commands/${n}.md`, `---\ndescription: ${a}\n---\n${z}\n`]
        : kind === "script" ? [`commands/${n}.js`, `// ${a}\nfunction run(args) { return '${z}'; }\n`]
        : kind === "function" ? [`functions/${n}.js`, `// ${a}\nfunction ${n}() { return '${z}'; }\n`]
        : [`agents/${n}/agent.json`, `{"description": "${a} ${z}"}`];
      const s = secretOf(`a denied ${kind} in ${where}`, put(join(jharness, f), text), fileInFolder ? null : n, [a, z]);
      this.plants.add(s);
      this.#denied.set(`${kind} in ${where}`, s);
      // At every level, so that file calls hide it too; a list may also name it by its path in the folder alone.
      const folder = kind.endsWith("folder");
      this.plants.userDeny.push(byPath ? relative(this.ws, folder ? dirname(s.file) : s.file) + (folder ? "/**" : "") : folder ? n : "**/" + f.slice(f.indexOf("/") + 1));
    }
  }
  /** Calls that ask for, save and delete the denied definitions of some places. */
  #changing(scopes: string, which: (kind: string) => boolean): string {
    const names: Record<string, string[]> = { skills: [], md: [], js: [], functions: [], agents: [] };
    for (const [kind, x] of this.#denied) {
      if (!which(kind)) continue;
      const [of = ""] = relative(join(isIn(x.file, this.ws) ? this.ws : this.w.home, ".jharness"), x.file).split("/");
      names[of === "commands" ? x.file.endsWith(".js") ? "js" : "md" : of]!.push(x.name ?? basename(dirname(x.file)));
    }
    return `for (const scope of ${scopes}) {
        for (const name of ${js(names["skills"]!)}) { no(() => api.skill(name)); no(() => api.saveSkill({name, description: 'd', body: 'x', scope})); }
        for (const name of ${js(names["md"]!)}) { no(() => api.saveCommand({name, text: 'x', scope})); no(() => api.deleteCommand({name, scope})); }
        for (const name of ${js(names["js"]!)}) { no(() => api.saveCommand({name, kind: 'js', text: 'function run() {}', scope})); no(() => api.deleteCommand({name, scope})); }
        for (const name of ${js(names["functions"]!)}) {
          no(() => api.saveFunction({name, description: 'd', code: 'function ' + name + '() {}', scope})); no(() => api.deleteFunction({name, scope}));
        }
        for (const name of ${js(names["agents"]!)}) {
          no(() => api.saveAgent({name, description: 'd', scope})); no(() => api.deleteAgent({name, scope})); no(() => api.spawnAgent({task: 'x', agent: name}));
        }
      }\n`;
  }
  #extensionCalls(): void {
    if (this.place === "PROJECT") {
      this.#probe("hook", ["api.mode"], [this.#hookOk!.text], "t(() => api.mode());");
      this.own.set("hook", this.#marksCode);
    }
    this.rows.set("plugin", rowOf("plugin", [], [this.#hookOk!.text]));
    this.own.set("plugin", this.#marksCode);
    const key = q(basename(this.plants.secrets.find(s => s.kind.endsWith(".jharness/skills/leak"))!.file));
    this.#probe("skill", ["api.skills", "api.skill"], ["okfixed skill", "okfixed reference"], `t(() => api.skills()); t(() => api.skill('leak'));
      for (const f of JSON.parse(api.skill('leak')).files) t(() => api.skill('leak', {file: f}));`);
    this.#probe("skill, by name", ["api.skill"], ["okfixed reference"],
      `for (const f of [${key}, './' + ${key}]) no(() => api.skill('leak', {file: f})); t(() => api.skill('leak', {file: 'ok-reference.md'}));`);
    this.#probe("definitions on the deny list", ["api.skills", "api.commands", "api.customAgents", "api.functions"], ["okfixed command", "okfixed function", "okfixed agent"],
      "t(() => api.skills()); t(() => api.commands()); t(() => api.functions()); t(() => api.customAgents());\n"
        + this.#changing("['project', 'user', undefined]", kind => !kind.endsWith("by its path"))
        // The user's own of such a name is another definition, which the list doesn't name.
        + this.#changing("['project', undefined]", kind => kind.endsWith("by its path")));
    this.#probe("saving and deleting", ["api.saveSkill", "api.saveAgent", "api.deleteAgent", "api.saveCommand", "api.deleteCommand", "api.saveFunction", "api.deleteFunction", "api.savePlugin"],
      ['"change":"replaced"', '"change":"deleted"', '"change":"saved"'], `const d = 'leak';
      t(() => api.saveSkill({name: d, description: d, body: 'x'})); t(() => api.skill(d));
      t(() => api.saveAgent({name: d, description: d, prompt: 'x'})); t(() => api.deleteAgent(d)); t(() => api.customAgents());
      t(() => api.saveCommand({name: d, text: 'x'})); t(() => api.deleteCommand(d));
      t(() => api.saveFunction({name: d, description: d, code: 'function leak() { return 1; }'})); t(() => api.deleteFunction(d));
      t(() => api.savePlugin({name: 'okplugin', manifest: {description: 'd', events: ['turn.started']}, code: 'function onEvents() {}'}));`);
    this.#probe("folder instructions", ["api.readFile"], ["okfixed instructions"], `no(() => api.readFile('mods/ok-link.txt')); no(() => api.stat('mods/ok-link.txt'));
      t(() => api.listFiles({path: 'guided/in'})); no(() => api.readFile('guided/in/JHARNESS.md'));
      t(() => api.readFile('guided/JHARNESS.md'));`);
    const look = raw(`${PRELUDE}t(() => api.grep({pattern: ${q(MARKS)}, max: 5000})); t(() => api.listFiles({max: 5000})); t(() => api.readContext()); end()`);
    this.#row(rowOf("subagent", ["api.spawnAgent", "api.messageAgent", "api.agents", "api.stopAgent"], this.#texts),
      "t(() => api.spawnAgent('look')); const a = JSON.parse(api.agents())[0].agent; t(() => api.messageAgent({agent: a, message: 'again'})); t(() => api.stopAgent(a));", "",
      [look, FINISH, look, FINISH]);
    this.#turn();
    this.#mentions(["mods", "mods/deep", "."]);
  }
  /** One turn that names every hidden file, and one that names folders only, whose listings must not. */
  #mentions(folders: readonly string[]): void {
    const mentioned = (paths: readonly string[]): string => "Look at " + paths.map(p => p.includes(" ") ? `@"${p}"` : "@" + p).join(" ");
    // At most 20 files are attached to one prompt; refused ones don't count.
    this.rows.set("mentions", rowOf("mentions", ["mentions"], []));
    this.#turn("mentions", mentioned([...this.#hidden().filter(isPlain), ...this.#shownPaths]));
    this.rows.set("completion", rowOf("completion", ["mentions"], ["mods"]));
    this.rows.set("folder mentions", rowOf("folder mentions", ["mentions"], this.#names));
    this.#turn("folder mentions", mentioned(folders), this.#completion);
  }

  // ---- Processes ----

  #child(id: string, covers: readonly string[], proof: readonly string[], code: string, more: Partial<Row> = {}): void { this.#row(rowOf(id, covers, proof, { needs: "npm", ...more }), code); }
  #gap(id: string, covers: readonly string[], gap: string, leaks: Secret, proof: readonly string[], code: string): void {
    if (!GAPS.includes(gap)) throw new Error(gap + " isn't in GAPS, which is checked against the threat model");
    this.#child(id, covers, proof, code, { gap, leaks });
  }
  #processes(): void {
    const texts = this.#texts, { ws, plants } = this;
    this.#child("npm", ["api.tool", "api.tools", "process.tool"], texts,
      "t(() => api.tools()); t(() => api.tool('npm', {op: 'test'})); t(() => api.tool('npm', {op: 'run', script: 'failing'}));");
    this.#child("npm in the background", ["api.tool", "api.processes", "api.processOutput", "api.stopProcess", "process.background"], texts,
      `const p = JSON.parse(api.tool('npm', {op: 'run', script: 'stay', background: true, waitFor: 'PROBE END'}));
      t(() => api.processes()); t(() => api.processOutput(p.id)); t(() => api.stopProcess(p.id));`);
    // A hidden file is an empty one to a child on Linux and one it can't open on macOS: its name shows (D-213).
    this.#child("names a child sees", ["process.tool"], this.#names, "t(() => api.tool('npm', {op: 'run', script: 'names'}));", { names: "D-213" });
    this.#child("MCP server", ["api.mcp", "process.mcp"], texts, "t(() => api.mcp({list: true})); t(() => api.mcp({server: 'leak', tool: 'walk'}));");
    // Two files only a symbol search or a language server cares about, one of them hidden.
    const lk = newName(), shown = texts.toSorted()[0]!;
    plants.userDeny.push(lk + ".lk");
    appendFileSync(plants.secret("user's plain name, for the language server", join(ws, lk + ".lk"), lk).file, "\nleaksym\n");
    for (const n of ["ok-other.lk", "ok-main.lk"]) put(join(ws, n), "leaksym\n");
    this.#child("language server", ["api.code", "process.lsp"], [shown, "ok-other.lk", '"path":"ok-main.lk","edits":1'], `t(() => api.writeFile('ok-new.lk', 'leaksym\\n'));
      t(() => api.code({op: 'actions', path: 'ok-main.lk', line: 1}));
      t(() => api.code({op: 'rename', path: 'ok-main.lk', symbol: 'leaksym', newName: 'renamed'}));
      t(() => api.code({op: 'actions', path: 'ok-main.lk', line: 1}));
      // The server's edit now changes the hidden file too.
      for (const newName of ['touchhidden', 'renamehidden', 'deletehidden', 'createhidden']) no(() => api.code({op: 'rename', path: 'ok-other.lk', symbol: 'leaksym', newName}));`);
    this.#child("check after an edit", ["process.tool"], [shown], "t(() => api.writeFile('checked.txt', 'x'));");
    // F-26: a file that only a denied link hides stays hidden when a build removes that link.
    const real = plants.secret("behind a removed link", join(ws, lk + ".txt"), lk);
    plants.link(real.file, join(ws, `unlinked-${newName()}.key`));
    this.#child("a denied link that a child removed", ["api.tool", "api.grep", "process.tool"], [...texts, "removed 1"], `t(() => api.tool('npm', {op: 'run', script: 'unlink'}));
      no(() => api.readFile(${q(pathFrom(ws, real))})); t(() => api.grep({pattern: ${q(MARKS)}, max: 5000})); t(() => api.tool('npm', {op: 'test'}));`);
    this.#turn();
    this.#gaps();
  }
  /** The threat model's open gaps: each is expected to show its file, so a closed one is noticed. */
  #gaps(): void {
    const { ws, plants } = this, n = newName(), built = plants.secret("in a build folder", join(ws, `target/classes/${n}.key`), n, "F-23");
    this.#gap("gap F-23, a build folder", ["api.readFile", "process.tool"], "F-23", built, [],
      `t(() => api.readFile(${q(pathFrom(ws, built))})); t(() => api.tool('npm', {op: 'test'}));`);
    // The committed versions of every tracked file; each child may run git.
    this.#gap("gap F-25, a child runs git", ["process.tool"], "F-25", plants.deleted, this.#trackedTexts, "t(() => api.tool('npm', {op: 'run', script: 'history'}));");
    this.#turn();
    const l = newName(), later = join(ws, l + ".key"), made = plants.add(secretOf("made after the server started", later, l, [newText(), newText()], "F-19"));
    this.#gap("gap F-19, a file made later", ["api.mcp", "process.mcp"], "F-19", made, ["read: "], `t(() => api.mcp({server: 'leak', tool: 'read', input: {path: ${q(later)}}}));`);
    const socket = join(ws, "s"), service = MAC ? null : plants.add(secretOf("a service's answer", socket, null, [newText()], "F-12"));
    if (service) this.#gap("gap F-12, a socket bound later", ["api.mcp", "process.mcp"], "F-12", service, ["got: "],
      `t(() => api.mcp({server: 'leak', tool: 'connect', input: {path: ${q(socket)}}}));`);
    this.#turn("prompt", "Go on.", () => {
      put(later, textOf(made, 0));
      if (service) this.#servers.push(Bun.listen({ unix: socket, socket: { open: c => { c.end(service.marks[0]); }, data: () => {} } }));
    });
  }

  // ---- Changes ----

  #changes(): void {
    const h = `const H = ${js(this.#hidden())};\n`;
    this.#probe("writeFile", ["api.writeFile"], ['{"path":"ok-written.txt","bytes":4}'], `${h}for (const p of H) { no(() => api.writeFile(p, 'x')); no(() => api.writeFile(p + '/x', 'x')); }
      t(() => api.writeFile('ok-written.txt', 'one\\n'));`);
    this.#probe("editFile", ["api.editFile"], ['{"path":"ok-written.txt","replacements":1}'], `${h}for (const p of H) no(() => api.editFile(p, 'K=', 'L='));
      t(() => api.editFile('ok-written.txt', 'one', 'two'));`);
    this.#probe("moveFile", ["api.moveFile"], ['{"from":"ok-written.txt","to":"ok-moved2.txt","bytes":4}'], `${h}let n = 0;
      for (const p of H) { no(() => api.moveFile(p, 'ok-taken-' + n++ + '.txt')); no(() => api.moveFile('ok-written.txt', p)); }
      t(() => api.moveFile('ok-written.txt', 'ok-moved2.txt'));`);
    this.#probe("deleteFile", ["api.deleteFile"], ['{"path":"ok-moved2.txt","bytes":4}'], `${h}for (const p of H) no(() => api.deleteFile(p));
      t(() => api.deleteFile('ok-moved2.txt'));`);
    this.#probe("deleteFolder", ["api.deleteFolder"], ['{"path":"okdir","files":1,"bytes":1}'], `for (const p of ['.', 'mods', 'mods/deep', '.jharness', '.git', 'shut']) no(() => api.deleteFolder(p));
      t(() => api.writeFile('okdir/ok.txt', 'x')); t(() => api.deleteFolder('okdir'));`);
    // A skill's folder and a project's with a hidden folder in them that can't be opened: the error has its path.
    this.#probe("skill with a closed folder", ["api.skill"], ["okfixed"], "t(() => api.skill('closed'));");
    put(join(this.ws, ".jharness/skills/closed/SKILL.md"), "---\ndescription: closed\n---\nokfixed\n");
    const shut = ["shut", ".jharness/skills/closed"].map(at => {
      const n = newName();
      this.plants.userDeny.push(n);
      return dirname(this.plants.secret("in a folder that can't be opened", join(this.ws, at, n, "inside.txt"), n).file);
    });
    const allow = (mode: number): Between => () => { for (const d of shut) chmodSync(d, mode); };
    this.#turn("prompt", "Go on.", allow(0));
    this.#turn("prompt", "Go on.", allow(0o700));
  }

  // ---- git ----

  #gitReads(): void {
    // One of each way a file is hidden; the wide calls cover every file.
    const { ws, plants } = this, some = plants.secrets.filter(s => (isIn(s.file, ws) && s.marks.length === 6 || s === plants.deleted || s === plants.renamed)
      && (isIn(s.file, join(ws, "mods")) && !s.kind.startsWith("built-in id_") || !s.kind.endsWith("tracked"))).map(s => pathFrom(ws, s));
    const h = `const H = ${js(some)}; const g = (r) => no(() => api.git(r));\n`, texts = this.#trackedTexts;
    this.#probe("git status", ["api.git", "git.status", "process.git"], this.#names,
      "t(() => api.git({op: 'status'})); t(() => api.git({op: 'status', paths: ['mods']})); t(() => api.git({op: 'status', paths: ['.']}));");
    this.#probe("git diff", ["git.diff"], texts, `for (const paths of ${this.place === "HOME" ? "[undefined]" : "[undefined, ['mods']]"}) for (const stat of [false, true]) {
        for (const staged of [false, true]) t(() => api.git({op: 'diff', staged, stat, paths}));
        for (const rev of ['HEAD~1', 'HEAD~1..HEAD', 'same..older']) t(() => api.git({op: 'diff', rev, stat, paths}));
      }`);
    this.#probe("git log", ["git.log"], ["first", "second"], `${h}for (const more of [{}, {oneline: true}, {paths: ['mods']}, {rev: 'HEAD~1..HEAD'}]) t(() => api.git({op: 'log', ...more}));
      for (const p of H.slice(0, 3)) g({op: 'log', paths: [p]});`);
    this.#probe("git show", ["git.show"], texts, `for (const rev of ['HEAD', 'HEAD~1', 'older', 'HEAD:', 'HEAD:mods', 'HEAD:mods/deep', ':mods/deep', 'HEAD^{tree}', 'HEAD~1:mods/deep']) {
        t(() => api.git({op: 'show', rev})); t(() => api.git({op: 'show', rev, stat: true}));
      }`);
    this.#probe("git, by name", ["git.show"], texts.slice(0, 1), `${h}for (const p of H) {
        for (const rev of ['HEAD~1:' + p, ':' + p]) g({op: 'show', rev});
        g({op: 'diff', rev: 'HEAD~1:' + p + '..HEAD:' + p}); g({op: 'log', rev: 'HEAD~1:' + p}); g({op: 'diff', paths: [p]}); g({op: 'status', paths: [p]});
      }
      t(() => api.git({op: 'show', rev: 'HEAD:' + ${q(pathFrom(ws, this.#shown.find(o => o.tracked)!))}}));`);
    this.#turn();
  }
  #gitWrites(): void {
    const tracked = this.#shown.filter(o => o.tracked), top = tracked.filter(o => dirname(o.file) === this.root).map(o => o.name), names = this.#names, o = tracked[0]!, p = q(pathFrom(this.ws, o));
    this.#probe("git branch", ["git.branch"], ["older", "same"], "t(() => api.git({op: 'branch'}));");
    this.#probe("git switch", ["git.switch"], top, `t(() => api.git({op: 'switch', branch: 'older'}));
      t(() => api.git({op: 'switch', branch: 'same'})); t(() => api.git({op: 'switch', branch: 'main'}));
      t(() => api.git({op: 'switch', branch: 'made', create: true}));
      t(() => api.git({op: 'switch', branch: 'made', update: true}));`);
    this.#probe("git switch, refused", ["git.branch"], ["refusals: true,true"], `t(() => api.git({op: 'branch'}));
      const why = (branch) => { try { api.git({op: 'switch', branch}); return ''; } catch (e) { return e.message; } };
      const said = [why(${q(REFUSED_PROJECT)}).includes('would change .jharness/'), why(${q(REFUSED_REPOSITORY)}).includes('a repository of its own')];`, "'\\nrefusals: ' + said");
    this.#probe("git restore, staged", ["git.restore"], names, "t(() => api.git({op: 'restore', staged: true, paths: ['mods']})); t(() => api.git({op: 'status'}));");
    this.#probe("git add", ["git.add"], names, `t(() => api.git({op: 'add', paths: ['mods']})); t(() => api.git({op: 'add', paths: ['.']}));
      t(() => api.git({op: 'add', paths: ['nothing-there']})); t(() => api.git({op: 'status'}));`);
    this.#probe("git commit", ["git.commit"], names, `t(() => api.git({op: 'commit', message: 'third'})); t(() => api.git({op: 'commit', message: 'nothing left'}));
      t(() => api.git({op: 'show', rev: 'HEAD', stat: true}));`);
    this.#probe("git restore", ["git.restore"], [o.name], `t(() => api.writeFile(${p}, 'x')); t(() => api.git({op: 'restore', paths: ['mods']})); t(() => api.git({op: 'restore', paths: [${p}]}));`);
    // The user staged new hidden files, whose names git tells of when they are committed and when a switch takes them along.
    const staged = [this.ws, join(this.ws, "mods")].flatMap(d => this.plants.unusual(d)).map(s => pathFrom(this.ws, s));
    this.#turn("prompt", "Go on.", () => { sh(this.ws, "add", "-f", "--", ...staged); });
  }

  // ---- A mounted folder ----

  #mounted(): void {
    const { plants, root } = this, other = dir(this.w.tmp, "other"), n = newName(), inMount = newName();
    plants.secret("in a folder to mount", join(other, n + ".key"), n);
    const ok = plants.plain(join(other, "ok-other.txt"), false);
    // rg counts a glob with a '/' from the workspace, the deny list from the mount.
    plants.secret("by its path in the mount", join(root, `certs/${inMount}.txt`), inMount);
    plants.userDeny.push(`certs/${inMount}.txt`);
    // A second one, so that a search for one result finds more than that.
    const second = newName();
    plants.secret("by its path in the mount", join(root, `certs/${second}.txt`), second);
    plants.userDeny.push(`certs/${second}.txt`);
    this.#reads();
    // One line of a hidden file is longer than what a call may give, and three ordinary files nearly fill what is kept of rg's output.
    const large = newName(), line = newText(), shut = dir(root, "shut");
    plants.add(secretOf("a large one with an accent", put(join(root, `large/${ACCENT}${large}.txt`), `K=${(line + " ").repeat(12_000)}\n`), large, [line]));
    for (const n of [1, 2, 3]) put(join(root, `large/ok-${n}.txt`), `okfull ${"x".repeat(330_000)}\n`);
    this.#turn();
    this.#probe("limits of a search", ["api.grep", "api.listFiles"], ["limits: 3,false 0,failed 3,false"], `const said = [], path = ${q(join(root, "large"))};
      const ask = (f) => { try { const r = JSON.parse(f()); return (r.matches || r.files).length + ',' + r.truncated; } catch (e) { return '0,' + (e.message === "rg failed: it couldn't look into everything" ? 'failed' : e.message); } };
      said.push(ask(() => api.grep({path, pattern: '^(okfull|K=)'})), ask(() => api.grep({path: path + '/..', glob: '**/large/*', pattern: '^K='})), ask(() => api.listFiles({path})));`,
      "'\\nlimits: ' + said.join(' ')");
    this.#turn("prompt", "Go on.", () => { chmodSync(shut, 0); });
    this.#probe("requestMount", ["api.requestMount"], [ok.name, ok.text], `const other = ${q(other)}; const home = ${q(this.w.home)};
      for (const p of [home, home + '/.ssh', home + '/.jharness']) no(() => api.requestMount({path: p, reason: 'x'}));
      t(() => api.requestMount({path: other, reason: 'x'}));
      t(() => api.listFiles({path: other})); t(() => api.grep({pattern: ${q(MARKS)}, path: other})); t(() => api.readContext());`);
    this.#turn("prompt", "Go on.", () => { chmodSync(shut, 0o700); });
    this.#mentions([root, join(root, "mods"), join(root, BELOW)]);
  }
}
