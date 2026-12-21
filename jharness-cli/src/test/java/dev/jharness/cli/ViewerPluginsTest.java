package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 128 AC-12, AC-13: the browser's plugins pane. Runs {@code jharnessPluginApply} and {@code jharnessPluginTone} from
 * {@code app.js} in GraalJS, and checks the pane's wiring in the page's files: text only, a resizable right pane, actions
 * only on the control link.
 */
class ViewerPluginsTest {

    static Engine engine;
    static Context js;
    static String app;
    static String css;
    static String html;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        html = resource("index.html");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        for (String f : new String[] {
            "jharnessPluginApply\\(plugins, ev\\)",
            "jharnessPluginTone\\(tone\\)",
            "jharnessPolls\\(fetchState, controller, later\\)",
            "jharnessPluginsShown\\(count, control, pluginsOn\\)"
        }) {
            Matcher m = Pattern.compile("(?s)\nfunction " + f + " \\{.*?\n}\n").matcher(app);
            assertTrue(m.find(), "app.js defines " + f + " at the top level");
            js.eval(Source.create("js", m.group()));
        }
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String resource(String name) throws IOException {
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream(name)) {
            assertNotNull(in, name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static String run(String code) {
        Value v = js.eval("js", "(() => { const ps = {}; " + code + " })()");
        return v.isString() ? v.asString() : v.toString();
    }

    @Test
    void eventsBuildEachPluginsSection() {
        assertEquals(
                "{\"line\":\"main · 2 files\",\"badge\":\"2\",\"rows\":[\"a\",{\"text\":\"b\",\"tone\":\"warn\"}],\"actions\":[{\"id\":\"review\",\"kind\":\"send\"}],"
                        + "\"calls\":[],\"status\":\"on\",\"asking\":\"\",\"error\":\"\",\"description\":\"d\"}",
                run("""
                jharnessPluginApply(ps, {type: 'plugins.loaded', plugins: [{name: 'changes', description: 'd'}]});
                jharnessPluginApply(ps, {type: 'plugins.display', plugin: 'changes', line: 'main · 2 files', badge: '2',
                  rows: ['a', {text: 'b', tone: 'warn'}], actions: [{id: 'review', kind: 'send'}]});
                return JSON.stringify(ps.changes);"""));
        assertEquals("failed boom", run("""
                jharnessPluginApply(ps, {type: 'plugins.loaded', plugins: [{name: 'p'}]});
                jharnessPluginApply(ps, {type: 'plugins.failed', plugin: 'p', error: 'boom'});
                jharnessPluginApply(ps, {type: 'plugins.toggled', plugin: 'p', on: false, by: 'host'});
                return ps.p.status + ' ' + ps.p.error;"""));
        assertEquals("off on", run("""
                jharnessPluginApply(ps, {type: 'plugins.loaded', plugins: [{name: 'p'}]});
                jharnessPluginApply(ps, {type: 'plugins.toggled', plugin: 'p', on: false, by: 'browser'});
                const off = ps.p.status;
                jharnessPluginApply(ps, {type: 'plugins.toggled', plugin: 'p', on: true, by: 'terminal'});
                return off + ' ' + ps.p.status;"""));
        assertEquals(
                "false",
                run("return String(jharnessPluginApply(ps, {type: 'api.call', agent: 'plugin-p'}));"),
                "unknown plugin");
        assertEquals(
                "c2,c3,c4,c5,c6 git: status|", run("""
                jharnessPluginApply(ps, {type: 'plugins.loaded', plugins: [{name: 'p'}]});
                for (let i = 1; i <= 6; i++) jharnessPluginApply(ps, {type: 'api.call', agent: 'plugin-p', api: 'c' + i, status: 'ok'});
                jharnessPluginApply(ps, {type: 'api.call', agent: 'main', api: 'x', status: 'ok'});
                const calls = ps.p.calls.map(c => c.api).join(',');
                jharnessPluginApply(ps, {type: 'subagent.waiting', agent: 'plugin-p', api: 'git', summary: 'status'});
                const asking = ps.p.asking;
                jharnessPluginApply(ps, {type: 'subagent.wait_ended', agent: 'plugin-p', outcome: 'answered'});
                return calls + ' ' + asking + '|' + ps.p.asking;"""), "the last 5 calls, and the waiting question while it waits");
    }

    /** Spec 175: a reload's events: a stopped plugin's section goes, a started one's comes with its description. */
    @Test
    void aReloadDropsStoppedPluginsAndAddsStartedOnes() {
        assertEquals("b:d2|false", run("""
                jharnessPluginApply(ps, {type: 'plugins.loaded', plugins: [{name: 'a', description: 'd1'}]});
                jharnessPluginApply(ps, {type: 'plugins.unloaded', plugin: 'a', reason: 'removed', by: 'terminal'});
                jharnessPluginApply(ps, {type: 'plugins.reloaded', plugins: [{name: 'b', description: 'd2'}], errors: {}, changes: [], by: 'browser'});
                const again = jharnessPluginApply(ps, {type: 'plugins.unloaded', plugin: 'nope'});
                return Object.keys(ps).map(k => k + ':' + ps[k].description).join(',') + '|' + again;"""));
        int draw = app.indexOf("function drawPlugins()");
        String body = app.substring(draw, app.indexOf("\n  }\n", draw));
        assertTrue(body.contains("if (pluginActs) {\n      // Spec 175"), "Reload only on the control link");
        assertTrue(app.contains("reload: () => act(\"plugins.reload\", {}),"));
    }

    /**
     * Spec 179 (D-215): the pane exists with no plugin on the control link while plugins may load, with a line and Reload
     * plugins, so the first plugin loads from the browser; never on the watch link with none, nor with plugins off.
     */
    @Test
    void reloadShowsWithNoPluginOnTheControlLink() {
        assertTrue(js.eval("js", "jharnessPluginsShown(0, true, true)").asBoolean());
        assertFalse(js.eval("js", "jharnessPluginsShown(0, false, true)").asBoolean(), "the watch link has no Reload");
        assertFalse(
                js.eval("js", "jharnessPluginsShown(0, true, false)").asBoolean(), "plugins off: nothing would load");
        assertFalse(
                js.eval("js", "jharnessPluginsShown(0, true, undefined)").asBoolean(),
                "an older state without pluginsOn");
        assertTrue(js.eval("js", "jharnessPluginsShown(1, false, false)").asBoolean(), "a loaded plugin always shows");
        int draw = app.indexOf("function drawPlugins()");
        String body = app.substring(draw, app.indexOf("\n  }\n", draw));
        assertTrue(
                body.contains("if (pluginActs && !sections.length) {")
                        && body.contains(
                                "\"No plugins loaded. Add one to .jharness/plugins/ or ~/.jharness/plugins/, then reload.\""),
                body);
        assertTrue(app.contains(
                "const any = jharnessPluginsShown(Object.keys(pluginData).length, pluginActs !== null, pluginsOn);"));
        assertTrue(
                app.contains("if ((st.pluginsOn === true) !== pluginsOn) {"),
                "the state says whether plugins may load");
        assertTrue(css.contains("#plugins .none {"));
    }

    @Test
    void tonesAreClassesNeverStyles() {
        assertEquals("tone-warn", js.eval("js", "jharnessPluginTone('warn')").asString());
        assertEquals(
                "tone-normal",
                js.eval("js", "jharnessPluginTone('x; color: red')").asString());
        assertEquals(
                "tone-normal", js.eval("js", "jharnessPluginTone(undefined)").asString());
        for (String t : new String[] {"dim", "accent", "ok", "warn", "error"}) {
            assertTrue(css.contains(".tone-" + t + " {"), t);
        }
    }

    @Test
    void thePaneIsTextOnlyResizableAndActsOnlyOnTheControlLink() {
        assertTrue(html.contains("<aside id=\"plugins\" class=\"hidden\" aria-label=\"Plugins\">"));
        assertTrue(html.contains("id=\"pluginsBtn\""));
        assertTrue(
                app.contains(
                        "resizable(pluginPane, \"left\", \"jharness.pluginsWidth\", { width: 280, min: 160, label: \"Plugins width\" });"));
        assertFalse(
                app.contains("innerHTML") || app.contains("insertAdjacentHTML") || app.contains("outerHTML"),
                "no markup from data");
        assertFalse(app.contains("setAttribute"));
        int draw = app.indexOf("function drawPlugins()");
        String body = app.substring(draw, app.indexOf("\n  }\n", draw));
        assertTrue(body.contains("if (pluginActs) {"), "buttons only where the control link set pluginActs");
        assertTrue(
                app.indexOf("pluginActs = {") > app.indexOf("if (control) {")
                        || app.indexOf("pluginActs = {") > app.indexOf("const control ="),
                "pluginActs is set in the control part");
        assertTrue(app.contains("post(\"act\", { action: \"plugin.action\", plugin, id: a.id }"));
        assertTrue(body.contains("el(\"details\", \"plugin\""), "collapsible sections");
        assertTrue(app.contains("message.value = r.message;"), "a send fills the message box");
        assertFalse(body.contains("post(\"send\""), "the pane never sends a message");
        assertTrue(
                app.contains("String(ev.agent || \"\").startsWith(\"plugin-\")"),
                "plugin steps stay out of the conversation");
        assertTrue(
                css.contains("body.menu-closed #menu { display: none; }"), "closing the menu leaves the plugins pane");
        assertTrue(css.contains("#plugins.hidden, #pluginsBtn.hidden, .resizer.hidden { display: none; }"));
    }

    /**
     * Security review of spec 128: beforeunload ends the poll in flight (a navigation may cut it off before pagehide) and
     * resumes a second later, so a page that stays (a cancelled navigation, a download) polls again; pagehide stops them
     * for good; a page restored from the back-forward cache polls again.
     */
    @Test
    void pollsPauseOnLeavingAndResumeWhenThePageStays() {
        String out = run("""
                const log = []; const timers = [];
                const controller = () => { const c = { signal: { aborted: false } }; c.abort = () => { c.signal.aborted = true; log.push('abort'); }; return c; };
                const later = (ms, fn) => { const t = { ms, fn, on: true }; timers.push(t); return () => { t.on = false; }; };
                const p = jharnessPolls(sig => log.push('poll'), controller, later);
                const fire = () => timers.filter(t => t.on).forEach(t => { t.on = false; t.fn(); });
                p.refresh();
                p.leaving(); p.refresh(); log.push('|');
                fire(); p.refresh(); log.push('|');
                p.leaving(); p.gone(); fire(); p.refresh(); log.push('|');
                p.restored(); p.refresh();
                return log.join(',') + ' ' + timers.map(t => t.ms).join(',');
                """);
        assertEquals(
                "poll,abort,|,poll,poll,|,abort,abort,|,poll,poll 1000,1000",
                out,
                "a poll, paused on leaving; the page stayed, so it polls again; it went, so it stays stopped; restored, it polls");
        assertTrue(app.contains("addEventListener(\"beforeunload\", polls.leaving)"), "leaving pauses");
        assertTrue(app.contains("addEventListener(\"pagehide\", polls.gone)"), "going stops");
        assertTrue(app.contains("if (e.persisted) polls.restored();"), "a restored page polls again");
    }
}
