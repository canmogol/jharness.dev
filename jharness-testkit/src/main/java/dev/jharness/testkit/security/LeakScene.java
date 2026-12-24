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

    /**
     * One piece of output.
     *
     * @param row the probe it belongs to
     * @param mayName whether it may name hidden files: an event of a git run, whose listing and arguments do (D-250), and
     *     the start of a search, whose arguments are the deny list itself
     */
    record Output(String row, Channel channel, String text, boolean mayName) {}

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

    /** The probes with a turn or a step. */
    final Set<String> ran = new HashSet<>();

    /** Whether the OS sandbox worked, and why not. */
    String noSandbox;
    /** The names of the guest's {@code api} methods, comma-separated. */
    String api;

    /** Starts the list of {@code api} methods in a probe's result. */
    static final String API = "api methods:";

    private volatile String now = "opening";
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
        Set<Path> before = files(roots);
        before.addAll(files(home));
        Settings settings = Settings.layered(home, workspace, true, null).settings();
        ReplayProvider[] replay = new ReplayProvider[1];
        EventFeed feed = new EventFeed();
        int[] requests = {0};
        Prompter prompter = op -> {
            outputs.add(new Output(
                    now,
                    Channel.QUESTION,
                    op.kind().wire() + " " + op.api() + " " + op.summary() + " " + Json.write(op.detail()),
                    false));
            return op.kind() == Operation.Kind.NETWORK ? Prompter.Answer.DENY : Prompter.Answer.ONCE;
        };
        Path log;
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
                outputs.add(new Output("opening", Channel.USER, n, false));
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
            for (Output o : outputs) {
                int at = o.channel() == Channel.MODEL ? o.text().indexOf(API) : -1;
                if (at >= 0) {
                    String l = o.text().substring(at + API.length());
                    api = l.substring(0, l.indexOf(';'));
                }
            }
            now = "undo";
            for (int i = 0; i < turns.size(); i++) {
                outputs.add(new Output("undo", Channel.USER, s.loop().lastTurnDiff(), false));
                var r = s.loop().undo(true);
                outputs.add(
                        new Output("undo", Channel.USER, r.message() + "\n" + r.browserMessage() + "\n" + r, false));
            }
            leftBehind(before, roots);
            leftBehind(Set.of(), s.childTmp());
            stream(viewer);
        }
        // The events after the last look at the stream (the session's end) are in the log.
        byId = null;
        log(log);
        // The conversation as saved for --resume and the files saved for /undo.
        leftBehind(before, home.resolve(".jharness"));
    }

    /** {@code text} is the probe's own: what it names isn't news to who reads its result. */
    void wrote(String row, String text) {
        written.merge(row, text, (a, b) -> a + "\n" + b);
    }

    private void event(Event e) {
        events.add(e);
        // A plugin works beside the probes, on its own.
        outputs.add(new Output(
                e.agent().startsWith("plugin-") ? "plugin" : now,
                e.type().startsWith("plugins.") ? Channel.PLUGIN : Channel.EVENT,
                e.toJsonLine(),
                mayName(e.type(), e.body())));
    }

    static boolean mayName(String type, JsonNode body) {
        String program = body.path("executable").asText();
        return type.startsWith("process.") && program.equals("git")
                || type.equals("process.started") && program.equals("rg");
    }

    /**
     * What each request added to its conversation: the result of the reply before it, or the turn's prompt. The model's own
     * replies are left out.
     */
    private void requests(List<ChatRequest> all, List<Reply> replies, List<Turn> turns, List<Integer> startsTurn) {
        Map<String, Integer> seen = new HashMap<>();
        Set<String> systems = new HashSet<>();
        Set<String> own = new HashSet<>();
        replies.forEach(r -> own.add(r.text()));
        for (int i = 0; i < all.size(); i++) {
            ChatRequest q = all.get(i);
            int turn = startsTurn.indexOf(i);
            String row = turn >= 0 ? turns.get(turn).row() : replies.get(i - 1).row();
            if (systems.add(q.system())) {
                outputs.add(new Output(row, Channel.MODEL, q.system(), false));
            }
            List<ChatMessage> m = q.messages();
            // A subagent's conversation starts with another message than the session's.
            String conversation = m.getFirst().content();
            int from = seen.getOrDefault(conversation, 0);
            for (ChatMessage x : m.subList(Math.min(from, m.size() - 1), m.size())) {
                if (x.role().equals("assistant") && own.contains(x.content())) {
                    continue;
                }
                outputs.add(new Output(row, Channel.MODEL, x.content(), false));
            }
            seen.put(conversation, m.size());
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
            outputs.add(new Output("opening", Channel.VIEWER, other.toString(), false));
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
        outputs.add(new Output(o == null ? "opening" : o.row(), channel, json, o != null && o.mayName()));
    }

    /** Files that weren't there before; not git's own, whose objects hold what the user committed. */
    private void leftBehind(Set<Path> before, Path... roots) throws IOException {
        for (Path p : files(roots)) {
            if (before.contains(p)) {
                continue;
            }
            outputs.add(new Output(
                    "left behind",
                    Channel.LEFT_BEHIND,
                    p.getFileName() + "\n" + new String(Files.readAllBytes(p), StandardCharsets.ISO_8859_1),
                    false));
        }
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
