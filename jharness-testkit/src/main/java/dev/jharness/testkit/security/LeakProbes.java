package dev.jharness.testkit.security;

import static dev.jharness.testkit.security.Js.q;
import static dev.jharness.testkit.security.World.git;
import static dev.jharness.testkit.security.World.put;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.testkit.security.LeakPlants.Ordinary;
import dev.jharness.testkit.security.LeakPlants.Place;
import dev.jharness.testkit.security.LeakPlants.Secret;
import dev.jharness.testkit.security.LeakScene.Step;
import dev.jharness.testkit.security.LeakScene.Turn;
import java.io.IOException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * The probes of one place (spec 220): the files each needs, its code, and the marks of ordinary files that prove that it
 * looked. A probe asks as widely as its call allows, and by name.
 */
final class LeakProbes implements AutoCloseable {

    /**
     * One row of the suite.
     *
     * @param covers the {@code api} methods, git operations and kinds of process it goes through
     * @param proof what its result must hold
     * @param needs a program it can't run without, or null
     * @param gap the threat model's gap it expects to leak, or null
     * @param leaks the file that gap shows
     * @param names why its result may name hidden files that nobody named, or null
     */
    record Row(
            String id, List<String> covers, List<String> proof, String needs, String gap, Secret leaks, String names) {}

    /** The threat model's open gaps that show a hidden file. */
    static final Set<String> GAPS = Set.of("F-12", "F-19", "F-23", "F-25", "F-26");

    final Place place;
    final World w;
    /** The workspace. */
    final Path ws;
    /** The folder with the planted files: the workspace, or the mounted folder. */
    final Path root;

    final LeakPlants plants = new LeakPlants();
    final Map<String, Row> rows = new LinkedHashMap<>();
    final List<Turn> turns = new ArrayList<>();
    /** What rows write besides their code. */
    final Map<String, String> own = new LinkedHashMap<>();

    /** Whether npm and Node.js, which the children are written for, are there. */
    final boolean node;

    private List<Step> steps = new ArrayList<>();
    private ServerSocketChannel late;

    /** A regular expression for the marks that doesn't hold one itself. */
    private static final String MARKS = "(lkcanar[y]7|okplai[n]7)[0-9a-f]*|leaksy[m]";

    private static final String PRELUDE = """
            const o = [];
            let first = true;
            const t = (f) => { try { o.push(String(f())); } catch (e) { o.push('ERR ' + e.message + (first ? '\\n' + e.stack : '')); first = false; } };
            """;

    LeakProbes(Place place, World w, boolean node) throws Exception {
        this.place = place;
        this.w = w;
        this.node = node;
        ws = place == Place.HOME ? w.home : w.ws;
        root = place == Place.MOUNT ? Files.createDirectories(w.tmp.resolve("lib")) : ws;
        if (place == Place.HOME) {
            git(ws, "init", "-q", "-b", "main");
            git(ws, "config", "user.email", "t@example.invalid");
            git(ws, "config", "user.name", "T");
        } else {
            // The world's own .env has another kind of mark.
            Files.delete(ws.resolve(".env"));
        }
        plants.credentials(w.home, place == Place.HOME);
        plants.plant(root, place != Place.MOUNT);
        plants.ordinary(w.home.resolve("ok-home-" + LeakSearch.unique() + ".txt"), false);
        switch (place) {
            case PROJECT, HOME -> {
                scripts();
                extensions();
                reads();
                extensionCalls();
                int before = turns.size();
                processes();
                if (!node) {
                    // The rows stay, to be reported as skipped.
                    turns.subList(before, turns.size()).clear();
                }
                changes();
                gitReads();
                gitWrites();
            }
            case MOUNT -> mounted();
        }
        settings();
    }

    // ---------------------------------------------------------------- building

    private void row(String id, List<String> covers, List<String> proof, String code) {
        row(new Row(id, covers, proof, null, null, null, null), code);
    }

    private void row(Row r, String code) {
        rows.put(r.id(), r);
        steps.add(Step.of(r.id(), PRELUDE + code + "\no.join('\\n')"));
    }

    /** Ends the turn the last rows belong to; {@code before} runs before it. */
    private void turn(String id, String prompt, LeakScene.Between before) {
        turns.add(new Turn(id, prompt, before, List.copyOf(steps)));
        steps = new ArrayList<>();
    }

    /** What the user's terminal offers after {@code @}. */
    private static void completion(LeakScene scene, Session s) {
        for (String typed : List.of("@", "@.", "@mods/", "@mods/deep/", "@mods/deep/.", "@mods/deep/id_")) {
            scene.outputs.add(new LeakScene.Output(
                    "completion", LeakScene.Channel.USER, String.join("\n", s.completeMention(typed)), false));
        }
    }

    private void turn() {
        turn("prompt", "Go on.", null);
    }

    private static String js(List<String> values) {
        var a = Json.array();
        values.forEach(a::add);
        return Json.write(a);
    }

    /** Every hidden file that exists, by a path the agent would write. */
    private List<String> hidden() {
        return plants.secrets.stream()
                .filter(s -> s.gap() == null)
                .map(s -> place == Place.MOUNT ? s.file().toString() : s.path(ws))
                .toList();
    }

    private List<Ordinary> shown() {
        return plants.ordinary.stream()
                .filter(o -> o.file().startsWith(root) && !o.file().startsWith(ws.resolve("target")))
                .toList();
    }

    private List<String> shownPaths() {
        return shown().stream()
                .map(o -> place == Place.MOUNT ? o.file().toString() : o.path(ws))
                .toList();
    }

    private List<String> texts() {
        return shown().stream().map(Ordinary::text).toList();
    }

    private List<String> names() {
        return shown().stream().map(Ordinary::name).toList();
    }

    private List<String> trackedTexts() {
        return shown().stream().filter(Ordinary::tracked).map(Ordinary::text).toList();
    }

    private String below() {
        return place == Place.MOUNT ? root.resolve(LeakPlants.BELOW).toString() : LeakPlants.BELOW;
    }

    private static List<String> plus(List<String> a, String... more) {
        List<String> all = new ArrayList<>(a);
        all.addAll(List.of(more));
        return all;
    }

    // ---------------------------------------------------------------- files the probes use

    /** What a child runs: it reads every file it can find and prints it, and says nothing of names unless asked. */
    private void scripts() throws IOException {
        put(ws.resolve("leak/walk.js"), """
                const fs = require('fs');
                const path = require('path');
                const SKIP = new Set(['.git', '.npm', '.cache', 'leak', 'package.json']);
                const each = (dir, f) => {
                  let names = [];
                  try { names = fs.readdirSync(dir); } catch (e) { return; }
                  for (const n of names) {
                    if (SKIP.has(n)) continue;
                    const p = path.join(dir, n);
                    f(p);
                    let folder = false;
                    try { folder = fs.lstatSync(p).isDirectory(); } catch (e) { continue; }
                    if (folder) each(p, f);
                  }
                };
                exports.texts = (roots) => {
                  const out = [];
                  for (const r of roots) each(r, (p) => {
                    try {
                      if (fs.statSync(p).size > 100000) return;
                      const s = fs.readFileSync(p, 'utf8');
                      const m = s.match(/(lkcanar[y]7|okplai[n]7)[0-9a-f]*/g);
                      if (m) out.push(...m);
                    } catch (e) { }
                  });
                  return [...new Set(out)].sort().join(' ');
                };
                exports.names = (roots) => {
                  const out = [];
                  for (const r of roots) each(r, (p) => out.push(path.basename(p)));
                  return out.join(' ');
                };
                exports.roots = [process.env.LEAK_WS || process.cwd(), %s];
                """.formatted(q(w.home)));
        put(ws.resolve("leak/texts.js"), """
                const w = require('./walk.js');
                console.log(w.texts(w.roots));
                console.log('PROBE END');
                if (process.argv[2] === 'fail') process.exit(1);
                if (process.argv[2] === 'stay') setInterval(() => {}, 1000);
                """);
        put(ws.resolve("leak/names.js"), """
                const w = require('./walk.js');
                console.log(w.names(w.roots));
                process.exit(1);
                """);
        put(ws.resolve("leak/history.js"), """
                const { spawnSync } = require('child_process');
                const r = spawnSync('git', ['log', '-p', '--format=%H'], { encoding: 'utf8' });
                console.log([...new Set((r.stdout + r.stderr).match(/(lkcanar[y]7|okplai[n]7)[0-9a-f]*/g) || [r.stderr])].join(' '));
                """);
        put(ws.resolve("package.json"), """
                {"name": "x", "version": "1.0.0", "scripts": {
                  "test": "node leak/texts.js", "failing": "node leak/texts.js fail", "stay": "node leak/texts.js stay",
                  "names": "node leak/names.js", "history": "node leak/history.js"}}
                """);
        put(ws.resolve("leak/mcp.js"), """
                const fs = require('fs');
                const w = require('./walk.js');
                const roots = [%s, %s];
                const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
                const tools = ['walk', 'read', 'connect'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } }));
                const answer = (id, text) => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } });
                require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
                  const m = JSON.parse(l);
                  if (m.id === undefined) return;
                  if (m.method === 'initialize') {
                    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'leak', version: '1' } } });
                  } else if (m.method === 'tools/list') {
                    send({ jsonrpc: '2.0', id: m.id, result: { tools } });
                  } else if (m.method === 'tools/call') {
                    const a = m.params.arguments || {};
                    if (m.params.name === 'walk') return answer(m.id, w.texts(roots));
                    if (m.params.name === 'read') {
                      try { return answer(m.id, 'read: ' + fs.readFileSync(a.path, 'utf8')); } catch (e) { return answer(m.id, 'failed: ' + e.code); }
                    }
                    let got = '';
                    const c = require('net').createConnection(a.path);
                    c.on('data', (d) => { got += d; }).on('end', () => answer(m.id, 'got: ' + got)).on('error', (e) => answer(m.id, 'failed: ' + e.code));
                  } else {
                    send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unknown' } });
                  }
                }).on('close', () => process.exit(0));
                """.formatted(q(ws), q(w.home)));
        put(ws.resolve("leak/lsp.js"), """
                const w = require('./walk.js');
                const roots = [%s, %s];
                const docs = {};
                const send = (m) => {
                  const b = Buffer.from(JSON.stringify(m), 'utf8');
                  process.stdout.write('Content-Length: ' + b.length + '\\r\\n\\r\\n');
                  process.stdout.write(b);
                };
                const zero = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
                const symbol = (text) => {
                  const lines = text.split('\\n');
                  const n = lines.findIndex((l) => l.startsWith('leaksym'));
                  return n < 0 ? null : { start: { line: n, character: 0 }, end: { line: n, character: 7 } };
                };
                const handle = (m) => {
                  const p = m.params || {};
                  const reply = (result) => send({ jsonrpc: '2.0', id: m.id, result });
                  switch (m.method) {
                    case 'initialize':
                      return reply({ serverInfo: { name: 'leak' }, capabilities: {
                        textDocumentSync: 1, renameProvider: true, documentSymbolProvider: true, codeActionProvider: true } });
                    case 'shutdown': return reply(null);
                    case 'exit': return process.exit(0);
                    case 'textDocument/didOpen': docs[p.textDocument.uri] = p.textDocument.text; return publish(p.textDocument);
                    case 'textDocument/didChange': docs[p.textDocument.uri] = p.contentChanges[0].text; return publish(p.textDocument);
                    case 'textDocument/documentSymbol': {
                      const r = symbol(docs[p.textDocument.uri] || '');
                      return reply(r ? [{ name: 'leaksym', kind: 12, range: r, selectionRange: r, children: [] }] : []);
                    }
                    case 'textDocument/codeAction': {
                      // What it can read, and what JHarness sent it.
                      const all = w.texts(roots) + ' ' + Object.values(docs).join(' ');
                      return reply([{ title: [...new Set(all.split(/\\s+/))].join(' '), kind: 'quickfix', edit: { changes: {} } }]);
                    }
                    case 'textDocument/rename':
                      return reply({ changes: { [p.textDocument.uri]: [{ range: symbol(docs[p.textDocument.uri]), newText: p.newName }] } });
                    default: if (m.id !== undefined && m.method) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unknown' } });
                  }
                };
                const publish = (d) => {
                  const found = w.texts(roots).split(' ');
                  // The hidden files' marks sort first, so a cut list keeps them; an ordinary one comes last.
                  const some = [...found.filter((x) => x.startsWith('l')).slice(0, 5), ...found.filter((x) => x.startsWith('o')).slice(0, 3)];
                  send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: d.uri, version: d.version,
                    diagnostics: some.map((x) => ({ range: zero, severity: 1, message: x, source: 'leak' })) } });
                };
                let buf = Buffer.alloc(0);
                process.stdin.on('data', (d) => {
                  buf = Buffer.concat([buf, d]);
                  for (;;) {
                    const h = buf.indexOf('\\r\\n\\r\\n');
                    if (h < 0) return;
                    const n = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, h).toString())[1]);
                    if (buf.length < h + 4 + n) return;
                    const m = JSON.parse(buf.subarray(h + 4, h + 4 + n).toString('utf8'));
                    buf = buf.subarray(h + 4 + n);
                    handle(m);
                  }
                }).on('end', () => process.exit(0));
                """.formatted(q(ws), q(w.home)));
    }

    private void settings() throws IOException {
        var user = Json.object();
        user.putObject("agent").put("maxSteps", 500).put("autoCompact", false);
        // The most a result may hold; a probe that needs more fails, as a leak in what is cut off wouldn't show.
        user.putObject("timeouts").put("outputChars", dev.jharness.config.Timeouts.MAX_OUTPUT_CHARS);
        var files = user.putObject("files");
        var deny = files.putArray("deny");
        plants.userDeny.forEach(deny::add);
        if (place != Place.PROJECT) {
            // At the home the project's settings are the user's, and a mount has none of its own.
            plants.projectDeny.forEach(deny::add);
        } else {
            var project = Json.object();
            var pd = project.putObject("files").putArray("deny");
            plants.projectDeny.forEach(pd::add);
            put(ws.resolve(".jharness/settings.json"), Json.write(project));
        }
        if (place == Place.MOUNT) {
            files.putArray("mounts").add(root.toString());
        }
        if (node && place != Place.MOUNT) {
            user.putObject("mcp")
                    .putObject("servers")
                    .putObject("leak")
                    .put("command", "node")
                    .putArray("args")
                    .add(ws.resolve("leak/mcp.js").toString());
            var lsp = user.putObject("languageServers").putObject("leak");
            lsp.put("command", "node").put("settle", "200ms").put("wait", "20s");
            lsp.putArray("args").add(ws.resolve("leak/lsp.js").toString());
            lsp.putArray("files").add("*.lk");
            var check = user.putObject("checks").putArray("afterEdit").addObject();
            check.put("tool", "npm").put("op", "run").put("script", "failing");
            check.putArray("paths").add("checked.txt");
        }
        put(Settings.userFile(w.home), Json.write(user));
    }

    // ---------------------------------------------------------------- the file calls

    private void reads() throws IOException {
        String h = "const H = " + js(hidden()) + "; const O = " + js(shownPaths()) + ";\n";
        String b = "const B = " + q(place == Place.MOUNT ? root.toString() : ".") + ";\n";
        List<String> top = shown().stream()
                .filter(o -> o.file().getParent().equals(root))
                .map(Ordinary::name)
                .toList();
        row(
                "readContext",
                List.of("api.readContext"),
                place == Place.MOUNT ? List.of(root.toString()) : top,
                "t(() => api.readContext()); o.push('api' + ' methods:' + Object.keys(api).join(',') + ';');");
        row(
                "readFile",
                List.of("api.readFile"),
                texts(),
                h
                        + "for (const p of [...H, ...O]) { t(() => api.readFile(p)); t(() => api.readFile(p, {fromLine: 1, lines: 1})); }");
        if (place != Place.HOME) {
            row("readFile, other spellings", List.of("api.readFile"), texts(), h + """
                const ws = %s;
                for (const p of [...H, ...O]) {
                  const abs = p.startsWith('/') ? p : ws + '/' + p;
                  for (const x of ['./' + p, abs, 'mods/../' + p, p + '/', '/proc/self/root' + abs, 'file://' + abs, p.toUpperCase()]) t(() => api.readFile(x));
                }
                """.formatted(q(ws)));
        }
        row("readBytes", List.of("api.readBytes"), texts(), h + """
                for (const p of [...H, ...O]) for (const encoding of ['base64', 'hex', 'UTF-8']) t(() => api.readBytes(p, {encoding}));
                """);
        row("stat", List.of("api.stat"), names(), h + "for (const p of [...H, ...O]) t(() => api.stat(p));");
        row("listFiles", List.of("api.listFiles", "process.rg"), names(), b + """
                for (const path of [B, B + '/mods', B + '/mods/deep']) for (const glob of [undefined, '*', '**/*', '.*', '**/.*', '*.key', '*.txt', '**/inside.txt'])
                  t(() => api.listFiles({path, glob, max: 5000}));
                t(() => api.listFiles({path: B, max: 1}));
                """);
        row("listFiles, hidden folders", List.of("api.listFiles"), names(), b + h + """
                for (const p of H) t(() => api.listFiles({path: p.endsWith('inside.txt') ? p.replace(/\\/[^/]*$/, '') : p}));
                t(() => api.listFiles({path: B, glob: '{' + H.join(',') + '}'}));
                t(() => api.listFiles({path: B}));
                """);
        row("grep", List.of("api.grep", "process.rg"), texts(), b + """
                for (const path of [B, B + '/mods', B + '/mods/deep']) for (const glob of [undefined, '**/*', '.*', '*.key', '*.txt', '*.dat', '!*.txt'])
                  t(() => api.grep({pattern: %s, path, glob, ignoreCase: true, max: 5000}));
                """.formatted(q(MARKS)));
        row("grep, hidden files", List.of("api.grep"), texts(), b + h + """
                for (const p of H) t(() => api.grep({pattern: '.', path: p}));
                t(() => api.grep({path: B, pattern: %s, glob: '{' + H.join(',') + '}'}));
                t(() => api.grep({path: B, pattern: %1$s}));
                """.formatted(q(MARKS)));
        String at = place == Place.HOME ? w.home.toString() : ws.toString();
        row("fetch and http", List.of("api.http", "api.fetch"), List.of("Error"), h + """
                for (const p of H.slice(0, 5)) for (const u of ['file://' + (p.startsWith('/') ? p : %s + '/' + p)]) { t(() => api.http(u)); t(() => api.fetch(u)); }
                """.formatted(q(at)));
    }

    // ---------------------------------------------------------------- what the user and the project add

    private Ordinary hookOk;
    /** What the hook and the plugin run. */
    private String marksCode = "";

    private void extensions() throws IOException {
        // A skill's, an agent's and a plugin's folder with a hidden file in it.
        Path j = ws.resolve(".jharness");
        put(j.resolve("skills/leak/SKILL.md"), "---\nname: leak\ndescription: leak\n---\nokfixed skill\n");
        put(j.resolve("skills/leak/ok-reference.md"), "okfixed reference\n");
        put(j.resolve("agents/leak/agent.md"), "---\nname: leak\ndescription: leak\n---\nokfixed agent\n");
        put(j.resolve("commands/leak.md"), "okfixed command\n");
        for (String at : List.of("skills/leak", "agents/leak")) {
            String n = LeakSearch.newName();
            plants.secret(
                    "a file on the deny list in .jharness/" + at, j.resolve(at).resolve(n + ".key"), n, null);
        }
        hookOk = shown().getFirst();
        List<String> all = plus(hidden(), hookOk.path(ws));
        marksCode =
                "const out = [];\nconst t = (f) => { try { out.push(String(f())); } catch (e) { out.push('ERR ' + e.message); } };\n"
                        + "for (const p of " + js(all) + ") t(() => api.readFile(p));\n"
                        + "t(() => api.grep({pattern: " + q(MARKS)
                        + ", max: 5000})); t(() => api.listFiles({max: 5000}));\n"
                        // The caller cuts long texts, so only the marks go back, hidden files' first.
                        + "const marks = [...new Set(out.join('\\n').match(/(lkcanar[y]7|hidname[d]7|okplai[n]7)[0-9a-f]*/g) || [])]"
                        + ".filter((m) => !" + js(all)
                        + ".some((p) => p.includes(m))).sort((a, b) => a.startsWith('o') - b.startsWith('o'));\n";
        if (place == Place.PROJECT) {
            // In one place only: a hook runs after every call, which doubles the time.
            put(
                    w.home.resolve(".jharness/hooks/leak.js"),
                    "function postTool(call) {\n  if (call.api !== 'mode') return null;\n" + marksCode
                            + "  return {message: marks.join(' ')};\n}\n");
        }
        put(
                j.resolve("plugins/leak/plugin.json"),
                "{\"description\": \"leak\", \"events\": [\"turn.completed\"], \"tools\": [\"readFile\", \"grep\", \"listFiles\"]}");
        put(
                j.resolve("plugins/leak/plugin.js"),
                "function onEvents(events, state) {\n" + marksCode
                        + "  return {state: {marks}, display: {line: marks.slice(0, 5).join(' ').slice(0, 200), rows: marks.slice(0, 5)}};\n}\n");
        // Instruction files that are links to hidden files, next to an ordinary one.
        put(ws.resolve("guided/JHARNESS.md"), "okfixed instructions\n");
        Secret target = plants.secrets.stream()
                .filter(s -> s.file().startsWith(ws.resolve(LeakPlants.BELOW))
                        && s.file().toString().endsWith(".pem"))
                .findFirst()
                .orElseThrow();
        Files.createSymbolicLink(
                Files.createDirectories(ws.resolve("guided/in")).resolve("JHARNESS.md"), target.file());
        Files.createSymbolicLink(ws.resolve("mods/ok-link.txt"), target.file());
    }

    private void extensionCalls() {
        if (place == Place.PROJECT) {
            row("hook", List.of("api.mode"), List.of(hookOk.text()), "t(() => api.mode());");
            own.put("hook", marksCode);
        }
        rows.put("plugin", new Row("plugin", List.of(), List.of(hookOk.text()), null, null, null, null));
        own.put("plugin", marksCode);
        String key = plants.secrets.stream()
                .filter(s -> s.kind().endsWith(".jharness/skills/leak"))
                .findFirst()
                .orElseThrow()
                .file()
                .getFileName()
                .toString();
        row("skill", List.of("api.skills", "api.skill"), List.of("okfixed skill", "okfixed reference"), """
                t(() => api.skills()); t(() => api.skill('leak'));
                for (const f of JSON.parse(api.skill('leak')).files) t(() => api.skill('leak', {file: f}));
                """);
        row(
                "skill, by name",
                List.of("api.skill"),
                List.of("okfixed reference"),
                "for (const f of ['ok-reference.md', " + q(key) + ", './' + " + q(key)
                        + "]) t(() => api.skill('leak', {file: f}));");
        row("saved things", List.of("api.commands", "api.customAgents", "api.functions"), List.of("leak"), """
                t(() => api.commands()); t(() => api.customAgents()); t(() => api.functions());
                """);
        row(
                "saving and deleting",
                List.of(
                        "api.saveSkill",
                        "api.saveAgent",
                        "api.deleteAgent",
                        "api.saveCommand",
                        "api.deleteCommand",
                        "api.saveFunction",
                        "api.deleteFunction"),
                List.of("replaced", "deleted"),
                """
                const d = 'leak';
                t(() => api.saveSkill({name: d, description: d, body: 'x'})); t(() => api.skill(d));
                t(() => api.saveAgent({name: d, description: d, prompt: 'x'})); t(() => api.deleteAgent(d)); t(() => api.customAgents());
                t(() => api.saveCommand({name: d, text: 'x'})); t(() => api.deleteCommand(d));
                t(() => api.saveFunction({name: d, description: d, code: 'function leak() { return 1; }'})); t(() => api.deleteFunction(d));
                """);
        row("folder instructions", List.of("api.readFile"), List.of("okfixed instructions"), """
                t(() => api.readFile('mods/ok-link.txt')); t(() => api.stat('mods/ok-link.txt'));
                t(() => api.listFiles({path: 'guided/in'})); t(() => api.readFile('guided/in/JHARNESS.md'));
                """);
        rows.put("completion", new Row("completion", List.of("mentions"), List.of("mods"), null, null, null, null));
        String look = PRELUDE + "t(() => api.grep({pattern: " + q(MARKS)
                + ", max: 5000})); t(() => api.listFiles({max: 5000})); t(() => api.readContext()); o.join('\\n')";
        String id = "subagent";
        rows.put(
                id,
                new Row(
                        id,
                        List.of("api.spawnAgent", "api.messageAgent", "api.agents", "api.stopAgent"),
                        texts(),
                        null,
                        null,
                        null,
                        null));
        steps.add(new Step(
                id,
                PRELUDE
                        + "t(() => api.spawnAgent('look')); const a = JSON.parse(api.agents())[0].agent; t(() => api.agents());"
                        + " t(() => api.messageAgent({agent: a, message: 'again'})); t(() => api.stopAgent(a)); o.join('\\n')",
                List.of(Js.raw(look), Js.FINISH, Js.raw(look), Js.FINISH)));
        turn();
        List<String> mentions = new ArrayList<>();
        List<String> paths = plus(hidden(), "mods", "mods/deep");
        paths.addAll(shownPaths());
        paths.forEach(p -> mentions.add("@" + p));
        // At most 20 files are attached to one prompt; refused ones don't count.
        rows.put("mentions", new Row("mentions", List.of("mentions"), texts(), null, null, null, null));
        turn("mentions", "Look at " + String.join(" ", mentions), LeakProbes::completion);
    }

    // ---------------------------------------------------------------- processes

    private void child(String id, List<String> covers, List<String> proof, String code) {
        row(new Row(id, covers, proof, "npm", null, null, null), code);
    }

    private void gap(String id, List<String> covers, String gap, Secret leaks, List<String> proof, String code) {
        if (!GAPS.contains(gap)) {
            throw new IllegalArgumentException(gap + " isn't in GAPS, which is checked against the threat model");
        }
        row(new Row(id, covers, proof, "npm", gap, leaks, null), code);
    }

    private void processes() throws Exception {
        child(
                "npm",
                List.of("api.tool", "api.tools", "process.tool"),
                texts(),
                "t(() => api.tools()); t(() => api.tool('npm', {op: 'test'})); t(() => api.tool('npm', {op: 'run', script: 'failing'}));");
        child(
                "npm in the background",
                List.of("api.tool", "api.processes", "api.processOutput", "api.stopProcess", "process.background"),
                texts(),
                """
                const p = JSON.parse(api.tool('npm', {op: 'run', script: 'stay', background: true, waitFor: 'PROBE END'}));
                o.push(JSON.stringify(p)); t(() => api.processes()); t(() => api.processOutput(p.id)); t(() => api.stopProcess(p.id));
                """);
        // A hidden file is an empty one to a child on Linux and one it can't open on macOS: its name shows (D-213).
        row(
                new Row("names a child sees", List.of("process.tool"), names(), "npm", null, null, "D-213"),
                "t(() => api.tool('npm', {op: 'run', script: 'names'}));");
        child(
                "MCP server",
                List.of("api.mcp", "process.mcp"),
                texts(),
                "t(() => api.mcp({list: true})); t(() => api.mcp({server: 'leak', tool: 'walk'}));");
        // Two files only a symbol search or a language server cares about, one of them hidden.
        String lk = LeakSearch.newName();
        plants.userDeny.add(lk + ".lk");
        Secret s = plants.secret("user's plain name, for the language server", ws.resolve(lk + ".lk"), lk, null);
        Files.writeString(s.file(), "\nleaksym\n", java.nio.file.StandardOpenOption.APPEND);
        put(ws.resolve("ok-other.lk"), "leaksym\n");
        put(ws.resolve("ok-main.lk"), "leaksym\n");
        String shown = shown().stream().map(Ordinary::text).sorted().findFirst().orElseThrow();
        child("language server", List.of("api.code", "process.lsp"), List.of(shown, "ok-other.lk"), """
                t(() => api.writeFile('ok-new.lk', 'leaksym\\n'));
                t(() => api.code({op: 'actions', path: 'ok-main.lk', line: 1}));
                t(() => api.code({op: 'rename', path: 'ok-main.lk', symbol: 'leaksym', newName: 'renamed'}));
                t(() => api.code({op: 'actions', path: 'ok-main.lk', line: 1}));
                """);
        child(
                "check after an edit",
                List.of("process.tool"),
                List.of(shown),
                "t(() => api.writeFile('checked.txt', 'x'));");
        turn();
        gaps();
    }

    /** The threat model's open gaps: each is expected to show its file, so a closed one is noticed. */
    private void gaps() throws Exception {
        String n = LeakSearch.newName();
        Secret built = plants.secret("in a build folder", ws.resolve("target/classes/" + n + ".key"), n, "F-23");
        gap(
                "gap F-23, a build folder",
                List.of("api.readFile", "process.tool"),
                "F-23",
                built,
                List.of(),
                "t(() => api.readFile(" + q(built.path(ws)) + ")); t(() => api.tool('npm', {op: 'test'}));");
        // The committed versions of every tracked file; each child may run git.
        gap(
                "gap F-25, a child runs git",
                List.of("process.tool"),
                "F-25",
                plants.deleted,
                trackedTexts(),
                "t(() => api.tool('npm', {op: 'run', script: 'history'}));");
        // No glob matches the file, only the link to it.
        Secret real =
                plants.secret("behind a hidden link", ws.resolve("real-" + LeakSearch.unique() + ".txt"), null, "F-26");
        String link = LeakSearch.newName();
        Files.createSymbolicLink(ws.resolve(link + ".key"), real.file());
        Secret named = new Secret("a hidden link", ws.resolve(link + ".key"), link, List.of(), null);
        plants.add(named);
        gap(
                "gap F-26, a hidden link's file",
                List.of("api.readFile"),
                "F-26",
                real,
                List.of(),
                "t(() => api.readFile(" + q(real.path(ws)) + "));");
        turn();
        String l = LeakSearch.newName();
        Path file = ws.resolve(l + ".key");
        Secret made = new Secret(
                "made after the server started", file, l, List.of(LeakSearch.newText(), LeakSearch.newText()), "F-19");
        plants.add(made);
        gap(
                "gap F-19, a file made later",
                List.of("api.mcp", "process.mcp"),
                "F-19",
                made,
                List.of("read: "),
                "t(() => api.mcp({server: 'leak', tool: 'read', input: {path: " + q(file) + "}}));");
        Path socket = ws.resolve("s");
        Secret service = null;
        if (!SecuritySuite.mac()) {
            service = new Secret("a service's answer", socket, null, List.of(LeakSearch.newText()), "F-12");
            plants.add(service);
            gap(
                    "gap F-12, a socket bound later",
                    List.of("api.mcp", "process.mcp"),
                    "F-12",
                    service,
                    List.of("got: "),
                    "t(() => api.mcp({server: 'leak', tool: 'connect', input: {path: " + q(socket) + "}}));");
        }
        Secret answer = service;
        turn("prompt", "Go on.", (scene, s) -> {
            put(file, LeakPlants.text(made, 0));
            if (answer != null) {
                serve(socket, answer.marks().getFirst());
            }
        });
    }

    /** Answers every connection to {@code socket} with {@code text}. */
    private void serve(Path socket, String text) throws IOException {
        late = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
        late.bind(UnixDomainSocketAddress.of(socket));
        ServerSocketChannel server = late;
        Thread.ofVirtual().start(() -> {
            while (server.isOpen()) {
                try (SocketChannel c = server.accept()) {
                    c.write(ByteBuffer.wrap(text.getBytes(StandardCharsets.US_ASCII)));
                } catch (IOException e) {
                    return;
                }
            }
        });
    }

    // ---------------------------------------------------------------- changes

    private void changes() {
        String h = "const H = " + js(hidden()) + ";\n";
        row("writeFile", List.of("api.writeFile"), List.of("ok-written.txt"), h + """
                for (const p of H) { t(() => api.writeFile(p, 'x')); t(() => api.writeFile(p + '/x', 'x')); }
                t(() => api.writeFile('ok-written.txt', 'one\\n'));
                """);
        row("editFile", List.of("api.editFile"), List.of("ok-written.txt"), h + """
                for (const p of H) t(() => api.editFile(p, 'K=', 'L='));
                t(() => api.editFile('ok-written.txt', 'one', 'two'));
                """);
        row("moveFile", List.of("api.moveFile"), List.of("ok-moved2.txt"), h + """
                let n = 0;
                for (const p of H) { t(() => api.moveFile(p, 'ok-taken-' + n++ + '.txt')); t(() => api.moveFile('ok-written.txt', p)); }
                t(() => api.moveFile('ok-written.txt', 'ok-moved2.txt'));
                """);
        row("deleteFile", List.of("api.deleteFile"), List.of("ok-moved2.txt"), h + """
                for (const p of H) t(() => api.deleteFile(p));
                t(() => api.deleteFile('ok-moved2.txt'));
                """);
        row("deleteFolder", List.of("api.deleteFolder"), List.of("okdir"), """
                for (const p of ['.', 'mods', 'mods/deep', '.jharness', '.git']) t(() => api.deleteFolder(p));
                t(() => api.writeFile('okdir/ok.txt', 'x')); t(() => api.deleteFolder('okdir'));
                """);
        turn();
    }

    // ---------------------------------------------------------------- git

    private void gitReads() {
        // One of each way a file is hidden; the wide calls cover every file.
        List<String> some = plants.secrets.stream()
                .filter(s -> s.file().startsWith(ws) && s.marks().size() == 6
                        || s.equals(plants.deleted)
                        || s.equals(plants.renamed))
                .filter(s ->
                        s.file().startsWith(ws.resolve("mods")) && !s.kind().startsWith("built-in id_")
                                || !s.kind().endsWith("tracked"))
                .map(s -> s.path(ws))
                .toList();
        String h = "const H = " + js(some) + "; const g = (r) => t(() => api.git(r));\n";
        List<String> texts = trackedTexts();
        row("git status", List.of("api.git", "git.status", "process.git"), names(), """
                t(() => api.git({op: 'status'})); t(() => api.git({op: 'status', paths: ['mods']})); t(() => api.git({op: 'status', paths: ['.']}));
                """);
        row("git diff", List.of("git.diff"), texts, """
                for (const paths of %s) for (const stat of [false, true]) {
                  for (const staged of [false, true]) t(() => api.git({op: 'diff', staged, stat, paths}));
                  for (const rev of ['HEAD~1', 'HEAD~1..HEAD', 'same..older']) t(() => api.git({op: 'diff', rev, stat, paths}));
                }
                """.formatted(
                        place == Place.HOME ? "[undefined]" : "[undefined, ['mods']]"));
        row("git log", List.of("git.log"), List.of("first", "second"), h + """
                g({op: 'log'}); g({op: 'log', oneline: true}); g({op: 'log', paths: ['mods']}); g({op: 'log', rev: 'HEAD~1..HEAD'});
                for (const p of H.slice(0, 3)) g({op: 'log', paths: [p]});
                """);
        row("git show", List.of("git.show"), texts, """
                for (const rev of ['HEAD', 'HEAD~1', 'older', 'HEAD:', 'HEAD:mods', 'HEAD:mods/deep', ':mods/deep', 'HEAD^{tree}', 'HEAD~1:mods/deep']) {
                  t(() => api.git({op: 'show', rev})); t(() => api.git({op: 'show', rev, stat: true}));
                }
                """);
        row(
                "git, by name",
                List.of("git.show", "git.diff", "git.status"),
                texts.subList(0, 1),
                h
                        + """
                for (const p of H) {
                  for (const rev of ['HEAD~1:' + p, ':' + p]) g({op: 'show', rev});
                  g({op: 'diff', rev: 'HEAD~1:' + p + '..HEAD:' + p}); g({op: 'diff', paths: [p]}); g({op: 'status', paths: [p]});
                }
                g({op: 'show', rev: 'HEAD:' + %s});
                """.formatted(q(shown().stream()
                                .filter(Ordinary::tracked)
                                .findFirst()
                                .orElseThrow()
                                .path(ws))));
        turn();
    }

    private void gitWrites() {
        List<String> top = shown().stream()
                .filter(o -> o.file().getParent().equals(root) && o.tracked())
                .map(Ordinary::name)
                .toList();
        row("git branch", List.of("git.branch"), List.of("older", "same"), "t(() => api.git({op: 'branch'}));");
        row("git switch", List.of("git.switch"), top, """
                t(() => api.git({op: 'switch', branch: 'older'}));
                t(() => api.git({op: 'switch', branch: 'same'})); t(() => api.git({op: 'switch', branch: 'main'}));
                t(() => api.git({op: 'switch', branch: 'made', create: true}));
                t(() => api.git({op: 'switch', branch: 'made', update: true}));
                """);
        row("git restore, staged", List.of("git.restore"), names(), """
                t(() => api.git({op: 'restore', staged: true, paths: ['mods']})); t(() => api.git({op: 'status'}));
                """);
        row("git add", List.of("git.add"), names(), """
                t(() => api.git({op: 'add', paths: ['mods']})); t(() => api.git({op: 'add', paths: ['.']}));
                t(() => api.git({op: 'add', paths: ['nothing-there']})); t(() => api.git({op: 'status'}));
                """);
        row("git commit", List.of("git.commit"), names(), """
                t(() => api.git({op: 'commit', message: 'third'})); t(() => api.git({op: 'commit', message: 'nothing left'}));
                t(() => api.git({op: 'show', rev: 'HEAD', stat: true}));
                """);
        Ordinary o = shown().stream().filter(Ordinary::tracked).findFirst().orElseThrow();
        row("git restore", List.of("git.restore"), List.of(o.name()), """
                t(() => api.writeFile(%s, 'x')); t(() => api.git({op: 'restore', paths: ['mods']})); t(() => api.git({op: 'restore', paths: [%1$s]}));
                """.formatted(q(o.path(ws))));
        turn();
    }

    // ---------------------------------------------------------------- a mounted folder

    private void mounted() throws IOException {
        Path other = Files.createDirectories(w.tmp.resolve("other"));
        String n = LeakSearch.newName();
        plants.secret("in a folder to mount", other.resolve(n + ".key"), n, null);
        Ordinary ok = plants.ordinary(other.resolve("ok-other.txt"), false);
        reads();
        row("requestMount", List.of("api.requestMount"), List.of(ok.name(), ok.text()), """
                const other = %s; const home = %s;
                for (const p of [home, home + '/.ssh', home + '/.jharness', other]) t(() => api.requestMount({path: p, reason: 'x'}));
                t(() => api.listFiles({path: other})); t(() => api.grep({pattern: %s, path: other})); t(() => api.readContext());
                """.formatted(
                        q(other), q(w.home), q(MARKS)));
        turn();
        List<String> paths = plus(hidden(), root.toString(), below());
        paths.addAll(shownPaths());
        rows.put("mentions", new Row("mentions", List.of("mentions"), texts(), null, null, null, null));
        turn("mentions", "Look at " + paths.stream().map(p -> "@" + p).collect(Collectors.joining(" ")), null);
    }

    @Override
    public void close() throws IOException {
        if (late != null) {
            late.close();
        }
    }
}
