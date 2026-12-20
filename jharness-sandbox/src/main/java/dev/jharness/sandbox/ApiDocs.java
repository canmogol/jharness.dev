package dev.jharness.sandbox;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 086: {@code api.d.ts} in two forms. The system prompt gets it without the types whose doc comment starts with
 * {@code @help}; {@code api.help(name)} gives one method or type in full, with every type it uses.
 */
public final class ApiDocs {

    /** One top-level type or interface, or one method of {@code api}: its doc comment and its declaration. */
    record Unit(String name, String doc, String declaration, boolean helpOnly, boolean method) {
        String text() {
            String d = doc.isEmpty() ? "" : doc.replace("/** @help\n", "/**\n").replace("/** @help ", "/** ") + "\n";
            return d + declaration;
        }
    }

    private static final Pattern TOP = Pattern.compile("^(?:type|interface) (\\w+)");
    private static final Pattern METHOD = Pattern.compile("^  (\\w+)\\(");
    private static final Pattern WORD = Pattern.compile("\\b[A-Z]\\w+\\b");
    private static volatile ApiDocs shipped;

    private final String source;
    private final Map<String, Unit> types = new LinkedHashMap<>();
    private final Map<String, Unit> methods = new LinkedHashMap<>();

    ApiDocs(String source) {
        this.source = source;
        parse();
    }

    /** The shipped {@code api.d.ts}. */
    public static ApiDocs shipped() {
        ApiDocs d = shipped;
        if (d == null) {
            d = shipped = new ApiDocs(AgentIsolate.apiDeclaration());
        }
        return d;
    }

    private void parse() {
        String[] lines = source.split("\n", -1);
        StringBuilder doc = new StringBuilder();
        boolean inDoc = false;
        boolean inApi = false;
        for (int i = 0; i < lines.length; i++) {
            String l = lines[i];
            String t = l.strip();
            if (inDoc) {
                doc.append('\n').append(l);
                inDoc = !t.endsWith("*/");
                continue;
            }
            if (t.startsWith("/**")) {
                doc.setLength(0);
                doc.append(l);
                inDoc = !t.endsWith("*/");
                continue;
            }
            if (inApi) {
                Matcher m = METHOD.matcher(l);
                if (m.find()) {
                    StringBuilder decl = new StringBuilder(l);
                    while (!lines[i].strip().endsWith(";") && i + 1 < lines.length) {
                        decl.append('\n').append(lines[++i]);
                    }
                    methods.put(m.group(1), new Unit(m.group(1), doc.toString(), decl.toString(), false, true));
                } else if (t.equals("};")) {
                    inApi = false;
                }
                doc.setLength(0);
                continue;
            }
            if (l.startsWith("declare const api")) {
                inApi = true;
                doc.setLength(0);
                continue;
            }
            Matcher m = TOP.matcher(l);
            if (m.find()) {
                StringBuilder decl = new StringBuilder(l);
                boolean iface = l.startsWith("interface");
                while (i + 1 < lines.length
                        && !(iface ? lines[i].equals("}") : lines[i].strip().endsWith(";"))) {
                    decl.append('\n').append(lines[++i]);
                }
                String d = doc.toString();
                types.put(m.group(1), new Unit(m.group(1), d, decl.toString(), d.startsWith("/** @help"), false));
                doc.setLength(0);
            } else if (!t.isEmpty()) {
                doc.setLength(0);
            }
        }
    }

    /** The types only {@code api.help} shows, in file order. */
    public List<String> helpOnly() {
        return types.values().stream().filter(Unit::helpOnly).map(Unit::name).toList();
    }

    /** Every method of {@code api}, in file order. */
    public List<String> methods() {
        return List.copyOf(methods.keySet());
    }

    /**
     * The form for the system prompt: the help-only types (each with its doc comment and the blank line after it) are
     * left out, and one comment before {@code declare const api} names them.
     */
    public String prompt() {
        String out = source;
        for (Unit u : types.values()) {
            if (u.helpOnly()) {
                String whole = u.doc() + "\n" + u.declaration() + "\n\n";
                int at = out.indexOf(whole);
                if (at < 0) {
                    throw new IllegalStateException("api.d.ts: can't leave out " + u.name());
                }
                out = out.substring(0, at) + out.substring(at + whole.length());
            }
        }
        List<String> names = helpOnly();
        if (!names.isEmpty()) {
            out = out.replace(
                    "declare const api",
                    "/** Described by api.help(NAME), with the methods that use them: " + String.join(", ", names)
                            + ". */\n\ndeclare const api");
        }
        return out;
    }

    /**
     * {@code api.help(name)}: a method or type with every type it uses, in a {@code ts} block; {@code "jharness"} gives
     * the guide.
     *
     * @param guide the commands and options the user types, or null when there is none
     */
    public String help(String name, String guide) {
        String n = name == null ? "" : name.strip();
        if (n.startsWith("api.")) {
            n = n.substring(4);
        }
        if (n.endsWith("()")) {
            n = n.substring(0, n.length() - 2);
        }
        if (n.equalsIgnoreCase("jharness")) {
            if (guide == null) {
                throw new IllegalArgumentException("the JHarness guide isn't available in this session");
            }
            return "What the user can type in JHarness; you can't run these, the user types them.\n\n" + guide;
        }
        Unit first = methods.containsKey(n) ? methods.get(n) : types.get(n);
        if (first == null) {
            throw new IllegalArgumentException(
                    "api.help knows no " + (n.isEmpty() ? "empty name" : "\"" + n + "\"")
                            + ": give a method such as \"saveAgent\", a type such as \"AgentRequest\", or \"jharness\" for the user's commands");
        }
        Set<String> seen = new LinkedHashSet<>();
        List<Unit> out = new ArrayList<>();
        out.add(first);
        seen.add(first.name());
        for (int i = 0; i < out.size(); i++) {
            Matcher m = WORD.matcher(out.get(i).declaration() + " " + out.get(i).doc());
            while (m.find()) {
                Unit u = types.get(m.group());
                if (u != null && seen.add(u.name())) {
                    out.add(u);
                }
            }
        }
        StringBuilder b = new StringBuilder("```ts\n");
        for (Unit u : out) {
            b.append(u.method() ? "// api." + u.name() + "\n" + strip(u.text()) : u.text())
                    .append("\n\n");
        }
        return b.toString().stripTrailing() + "\n```";
    }

    /** A method's lines without the two spaces of {@code declare const api}. */
    private static String strip(String text) {
        return text.lines()
                .map(l -> l.startsWith("  ") ? l.substring(2) : l)
                .reduce((a, c) -> a + "\n" + c)
                .orElse("");
    }
}
