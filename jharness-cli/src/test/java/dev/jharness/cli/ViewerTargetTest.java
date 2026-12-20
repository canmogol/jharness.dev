package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 196: the message box's target select and placeholder name a subagent as the View's Agent select does,
 * "adversarial-reviewer (sub-1)", while each option's value stays the agent's name. Runs the page's top-level functions
 * from {@code app.js} in GraalJS and checks that the page wires them in, with one label function for every place.
 */
class ViewerTargetTest {

    static Engine engine;
    static Context js;
    static String app;

    /** The control state's agents: a custom agent, a default one, a closed one and the one the terminal talks to. */
    static final String AGENTS = "[{name: 'sub-1', customAgent: 'adversarial-reviewer', open: true},"
            + " {name: 'sub-2', customAgent: 'default', open: true}, {name: 'sub-3', customAgent: null, open: true},"
            + " {name: 'sub-4', customAgent: 'tester', open: false}, {name: 'sub-5', customAgent: 'tester', open: true}]";

    @BeforeAll
    static void load() throws IOException {
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream("app.js")) {
            assertNotNull(in, "app.js");
            app = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        for (String fn :
                List.of("jharnessAgentLabel", "jharnessTargetChoices", "jharnessMessageHint", "jharnessAgentChoices")) {
            Matcher m = Pattern.compile("(?s)\nfunction " + fn + "\\(.*?\n}\n").matcher(app);
            assertTrue(m.find(), "app.js defines " + fn + " at the top level");
            js.eval(Source.create("js", m.group()));
        }
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String eval(String code) {
        return js.eval("js", code).asString();
    }

    /** AC-01, AC-02: a custom agent by its name and sub-N, a default one by sub-N, main as main; values are the names. */
    @Test
    void targetOptionsNameCustomAgentsAndKeepTheirValues() {
        assertEquals(
                "main=main|adversarial-reviewer (sub-1)=sub-1|sub-2=sub-2|sub-3=sub-3",
                eval("jharnessTargetChoices(" + AGENTS + ", 'sub-5').map(c => c.label + '=' + c.value).join('|')"));
        assertEquals(
                "main=main|adversarial-reviewer (sub-1)=sub-1|sub-2=sub-2|sub-3=sub-3|tester (sub-5)=sub-5",
                eval("jharnessTargetChoices(" + AGENTS + ", null).map(c => c.label + '=' + c.value).join('|')"),
                "only the agent the terminal talks to is left out; closed ones never show");
        assertEquals(
                "main=main",
                eval("jharnessTargetChoices(undefined, null).map(c => c.label + '=' + c.value).join('|')"));
        assertEquals(
                "main=main",
                eval("jharnessTargetChoices([null, {open: true}], null).map(c => c.label + '=' + c.value).join('|')"));
    }

    /** AC-01, AC-03: the placeholder names the chosen target by its label; main is "the main agent". */
    @Test
    void placeholderNamesTheTargetByItsLabel() {
        String choices = "jharnessTargetChoices(" + AGENTS + ", null)";
        assertEquals(
                "Message adversarial-reviewer (sub-1) (⌘+Enter sends)",
                eval("jharnessMessageHint(" + choices + ", 'sub-1', '⌘+Enter')"));
        assertEquals(
                "Message sub-2 (Ctrl+Enter sends)",
                eval("jharnessMessageHint(" + choices + ", 'sub-2', 'Ctrl+Enter')"));
        assertEquals(
                "Message the main agent (Ctrl+Enter sends)",
                eval("jharnessMessageHint(" + choices + ", 'main', 'Ctrl+Enter')"));
        assertEquals(
                "Message the main agent (Ctrl+Enter sends)",
                eval("jharnessMessageHint(" + choices + ", '', 'Ctrl+Enter')"));
        assertEquals(
                "Message sub-9 (Ctrl+Enter sends)",
                eval("jharnessMessageHint(" + choices + ", 'sub-9', 'Ctrl+Enter')"),
                "a target not in the list yet goes by its name");
    }

    /** AC-02, AC-04: the target select and the View's Agent select give the same agent the same label. */
    @Test
    void targetAndAgentSelectsAgree() {
        assertEquals(
                eval("jharnessAgentChoices(" + AGENTS
                        + ").filter(c => c.value && c.value !== 'main').map(c => c.label).join('|')"),
                eval("jharnessTargetChoices(" + AGENTS.replace("open: false", "open: true")
                        + ", null).slice(1).map(c => c.label).join('|')"));
    }

    /** AC-02, AC-04: the page fills the select and the placeholder from these functions; one label function, no copy. */
    @Test
    void thePageUsesTheSharedLabel() {
        assertTrue(
                app.contains("targets = jharnessTargetChoices(st.agents, st.talking);"), "the target select's choices");
        assertTrue(app.contains("options(toSel, targets);"), "options get the labels");
        assertTrue(
                app.contains("message.placeholder = jharnessMessageHint(targets, toSel.value, keys);"),
                "the placeholder");
        assertTrue(app.contains("o.value = v.value;"), "an option's value is the agent's name");
        assertTrue(app.contains("const to = toSel.value || \"main\";"), "sending takes the value, as before");
        assertEquals(
                0,
                Pattern.compile("customAgent !== \"default\" \\? ")
                        .matcher(app)
                        .results()
                        .count(),
                "one label function: "
                        + app.lines()
                                .filter(l -> l.contains("customAgent !== \"default\""))
                                .toList());
        assertEquals(
                3,
                Pattern.compile("label: jharnessAgentLabel\\(a\\)")
                        .matcher(app)
                        .results()
                        .count(),
                "the Agent select, the Todos panel and the To select use it");
    }

    /**
     * Review R1: the page's label follows the terminal's rule (Talking.nameOf): a custom agent named default, main, all or
     * sub-N has no name of its own; control, format and space characters go; a long name is cut to 20 with "…".
     */
    @Test
    void theLabelFollowsTheTerminalsRule() {
        String[] names = {
            "tester",
            "default",
            "main",
            "all",
            "sub-3",
            "",
            "evil\u001b[2J\nname\u202e",
            "a b",
            "a-very-long-agent-name-for-tests",
            "adversarial-reviewer",
            "\u2028",
            "sub-x",
            "main2"
        };
        for (String n : names) {
            String named = Talking.nameOf(n);
            String want = named == null ? "sub-1" : named + " (sub-1)";
            js.getBindings("js").putMember("customName", n);
            assertEquals(
                    want, eval("jharnessAgentLabel({name: 'sub-1', customAgent: customName})"), "custom agent " + n);
        }
        assertEquals(
                "sub-1|sub-2|sub-3",
                eval(
                        "jharnessTargetChoices([{name: 'sub-1', customAgent: 'main', open: true}, {name: 'sub-2', customAgent: 'sub-3', open: true},"
                                + " {name: 'sub-3', customAgent: 'all', open: true}], null).slice(1).map(c => c.label).join('|')"));
        assertEquals("sub-1", eval("jharnessAgentLabel({name: 'sub-1', customAgent: 7})"), "a name that isn't text");
        assertEquals("", eval("jharnessAgentLabel(null)"));
    }
}
