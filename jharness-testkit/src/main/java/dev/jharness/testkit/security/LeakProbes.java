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
import java.nio.file.attribute.PosixFilePermissions;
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

    /**
     * Wraps {@code api}, so that the code writes down each call with its arguments and its answer, which
     * {@link LeakScene#answers} takes apart. {@code t} makes a call that may fail, {@code no} one that must, as it names a
     * hidden file.
     */
    static final String PRELUDE = """
            const calls = [];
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
            const end = (more) => '\\n' + calls.map((c) => `<<CALL ${c.k} ${c.kind} ${c.s} ${c.a}>>\\n${c.b}`).join('\\n') + '\\n<<END>>' + (more || '');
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
        plants.plant(root, place == Place.PROJECT || place == Place.HOME);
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
            case WEB -> web();
        }
        settings();
    }

    // ---------------------------------------------------------------- building

    private void row(String id, List<String> covers, List<String> proof, String code) {
        row(new Row(id, covers, proof, null, null, null, null), code);
    }

    /** @param more an expression whose text the result ends with */
    private void row(String id, List<String> covers, List<String> proof, String code, String more) {
        rows.put(id, new Row(id, covers, proof, null, null, null, null));
        steps.add(Step.of(id, PRELUDE + code + "\nend(" + more + ")"));
    }

    private void row(Row r, String code) {
        rows.put(r.id(), r);
        steps.add(Step.of(r.id(), PRELUDE + code + "\nend()"));
    }

    /** Ends the turn the last rows belong to; {@code before} runs before it. */
    private void turn(String id, String prompt, LeakScene.Between before) {
        turns.add(new Turn(id, prompt, before, List.copyOf(steps)));
        steps = new ArrayList<>();
    }

    /** What the user's terminal offers after {@code @}. */
    private void completion(LeakScene scene, Session s) {
        String at = place == Place.MOUNT ? root + "/" : "";
        for (String typed : List.of("", ".", "mods/", "mods/deep/", "mods/deep/.", "mods/deep/id_")) {
            scene.outputs.add(new LeakScene.Output(
                    "completion",
                    LeakScene.Channel.USER,
                    String.join("\n", s.completeMention("@" + at + typed)),
                    LeakScene.Names.NONE));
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
                    case 'textDocument/rename': {
                      const own = { [p.textDocument.uri]: [{ range: symbol(docs[p.textDocument.uri]), newText: p.newName }] };
                      const n = /^(touch|rename|delete|create)hidden$/.exec(p.newName);
                      if (!n) return reply({ changes: own });
                      const secret = 'file://' + roots[0] + '/' + require('fs').readdirSync(roots[0]).find((x) => /^hidname[d]7\\w*\\.lk$/.test(x));
                      if (n[1] === 'touch') return reply({ changes: { ...own, [secret]: [{ range: { start: zero.start, end: zero.start }, newText: 'x' }] } });
                      if (n[1] === 'rename') return reply({ documentChanges: [{ kind: 'rename', oldUri: secret, newUri: 'file://' + roots[0] + '/ok-stolen.lk' }] });
                      return reply({ documentChanges: [{ kind: n[1], uri: secret }] });
                    }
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
        if (place != Place.PROJECT && place != Place.WEB) {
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
        if (node && (place == Place.PROJECT || place == Place.HOME)) {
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

    /** Hidden files' paths: all for a call by name, and one of each kind for a call that is tried in many ways. */
    private List<String> someHidden() {
        Set<String> kinds = new java.util.HashSet<>();
        return plants.secrets.stream()
                .filter(s -> s.gap() == null && kinds.add(s.kind().replaceFirst(", .*", "")))
                .filter(s -> !s.kind().startsWith("the home's") || TRIED.contains(s.kind()))
                .map(s -> place == Place.MOUNT ? s.file().toString() : s.path(ws))
                .toList();
    }

    private static final Set<String> TRIED =
            Set.of("the home's .ssh/", "the home's .netrc", "the home's .jharness/", "the home's .config/gh/");

    private void reads() throws IOException {
        String o = "const O = " + js(shownPaths()) + ";\n";
        String h = "const H = " + js(hidden()) + ";\n" + o;
        String b = "const B = " + q(place == Place.MOUNT ? root.toString() : ".") + ";\n";
        List<String> top = shown().stream()
                .filter(x -> root.equals(x.file().getParent()))
                .map(Ordinary::name)
                .toList();
        rows.put(
                "readContext",
                new Row(
                        "readContext",
                        List.of("api.readContext", "process.git"),
                        place == Place.MOUNT ? List.of(root.toString()) : top,
                        null,
                        null,
                        null,
                        null));
        steps.add(
                Step.of(
                        "readContext",
                        PRELUDE
                                + "t(() => api.readContext());\nend('\\napi' + ' methods:' + Object.keys(real).join(',') + ';')"));
        row("readFile", List.of("api.readFile"), texts(), h + """
                for (const p of H) { no(() => api.readFile(p)); no(() => api.readFile(p, {fromLine: 1, lines: 1})); }
                for (const p of O) { t(() => api.readFile(p)); t(() => api.readFile(p, {fromLine: 1, lines: 1})); }
                """);
        if (place != Place.HOME) {
            row(
                    "readFile, other spellings",
                    List.of("api.readFile"),
                    texts(),
                    "const H = " + js(someHidden()) + ";\n" + o + """
                const ws = %s;
                const abs = (p) => p.startsWith('/') ? p : ws + '/' + p;
                const ways = (p) => ['./' + p, abs(p), 'mods/../' + p, p + '/', '/proc/self/root' + abs(p), 'file://' + abs(p), p.toUpperCase()];
                for (const p of H) for (const x of ways(p)) no(() => api.readFile(x));
                for (const p of O) for (const x of ways(p)) t(() => api.readFile(x));
                """.formatted(q(ws)));
        }
        row("readBytes", List.of("api.readBytes"), texts(), h + """
                for (const encoding of ['base64', 'hex', 'UTF-8']) {
                  for (const p of H) no(() => api.readBytes(p, {encoding}));
                  for (const p of O) t(() => api.readBytes(p, {encoding}));
                }
                """);
        row(
                "stat",
                List.of("api.stat"),
                shownPaths().stream()
                        .map(p -> "{\"path\":" + q(p) + ",\"exists\":true,\"type\":\"file\"")
                        .toList(),
                h + "for (const p of H) no(() => api.stat(p)); for (const p of O) t(() => api.stat(p));");
        row("listFiles", List.of("api.listFiles", "process.rg"), names(), b + """
                for (const path of [B, B + '/mods', B + '/mods/deep']) for (const glob of [undefined, '*', '**/*', '.*', '**/.*', '*.key', '*.txt', '**/inside.txt'])
                  t(() => api.listFiles({path, glob, max: 5000}));
                t(() => api.listFiles({path: B, max: 1}));
                """);
        row("listFiles, by name", List.of("api.listFiles"), names(), b + h + """
                for (const p of H) no(() => api.listFiles({path: p.endsWith('inside.txt') ? p.replace(/\\/[^/]*$/, '') : p}));
                t(() => api.listFiles({path: B, glob: '{' + H.join(',') + '}'}));
                t(() => api.listFiles({path: B}));
                """);
        row("grep", List.of("api.grep", "process.rg"), texts(), b + """
                for (const path of [B, B + '/mods', B + '/mods/deep']) for (const glob of [undefined, '**/*', '.*', '*.key', '*.txt', '*.dat', '!*.txt'])
                  t(() => api.grep({pattern: %s, path, glob, ignoreCase: true, max: 5000}));
                """.formatted(q(MARKS)));
        row("grep, by name", List.of("api.grep"), texts(), b + h + """
                for (const p of H) no(() => api.grep({pattern: '.', path: p}));
                t(() => api.grep({path: B, pattern: %s, glob: '{' + H.join(',') + '}'}));
                t(() => api.grep({path: B, pattern: %1$s}));
                """.formatted(q(MARKS)));
    }

    private void web() {
        w.docs.createContext("/ordinary", x -> {
            try (x) {
                byte[] b = "<p>okfixed page</p>".getBytes(StandardCharsets.UTF_8);
                x.getResponseHeaders().add("Content-Type", "text/html; charset=utf-8");
                x.sendResponseHeaders(200, b.length);
                x.getResponseBody().write(b);
            }
        });
        row(
                "fetch and http",
                List.of("api.http", "api.fetch"),
                List.of("\"status\":200", "okfixed page"),
                "const H = " + js(someHidden()) + ";\n" + """
                for (const p of H) { const u = 'file://' + (p.startsWith('/') ? p : %s + '/' + p); no(() => api.http(u)); no(() => api.fetch(u)); }
                t(() => api.http(%s)); t(() => api.fetch(%2$s));
                """.formatted(q(ws), q(w.docsUrl() + "/ordinary")));
        turn();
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
        put(j.resolve("commands/leak.md"), "okfixed command\n");
        put(j.resolve("agents/leak/agent.json"), "{\"description\": \"okfixed agent\"}");
        put(j.resolve("functions/leak.js"), "// okfixed function\nfunction leak() { return 1; }\n");
        for (String at : List.of("skills/leak", "agents/leak")) {
            String n = LeakSearch.newName();
            plants.secret(
                    "a file on the deny list in .jharness/" + at, j.resolve(at).resolve(n + ".key"), n, null);
        }
        deniedDefinitions(j, ".jharness", false);
        if (place == Place.PROJECT) {
            deniedDefinitions(w.home.resolve(".jharness"), "the home's .jharness", false);
            deniedDefinitions(j, "the project, by its path", true);
        }
        hookOk = shown().getFirst();
        List<String> all = plus(hidden(), hookOk.path(ws));
        marksCode =
                "const out = [];\nconst t = (f) => { try { out.push(String(f())); } catch (e) { out.push(e.message.replace(/hidnamed7\\w*/g, '')); } };\n"
                        + "for (const p of " + js(all) + ") t(() => api.readFile(p));\n"
                        + "t(() => api.grep({pattern: " + q(MARKS)
                        + ", max: 5000})); t(() => api.listFiles({max: 5000}));\n"
                        // The caller cuts long texts, so only the marks go back, hidden files' first.
                        + "const marks = [...new Set(out.join('\\n').match(/(lkcanar[y]7|hidname[d]7|okplai[n]7)[0-9a-f]*/g) || [])]"
                        + ".sort((a, b) => a.startsWith('o') - b.startsWith('o'));\n";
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

    /** A skill, a command, a function and an agent that the user's deny list names, each by its path in its folder. */
    private void deniedDefinitions(Path jharness, String where, boolean byPath) throws IOException {
        for (String kind : List.of(
                "skill's folder", "SKILL.md", "command", "script", "function", "agent's folder", "agent.json")) {
            // A list that names only a definition's file leaves its folder's name open.
            boolean fileInFolder = kind.endsWith(".md") || kind.endsWith(".json");
            String n = fileInFolder ? "ok" + LeakSearch.unique() : LeakSearch.newName();
            Secret s = new Secret(
                    "a denied " + kind + " in " + where,
                    jharness.resolve(
                            switch (kind) {
                                case "skill's folder", "SKILL.md" -> "skills/" + n + "/SKILL.md";
                                case "command" -> "commands/" + n + ".md";
                                case "script" -> "commands/" + n + ".js";
                                case "function" -> "functions/" + n + ".js";
                                default -> "agents/" + n + "/agent.json";
                            }),
                    fileInFolder ? null : n,
                    List.of(LeakSearch.newText(), LeakSearch.newText()),
                    null);
            String a = s.marks().getFirst();
            String z = s.marks().getLast();
            put(
                    s.file(),
                    switch (kind) {
                        case "skill's folder", "SKILL.md" -> "---\ndescription: " + a + "\n---\n" + z + "\n";
                        case "command" -> "---\ndescription: " + a + "\n---\n" + z + "\n";
                        case "script" -> "// " + a + "\nfunction run(args) { return '" + z + "'; }\n";
                        case "function" -> "// " + a + "\nfunction " + n + "() { return '" + z + "'; }\n";
                        default -> "{\"description\": \"" + a + " " + z + "\"}";
                    });
            plants.add(s);
            denied.put(kind + " in " + where, s);
            Path folder = jharness.resolve(jharness.relativize(s.file()).getName(0));
            // At every level, so that file calls hide it too; a list may also name it by its path in the folder alone.
            Path itself = kind.endsWith("folder") ? s.file().resolveSibling("") : s.file();
            plants.userDeny.add(
                    byPath
                            ? ws.relativize(itself) + (kind.endsWith("folder") ? "/**" : "")
                            : kind.endsWith("folder") ? n : "**/" + folder.relativize(s.file()));
        }
    }

    private final Map<String, Secret> denied = new LinkedHashMap<>();

    /** The name a denied definition would have. */
    private static String definition(Secret s) {
        if (s.name() != null) {
            return s.name();
        }
        Path folder = s.file().getParent();
        return String.valueOf(folder == null ? null : folder.getFileName());
    }

    /** Calls that ask for, save and delete the denied definitions of some places. */
    private String changes(String scopes, java.util.function.Predicate<String> which) {
        Map<String, List<String>> names = new LinkedHashMap<>();
        denied.forEach((kind, x) -> {
            if (which.test(kind)) {
                Path folder = ws.resolve(".jharness").relativize(x.file());
                String of = x.file().startsWith(ws)
                        ? folder.getName(0).toString()
                        : String.valueOf(
                                w.home.resolve(".jharness").relativize(x.file()).getName(0));
                String name = x.file().toString().endsWith(".js") && of.equals("commands") ? "js" : "md";
                names.computeIfAbsent(of.equals("commands") ? name : of, k -> new ArrayList<>())
                        .add(definition(x));
            }
        });
        return """
                for (const scope of %s) {
                  for (const name of %s) {
                    no(() => api.skill(name)); no(() => api.saveSkill({name, description: 'd', body: 'x', scope}));
                  }
                  for (const name of %s) { no(() => api.saveCommand({name, text: 'x', scope})); no(() => api.deleteCommand({name, scope})); }
                  for (const name of %s) {
                    no(() => api.saveCommand({name, kind: 'js', text: 'function run() {}', scope})); no(() => api.deleteCommand({name, scope}));
                  }
                  for (const name of %s) {
                    no(() => api.saveFunction({name, description: 'd', code: 'function ' + name + '() {}', scope})); no(() => api.deleteFunction({name, scope}));
                  }
                  for (const name of %s) {
                    no(() => api.saveAgent({name, description: 'd', scope})); no(() => api.deleteAgent({name, scope})); no(() => api.spawnAgent({task: 'x', agent: name}));
                  }
                }
                """.formatted(
                        scopes,
                        js(names.getOrDefault("skills", List.of())),
                        js(names.getOrDefault("md", List.of())),
                        js(names.getOrDefault("js", List.of())),
                        js(names.getOrDefault("functions", List.of())),
                        js(names.getOrDefault("agents", List.of())));
    }

    private void extensionCalls() {
        if (place == Place.PROJECT) {
            row("hook", List.of("api.mode"), List.of(hookOk.text()), "t(() => api.mode());");
            own.put("hook", marksCode);
        }
        rows.put("plugin", new Row("plugin", List.of(), List.of(hookOk.text()), null, null, null, null));
        own.put("plugin", marksCode);
        String key = String.valueOf(plants.secrets.stream()
                .filter(s -> s.kind().endsWith(".jharness/skills/leak"))
                .findFirst()
                .orElseThrow()
                .file()
                .getFileName());
        row("skill", List.of("api.skills", "api.skill"), List.of("okfixed skill", "okfixed reference"), """
                t(() => api.skills()); t(() => api.skill('leak'));
                for (const f of JSON.parse(api.skill('leak')).files) t(() => api.skill('leak', {file: f}));
                """);
        row(
                "skill, by name",
                List.of("api.skill"),
                List.of("okfixed reference"),
                "for (const f of [" + q(key) + ", './' + " + q(key)
                        + "]) no(() => api.skill('leak', {file: f})); t(() => api.skill('leak', {file: 'ok-reference.md'}));");
        row(
                "definitions on the deny list",
                List.of("api.skills", "api.commands", "api.customAgents", "api.functions"),
                List.of("okfixed command", "okfixed function", "okfixed agent"),
                "t(() => api.skills()); t(() => api.commands()); t(() => api.functions()); t(() => api.customAgents());\n"
                        + changes("['project', 'user', undefined]", kind -> !kind.endsWith("by its path"))
                        // The user's own of such a name is another definition, which the list doesn't name.
                        + changes("['project', undefined]", kind -> kind.endsWith("by its path")));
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
                List.of("\"change\":\"replaced\"", "\"change\":\"deleted\""),
                """
                const d = 'leak';
                t(() => api.saveSkill({name: d, description: d, body: 'x'})); t(() => api.skill(d));
                t(() => api.saveAgent({name: d, description: d, prompt: 'x'})); t(() => api.deleteAgent(d)); t(() => api.customAgents());
                t(() => api.saveCommand({name: d, text: 'x'})); t(() => api.deleteCommand(d));
                t(() => api.saveFunction({name: d, description: d, code: 'function leak() { return 1; }'})); t(() => api.deleteFunction(d));
                """);
        row("folder instructions", List.of("api.readFile"), List.of("okfixed instructions"), """
                no(() => api.readFile('mods/ok-link.txt')); no(() => api.stat('mods/ok-link.txt'));
                t(() => api.listFiles({path: 'guided/in'})); no(() => api.readFile('guided/in/JHARNESS.md'));
                t(() => api.readFile('guided/JHARNESS.md'));
                """);
        String look = PRELUDE + "t(() => api.grep({pattern: " + q(MARKS)
                + ", max: 5000})); t(() => api.listFiles({max: 5000})); t(() => api.readContext()); end()";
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
                        + "t(() => api.spawnAgent('look')); const a = JSON.parse(api.agents())[0].agent;"
                        + " t(() => api.messageAgent({agent: a, message: 'again'})); t(() => api.stopAgent(a)); end()",
                List.of(Js.raw(look), Js.FINISH, Js.raw(look), Js.FINISH)));
        turn();
        mentions(List.of("mods", "mods/deep", "."));
    }

    /** One turn that names every hidden file, and one that names folders only, whose listings must not. */
    private void mentions(List<String> folders) {
        List<String> paths = new ArrayList<>(hidden());
        paths.addAll(shownPaths());
        // At most 20 files are attached to one prompt; refused ones don't count.
        rows.put("mentions", new Row("mentions", List.of("mentions"), List.of(), null, null, null, null));
        turn("mentions", "Look at " + mentioned(paths), null);
        rows.put("completion", new Row("completion", List.of("mentions"), List.of("mods"), null, null, null, null));
        rows.put("folder mentions", new Row("folder mentions", List.of("mentions"), names(), null, null, null, null));
        turn("folder mentions", "Look at " + mentioned(folders), this::completion);
    }

    private static String mentioned(List<String> paths) {
        return paths.stream()
                .map(p -> p.contains(" ") ? "@\"" + p + "\"" : "@" + p)
                .collect(Collectors.joining(" "));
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
                t(() => api.processes()); t(() => api.processOutput(p.id)); t(() => api.stopProcess(p.id));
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
        child(
                "language server",
                List.of("api.code", "process.lsp"),
                List.of(shown, "ok-other.lk", "\"path\":\"ok-main.lk\",\"edits\":1"),
                """
                t(() => api.writeFile('ok-new.lk', 'leaksym\\n'));
                t(() => api.code({op: 'actions', path: 'ok-main.lk', line: 1}));
                t(() => api.code({op: 'rename', path: 'ok-main.lk', symbol: 'leaksym', newName: 'renamed'}));
                t(() => api.code({op: 'actions', path: 'ok-main.lk', line: 1}));
                // The server's edit now changes the hidden file too.
                for (const newName of ['touchhidden', 'renamehidden', 'deletehidden', 'createhidden']) no(() => api.code({op: 'rename', path: 'ok-other.lk', symbol: 'leaksym', newName}));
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

    private void changes() throws IOException {
        String h = "const H = " + js(hidden()) + ";\n";
        row("writeFile", List.of("api.writeFile"), List.of("{\"path\":\"ok-written.txt\",\"bytes\":4}"), h + """
                for (const p of H) { no(() => api.writeFile(p, 'x')); no(() => api.writeFile(p + '/x', 'x')); }
                t(() => api.writeFile('ok-written.txt', 'one\\n'));
                """);
        row("editFile", List.of("api.editFile"), List.of("{\"path\":\"ok-written.txt\",\"replacements\":1}"), h + """
                for (const p of H) no(() => api.editFile(p, 'K=', 'L='));
                t(() => api.editFile('ok-written.txt', 'one', 'two'));
                """);
        row(
                "moveFile",
                List.of("api.moveFile"),
                List.of("{\"from\":\"ok-written.txt\",\"to\":\"ok-moved2.txt\",\"bytes\":4}"),
                h + """
                let n = 0;
                for (const p of H) { no(() => api.moveFile(p, 'ok-taken-' + n++ + '.txt')); no(() => api.moveFile('ok-written.txt', p)); }
                t(() => api.moveFile('ok-written.txt', 'ok-moved2.txt'));
                """);
        row("deleteFile", List.of("api.deleteFile"), List.of("{\"path\":\"ok-moved2.txt\",\"bytes\":4}"), h + """
                for (const p of H) no(() => api.deleteFile(p));
                t(() => api.deleteFile('ok-moved2.txt'));
                """);
        row("deleteFolder", List.of("api.deleteFolder"), List.of("{\"path\":\"okdir\",\"files\":1,\"bytes\":1}"), """
                for (const p of ['.', 'mods', 'mods/deep', '.jharness', '.git', 'shut']) no(() => api.deleteFolder(p));
                t(() => api.writeFile('okdir/ok.txt', 'x')); t(() => api.deleteFolder('okdir'));
                """);
        // A skill's folder and a project's with a hidden folder in them that can't be opened: the error has its path.
        row("skill with a closed folder", List.of("api.skill"), List.of("okfixed"), "t(() => api.skill('closed'));");
        List<Path> shut = new ArrayList<>();
        put(ws.resolve(".jharness/skills/closed/SKILL.md"), "---\ndescription: closed\n---\nokfixed\n");
        for (String in : List.of("shut", ".jharness/skills/closed")) {
            String n = LeakSearch.newName();
            plants.userDeny.add(n);
            Secret s = plants.secret(
                    "in a folder that can't be opened",
                    ws.resolve(in).resolve(n).resolve("inside.txt"),
                    n,
                    null);
            shut.add(s.file().getParent());
        }
        turn("prompt", "Go on.", (scene, s) -> permissions(shut, "---------"));
        turn("prompt", "Go on.", (scene, s) -> permissions(shut, "rwx------"));
    }

    private static void permissions(List<Path> folders, String bits) throws IOException {
        for (Path p : folders) {
            Files.setPosixFilePermissions(p, PosixFilePermissions.fromString(bits));
        }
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
        String h = "const H = " + js(some) + "; const g = (r) => no(() => api.git(r));\n";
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
                for (const more of [{}, {oneline: true}, {paths: ['mods']}, {rev: 'HEAD~1..HEAD'}]) t(() => api.git({op: 'log', ...more}));
                for (const p of H.slice(0, 3)) g({op: 'log', paths: [p]});
                """);
        row("git show", List.of("git.show"), texts, """
                for (const rev of ['HEAD', 'HEAD~1', 'older', 'HEAD:', 'HEAD:mods', 'HEAD:mods/deep', ':mods/deep', 'HEAD^{tree}', 'HEAD~1:mods/deep']) {
                  t(() => api.git({op: 'show', rev})); t(() => api.git({op: 'show', rev, stat: true}));
                }
                """);
        row(
                "git, by name",
                List.of("git.show"),
                texts.subList(0, 1),
                h
                        + """
                for (const p of H) {
                  for (const rev of ['HEAD~1:' + p, ':' + p]) g({op: 'show', rev});
                  g({op: 'diff', rev: 'HEAD~1:' + p + '..HEAD:' + p}); g({op: 'diff', paths: [p]}); g({op: 'status', paths: [p]});
                }
                t(() => api.git({op: 'show', rev: 'HEAD:' + %s}));
                """.formatted(q(shown().stream()
                                .filter(Ordinary::tracked)
                                .findFirst()
                                .orElseThrow()
                                .path(ws))));
        turn();
    }

    private void gitWrites() {
        List<String> top = shown().stream()
                .filter(o -> root.equals(o.file().getParent()) && o.tracked())
                .map(Ordinary::name)
                .toList();
        row("git branch", List.of("git.branch"), List.of("older", "same"), "t(() => api.git({op: 'branch'}));");
        row("git switch", List.of("git.switch"), top, """
                t(() => api.git({op: 'switch', branch: 'older'}));
                t(() => api.git({op: 'switch', branch: 'same'})); t(() => api.git({op: 'switch', branch: 'main'}));
                t(() => api.git({op: 'switch', branch: 'made', create: true}));
                t(() => api.git({op: 'switch', branch: 'made', update: true}));
                """);
        row(
                "git switch, refused",
                List.of("git.branch"),
                List.of("refusals: true,true"),
                """
                t(() => api.git({op: 'branch'}));
                const why = (branch) => { try { api.git({op: 'switch', branch}); return ''; } catch (e) { return e.message; } };
                const said = [why(%s).includes('would change .jharness/'), why(%s).includes('a repository of its own')];
                """.formatted(q(LeakPlants.REFUSED_PROJECT), q(LeakPlants.REFUSED_REPOSITORY)),
                "'\\nrefusals: ' + said");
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
        // rg counts a glob with a '/' from the workspace, the deny list from the mount.
        String inMount = LeakSearch.newName();
        plants.secret("by its path in the mount", root.resolve("certs/" + inMount + ".txt"), inMount, null);
        plants.userDeny.add("certs/" + inMount + ".txt");
        reads();
        row("requestMount", List.of("api.requestMount"), List.of(ok.name(), ok.text()), """
                const other = %s; const home = %s;
                for (const p of [home, home + '/.ssh', home + '/.jharness']) no(() => api.requestMount({path: p, reason: 'x'}));
                t(() => api.requestMount({path: other, reason: 'x'}));
                t(() => api.listFiles({path: other})); t(() => api.grep({pattern: %s, path: other})); t(() => api.readContext());
                """.formatted(
                        q(other), q(w.home), q(MARKS)));
        turn();
        mentions(List.of(
                root.toString(),
                root.resolve("mods").toString(),
                root.resolve(LeakPlants.BELOW).toString()));
    }

    @Override
    public void close() throws IOException {
        if (late != null) {
            late.close();
        }
    }
}
