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
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 139: the browser view shows a todo list as the terminal does: a header with how many are done, then one row per item
 * with its mark. Runs {@code jharnessTodoRows} from {@code app.js} in GraalJS and checks the page's files for how the rows are
 * built and styled.
 */
class ViewerTodoListTest {

    static Engine engine;
    static Context js;
    static String app;
    static String css;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        Matcher m =
                Pattern.compile("(?s)\nfunction jharnessTodoRows\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessTodoRows at the top level");
        js.eval(Source.create("js", m.group()));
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

    private static String eval(String code) {
        return js.eval("js", code).asString();
    }

    /** AC-01, AC-02: the header counts the done items; each row has the terminal's mark, a class and the text. */
    @Test
    void rowsHaveTheTerminalsMarks() {
        String items = "[{text:'Read context',status:'done'},{text:'Create branch',status:'in_progress'},"
                + "{text:'Write spec.md',status:'pending'},{text:'Review',status:'odd'}]";
        assertEquals("todos (1/4 done)", eval("jharnessTodoRows(" + items + ").header"));
        assertEquals(
                "✓ done Read context|▸ doing Create branch|☐ pending Write spec.md|☐ pending Review",
                eval("jharnessTodoRows(" + items + ").rows.map(r => r.mark + ' ' + r.cls + ' ' + r.text).join('|')"));
    }

    /** AC-02: nothing or odd input gives an empty list, never an error; text stays text. */
    @Test
    void oddInputIsSafe() {
        assertEquals(
                "todos (0/0 done)|0", eval("const t = jharnessTodoRows(undefined); t.header + '|' + t.rows.length"));
        assertEquals("todos (0/0 done)", eval("jharnessTodoRows('x').header"));
        assertEquals(
                "<b>x</b>|",
                eval(
                        "jharnessTodoRows([{text:'<b>x</b>',status:'pending'},{status:'done'}]).rows.map(r => r.text).join('|')"));
        assertEquals("todos (1/2 done)", eval("jharnessTodoRows([null,{status:'done'}]).header"));
    }

    /** AC-01, AC-03: the stream and the menu's Todos panel both build their rows from it, with textContent only. */
    @Test
    void streamAndPanelShareTheRows() {
        assertFalse(app.contains("innerHTML"), "no markup from text");
        assertFalse(app.contains("setAttribute"), "no attribute set by name");
        assertTrue(
                app.contains("case \"todo.updated\":\n        todoList(ev);"),
                "the stream renders todo.updated as a list");
        assertFalse(app.contains("\"todos: \""), "no one-line todo step");
        assertTrue(
                app.contains("const t = jharnessTodoRows(items(w.name));"),
                "the panel uses the same rows (spec 174: through jharnessTodoGroups)");
        assertTrue(
                app.contains("who(ev, el(\"div\", \"todo-head\", \"▸ \" + t.header))"),
                "the header names a subagent as steps do");
        assertTrue(
                app.contains("const node = el(\"div\", \"step todos\");"), "shown by its level like step() (spec 176)");
    }

    /** AC-04: a hanging indent under the text, and colors from the theme's roles. */
    @Test
    void rowsAreIndentedAndThemed() {
        String todo = css.substring(css.indexOf("/* Spec 139"));
        assertTrue(
                todo.contains(".todo-rows .todo { display: grid; grid-template-columns: 1.3em minmax(0, 1fr);"), todo);
        assertTrue(todo.contains(".todo.done { color: var(--dim); }"), todo);
        assertTrue(todo.contains(".todo.doing { color: var(--accent); }"), todo);
        assertTrue(todo.contains(".todo.pending { color: var(--fg); }"), todo);
        assertFalse(Pattern.compile("#[0-9a-fA-F]{3,8}\\b|rgb\\(").matcher(todo).find(), "no hard-coded colors");
    }
}
