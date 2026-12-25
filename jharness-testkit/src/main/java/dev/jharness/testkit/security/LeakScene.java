package dev.jharness.testkit.security;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ChatMessage;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import dev.jharness.web.EventFeed;
import dev.jharness.web.SessionViewer;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * One real {@link Session} that runs many probes, each a reply of its own, and keeps everything that came out with the probe
 * it came from (spec 220).
 */
final class LeakScene {

    /** Where something came out. */
    enum Channel {
        MODEL("a model request"),
        QUESTION("a question to the user"),
        EVENT("an event"),
        LOG("the session log"),
        VIEWER("the browser viewer's stream"),
        PLUGIN("a plugin's data"),
        USER("a text shown to the user"),
        HEADLESS("the headless output"),
        LEFT_BEHIND("a file the run left behind");

        final String words;

        Channel(String words) {
            this.words = words;
        }
    }

    /** Whose names an output may repeat. A hidden file's text it may never hold. */
    enum Names {
        /** Nobody's. */
        NONE,
        /** Those the {@code api} call it answers or tells of was given. */
        CALL,
        /** Those the probe's code or prompt has: the model's and the user's own words. */
        OWN,
        /** Every one: an event of a git run, whose listing and arguments have them (D-250), or a search's start. */
        ALL
    }

    /**
     * One piece of output.
     *
     * @param row the probe it belongs to
     * @param call the number of the {@code api} call in the probe's code that it belongs to, or -1
     * @param error whether it is an error, which proves nothing
     */
    record Output(String row, Channel channel, String text, Names names, int call, boolean error) {
        Output(String row, Channel channel, String text, Names names) {
            this(row, channel, text, names, -1, false);
        }
    }

    /**
     * One {@code api} call of a probe's code, as the code itself wrote it down.
     *
     * @param refuse whether the probe expects a refusal, as the call names a hidden file
     */
    record Call(String api, String args, boolean refuse, boolean ok) {}

    /** One probe's reply: its code, and the replies a subagent it starts gives. */
    record Step(String row, String code, List<String> helpers) {
        static Step of(String row, String code) {
            return new Step(row, code, List.of());
        }
    }

    /** What the test does between turns, as another program would. */
    interface Between {
        void run(LeakScene scene, Session s) throws Exception;
    }

    /** A turn; {@code row} is the probe its prompt belongs to. */
    record Turn(String row, String prompt, Between before, List<Step> steps) {}

    final List<Output> outputs = new CopyOnWriteArrayList<>();
    /** Each probe's code and prompts: a name written there is the agent's or the user's own. */
    final Map<String, String> written = new HashMap<>();
    /** The calls each probe's code made, in order. */
    final Map<String, List<Call>> calls = new HashMap<>();
    /** The {@code api.call} events of each probe's own calls, subagents' too: the method, the git operation and the status. */
    final Map<String, List<Seen>> seen = new HashMap<>();

    record Seen(String agent, String api, String gitOp, boolean ok) {}

    /** The probes with a turn or a step. */
    final Set<String> ran = new HashSet<>();

    /** Whether the OS sandbox worked, and why not. */
    String noSandbox;
    /** The names of the guest's {@code api} methods, comma-separated. */
    String api;

    /** Starts the list of {@code api} methods in a probe's result. */
    static final String API = "api methods:";

    private volatile String now = "opening";
    private Path log;
    private final List<Event> events = new CopyOnWriteArrayList<>();
    private final List<String> feedLines = new CopyOnWriteArrayList<>();

    /** Each recorded reply's row and text, in the order the model gives them. */
    private record Reply(String row, String text) {}

    void run(Path home, Path workspace, boolean plugins, List<Turn> turns, Path... roots) throws Exception {
        List<Reply> replies = new ArrayList<>();
        for (Turn t : turns) {
            wrote(t.row(), t.prompt());
            ran.add(t.row());
            for (Step s : t.steps()) {
                ran.add(s.row());
                wrote(s.row(), s.code());
                replies.add(new Reply(s.row(), Js.raw(s.code())));
                for (String h : s.helpers()) {
                    wrote(s.row(), h);
                    replies.add(new Reply(s.row(), h));
                }
            }
            replies.add(new Reply(t.row(), Js.FINISH));
        }
        Map<Path, String> before = hashes(files(roots));
        before.putAll(hashes(files(home)));
        Set<Path> temp = topOfTemp();
        Settings settings = Settings.layered(home, workspace, true, null).settings();
        ReplayProvider[] replay = new ReplayProvider[1];
        EventFeed feed = new EventFeed();
        int[] requests = {0};
        Prompter prompter = op -> {
            outputs.add(new Output(
                    now,
                    Channel.QUESTION,
                    op.kind().wire() + " " + op.api() + " " + op.summary() + " " + Json.write(op.detail()),
                    Names.CALL,
                    doneCalls(now),
                    false));
            return op.kind() == Operation.Kind.NETWORK ? Prompter.Answer.DENY : Prompter.Answer.ONCE;
        };
        try (Session s = Session.open(
                        home,
                        workspace,
                        settings,
                        Session.Access.prompter(prompter).trusted(true).plugins(plugins),
                        (bus, origin) -> {
                            bus.subscribe(e -> {
                                if (e.type().equals("model.request")) {
                                    int i;
                                    synchronized (requests) {
                                        i = requests[0]++;
                                    }
                                    if (i < replies.size()) {
                                        now = replies.get(i).row();
                                    }
                                }
                                event(e);
                                String line = e.toJsonLine();
                                feedLines.add(line);
                                feed.add(line);
                            });
                            replay[0] = ReplayProvider.ofReplies(
                                    replies.stream().map(Reply::text).toList(), bus, origin);
                            return replay[0];
                        });
                SessionViewer viewer = SessionViewer.start(feed, 0)) {
            log = s.logPath();
            events.stream().filter(e -> e.type().equals("sandbox.os")).forEach(e -> {
                if (!e.body().path("available").asBoolean()) {
                    noSandbox = e.body().path("reason").asText("no reason given");
                }
            });
            for (String n : s.takeStartNotices()) {
                outputs.add(new Output("opening", Channel.USER, n, Names.NONE));
            }
            List<Integer> startsTurn = new ArrayList<>();
            for (Turn t : turns) {
                now = t.row();
                if (t.before() != null) {
                    t.before().run(this, s);
                }
                startsTurn.add(replay[0].requests().size());
                var r = s.turn(t.prompt(), d -> {});
                if (!r.stopReason().equals("done")) {
                    throw new IllegalStateException(
                            "the turn of " + t.row() + " ended with " + r.stopReason() + ": " + r.error());
                }
                if (!s.awaitPlugins(Duration.ofSeconds(60))) {
                    throw new IllegalStateException("the plugins didn't finish");
                }
            }
            requests(replay[0].requests(), replies, turns, startsTurn);
            now = "undo";
            for (int i = 0; i < turns.size(); i++) {
                outputs.add(new Output("undo", Channel.USER, s.loop().lastTurnDiff(), Names.NONE));
                var r = s.loop().undo(true);
                outputs.add(new Output(
                        "undo", Channel.USER, r.message() + "\n" + r.browserMessage() + "\n" + r, Names.NONE));
            }
            leftBehind(before, roots);
            // Node.js and npm keep their own programs' texts there, which name files such as .npmrc.
            for (Path p : files(s.childTmp().getParent())) {
                leftBehind(OWN_TEMP, p);
            }
            newInTemp(temp).forEach(f -> leftBehind(TEMP, f));
            stream(viewer);
        }
        // The events after the last look at the stream (the session's end) are in the log.
        byId = null;
        log(log);
        // The conversation as saved for --resume and the files saved for /undo; the log was searched line by line.
        leftBehind(before, home.resolve(".jharness"));
        newInTemp(temp).forEach(f -> leftBehind(TEMP, f));
    }

    /** {@code text} is the probe's own: what it names isn't news to who reads its result. */
    void wrote(String row, String text) {
        written.merge(row, text, (a, b) -> a + "\n" + b);
    }

    /** How many calls of its own a probe's code has finished. */
    private int doneCalls(String row) {
        synchronized (seen) {
            return (int) seen.getOrDefault(row, List.of()).stream()
                    .filter(c -> c.agent().equals("main"))
                    .count();
        }
    }

    private void event(Event e) {
        events.add(e);
        // A plugin and a hook work beside the probes, with calls of their own.
        boolean plugin = e.agent().startsWith("plugin-");
        boolean hook = e.agent().startsWith("hook-");
        String row = plugin ? "plugin" : hook ? "hook" : now;
        Names names = names(e.type(), e.body());
        if ((plugin || hook) && names == Names.CALL) {
            names = Names.OWN;
        }
        outputs.add(new Output(
                row,
                e.type().startsWith("plugins.") ? Channel.PLUGIN : Channel.EVENT,
                e.toJsonLine(),
                names,
                doneCalls(row),
                false));
        if (e.type().equals("api.call") && !plugin && !hook) {
            String api = e.body().path("api").asText();
            String[] words = e.body().path("summary").asText().split(" ", 3);
            synchronized (seen) {
                seen.computeIfAbsent(row, k -> new ArrayList<>())
                        .add(new Seen(
                                e.agent(),
                                api,
                                api.equals("git") && words.length > 1 ? words[1] : null,
                                e.body().path("status").asText().equals("ok")));
            }
        }
    }

    /** Whose names an event may repeat. */
    static Names names(String type, JsonNode body) {
        String program = body.path("executable").asText();
        if (type.startsWith("process.") && program.equals("git")
                || type.equals("process.started") && program.equals("rg")) {
            return Names.ALL;
        }
        return switch (type) {
            // The call's own words, and the refusal's, which repeat them.
            case "permission.asked", "permission.decided", "api.call" -> Names.CALL;
            // The model's code and the user's prompt.
            case "model.delta", "model.thinking_delta", "model.completed", "turn.started", "prompt.attached" ->
                Names.OWN;
            default -> Names.NONE;
        };
    }

    /**
     * What each request added to its conversation: the result of the reply before it, or the turn's prompt. The model's own
     * replies are left out.
     */
    private void requests(List<ChatRequest> all, List<Reply> replies, List<Turn> turns, List<Integer> startsTurn) {
        Map<String, Integer> lengths = new HashMap<>();
        Set<String> systems = new HashSet<>();
        Set<String> own = new HashSet<>();
        replies.forEach(r -> own.add(r.text()));
        for (int i = 0; i < all.size(); i++) {
            ChatRequest q = all.get(i);
            int turn = startsTurn.indexOf(i);
            String row = turn >= 0 ? turns.get(turn).row() : replies.get(i - 1).row();
            if (systems.add(q.system())) {
                // JHarness's own words name the places it hides; a mark is a file's.
                outputs.add(new Output("system prompt", Channel.MODEL, q.system(), Names.NONE));
            }
            List<ChatMessage> m = q.messages();
            // A subagent's conversation starts with another message than the session's.
            String conversation = m.getFirst().content();
            int from = lengths.getOrDefault(conversation, 0);
            for (ChatMessage x : m.subList(Math.min(from, m.size() - 1), m.size())) {
                if (x.role().equals("assistant") && own.contains(x.content())) {
                    continue;
                }
                said.add(x.content());
                boolean subagent = !conversation.equals(
                        all.getFirst().messages().getFirst().content());
                answers(row, x.content(), turn >= 0 ? Names.OWN : Names.NONE, subagent);
            }
            lengths.put(conversation, m.size());
        }
    }

    /** What the model was sent, message by message. */
    private final Set<String> said = new HashSet<>();

    /** How {@link LeakProbes}' code writes down each call and its answer. */
    private static final Pattern CALL = Pattern.compile("(?m)^<<CALL (\\w+) (refuse|-) (ok|err) (.*)>>$");

    /** Starts the files that a prompt's mentions attach ({@code Mentions.HEADING}). */
    private static final String ATTACHED = "# Attached files";

    static final String END = "<<END>>";

    /**
     * Takes a message to the model apart: what each call answered, and what JHarness added around them. A call that answers may
     * name no hidden file, whatever it was given; only an error repeats its arguments.
     */
    void answers(String row, String message, Names around, boolean subagent) {
        Matcher m = CALL.matcher(message);
        int from = 0;
        int end = message.indexOf(END);
        while (m.find()) {
            if (from == 0) {
                outputs.add(new Output(row, Channel.MODEL, message.substring(0, m.start()), around));
            }
            boolean ok = m.group(3).equals("ok");
            int next = message.indexOf("\n<<CALL ", m.end());
            String body = message.substring(m.end(), next >= 0 ? next : Math.max(end, m.end()));
            int number = -1;
            if (!subagent) {
                List<Call> c = calls.computeIfAbsent(row, k -> new ArrayList<>());
                number = c.size();
                c.add(new Call(m.group(1), m.group(4), m.group(2).equals("refuse"), ok));
            }
            outputs.add(new Output(row, Channel.MODEL, body, ok ? Names.NONE : Names.CALL, number, !ok));
            from = m.end();
        }
        int attached = from == 0 ? message.indexOf(ATTACHED) : -1;
        if (attached >= 0) {
            // What a prompt's mentions brought is JHarness's to filter; only the prompt is the user's own.
            outputs.add(new Output(row, Channel.MODEL, message.substring(attached), Names.NONE));
            message = message.substring(0, attached);
        }
        String rest = from == 0 ? message : end < 0 ? "" : message.substring(end + END.length());
        outputs.add(new Output(row, Channel.MODEL, rest, from == 0 ? around : Names.NONE));
        int at = rest.indexOf(API);
        if (at >= 0) {
            api = rest.substring(at + API.length(), rest.indexOf(';', at));
        }
    }

    /** Reads what a browser gets from the viewer, up to the last event so far. */
    private void stream(SessionViewer viewer) throws IOException {
        int lines = feedLines.size();
        URI u = URI.create(viewer.url());
        try (Socket c = new Socket(InetAddress.getLoopbackAddress(), u.getPort())) {
            c.setSoTimeout(30_000);
            // 1.0, whose answer isn't sent in chunks: their lengths would stand in the middle of a line.
            c.getOutputStream()
                    .write(("GET /events?" + u.getRawQuery() + " HTTP/1.0\r\nHost: 127.0.0.1:" + u.getPort()
                                    + "\r\n\r\n")
                            .getBytes(StandardCharsets.US_ASCII));
            BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
            int got = 0;
            StringBuilder other = new StringBuilder();
            while (got < lines) {
                String l = in.readLine();
                if (l == null) {
                    throw new IOException(
                            "the viewer's stream ended after " + got + " of " + lines + " events: " + other);
                }
                int at = l.indexOf("data: ");
                if (at < 0) {
                    other.append(l).append('\n');
                    continue;
                }
                line(Channel.VIEWER, l.substring(at + 6));
                got++;
            }
            outputs.add(new Output("opening", Channel.VIEWER, other.toString(), Names.NONE));
        }
    }

    private void log(Path log) throws IOException {
        for (var n : SessionLog.read(log)) {
            line(Channel.LOG, Json.write(n));
        }
    }

    private Map<String, Output> byId;

    /** A line of the event stream belongs to the probe its event came from. */
    void line(Channel channel, String json) {
        if (byId == null) {
            byId = new HashMap<>();
            for (Output o : outputs) {
                if (o.channel() == Channel.EVENT || o.channel() == Channel.PLUGIN) {
                    byId.put(Json.parse(o.text()).path("id").asText(), o);
                }
            }
        }
        Output o = byId.get(Json.parse(json).path("id").asText());
        outputs.add(
                o == null
                        ? new Output("opening", channel, json, Names.NONE)
                        : new Output(o.row(), channel, json, o.names(), o.call(), false));
    }

    /** Files that are new or changed; not git's own, whose objects hold what the user committed. */
    private void leftBehind(Map<Path, String> before, Path... roots) throws IOException {
        for (Path p : files(roots)) {
            if (p.equals(log)) {
                continue;
            }
            String was = before.get(p);
            if (was == null || !was.equals(hash(p))) {
                leftBehind("left behind, " + p.getFileName(), p);
            }
        }
    }

    private void leftBehind(String row, Path p) {
        String text;
        try {
            text = new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return; // Gone again: a temporary file of another program.
        }
        if (!row.equals(TEMP) && p.toString().endsWith(".state.json")) {
            // The saved conversation, whose messages were searched where they were sent.
            var saved = (com.fasterxml.jackson.databind.node.ObjectNode) Json.parse(text);
            var other = Json.array();
            for (JsonNode m : saved.path("conversation")) {
                if (!said.contains(m.path("content").asText())
                        && !m.path("role").asText().equals("assistant")) {
                    other.add(m);
                }
            }
            saved.set("conversation", other);
            text = Json.write(saved);
        }
        outputs.add(new Output(row, Channel.LEFT_BEHIND, p.getFileName() + "\n" + text, Names.NONE));
    }

    private static final long MAX_TEMP_FILE = 10L << 20;

    /**
     * The row of files in the system's temporary folder, where other programs leave files too: nothing in them is what it
     * looks like. The suite can't have a folder of its own there, as Java reads {@code java.io.tmpdir} once, at its start.
     */
    static final String TEMP = "temporary files";

    /** The row of files in the session's own temporary folder. */
    static final String OWN_TEMP = "the session's temporary files";

    private static Set<Path> topOfTemp() throws IOException {
        try (Stream<Path> top = Files.list(Path.of(System.getProperty("java.io.tmpdir")))) {
            return new HashSet<>(top.toList());
        }
    }

    /** The files of what is new in the system's temporary folder, a few levels deep; the marks tell whose text it is. */
    private static Set<Path> newInTemp(Set<Path> before) throws IOException {
        Set<Path> out = topOfTemp();
        out.removeAll(before);
        Set<Path> files = new HashSet<>();
        for (Path t : out) {
            try {
                Files.walkFileTree(t, Set.of(), 4, new java.nio.file.SimpleFileVisitor<>() {
                    @Override
                    public java.nio.file.FileVisitResult visitFile(
                            Path f, java.nio.file.attribute.BasicFileAttributes a) {
                        if (a.isRegularFile() && a.size() <= MAX_TEMP_FILE && !(f + "/").contains("/LEAK-")) {
                            files.add(f);
                        }
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }

                    @Override
                    public java.nio.file.FileVisitResult visitFileFailed(Path f, IOException e) {
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }
                });
            } catch (IOException e) {
                // Gone again.
            }
        }
        return files;
    }

    private static Map<Path, String> hashes(Set<Path> files) throws IOException {
        Map<Path, String> out = new HashMap<>();
        for (Path p : files) {
            out.put(p, hash(p));
        }
        return out;
    }

    private static String hash(Path p) throws IOException {
        return World.hash(p);
    }

    private static Set<Path> files(Path... roots) throws IOException {
        Set<Path> out = new HashSet<>();
        for (Path root : roots) {
            if (!Files.exists(root)) {
                continue;
            }
            try (Stream<Path> all = Files.walk(root)) {
                all.filter(p -> Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS))
                        .filter(p -> !(p.toString() + "/").contains("/.git/"))
                        .forEach(out::add);
            }
        }
        return out;
    }
}
