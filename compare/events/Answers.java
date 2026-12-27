package dev.jharness.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.jharness.events.EventAnswers;
import java.io.BufferedWriter;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;

/** JHarness's own answers to the questions in a file made by compare.ts, one line each, in order. */
public final class Answers {
    static final Control CONTROL = new Control() {
        @Override
        public String state() {
            return "{}";
        }

        @Override
        public String send(String text) {
            return "";
        }

        @Override
        public String stop() {
            return "";
        }

        @Override
        public String answer(long id, String choice) {
            return "";
        }

        @Override
        public String mode(String mode) {
            return "";
        }
    };

    /** A read-only viewer, one with controls, and one with a remote name; and the cookie a pairing with it gave. */
    static final class Viewers {
        final List<SessionViewer> all = new ArrayList<>();
        final List<String> cookies = new ArrayList<>();

        Viewers() throws Exception {
            all.add(SessionViewer.start(new EventFeed(), 0));
            all.add(SessionViewer.start(new EventFeed(), 0, CONTROL));
            all.add(SessionViewer.start(new EventFeed(), 0, CONTROL, new SessionViewer.Remote(List.of("mac.ts.net", "b.ts.net"), "/x")));
            for (SessionViewer v : all) {
                if (v.controlToken() == null) {
                    cookies.add("none");
                    continue;
                }
                try (var s = new java.net.Socket("127.0.0.1", v.port())) {
                    s.getOutputStream().write(("GET /pair?c=" + v.newPairingCode() + " HTTP/1.1\r\nHost: 127.0.0.1:" + v.port()
                            + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    String r = new String(s.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
                    cookies.add(r.replaceAll("(?s).*Set-Cookie: ([^;]*);.*", "$1").replaceAll("(?s).*Set-cookie: ([^;]*);.*", "$1"));
                }
            }
        }

        String fill(JsonNode n, int i) {
            if (n == null || n.isNull()) {
                return null;
            }
            SessionViewer v = all.get(i);
            return n.asText().replace("{port}", "" + v.port()).replace("{watch}", v.token())
                    .replace("{control}", String.valueOf(v.controlToken())).replace("{cookie}", cookies.get(i));
        }
    }

    static String answer(String kind, JsonNode q, Path tree, Viewers viewers) throws Exception {
        String a = EventAnswers.answer(kind, q, tree);
        if (a != null) {
            return a;
        }
        switch (kind) {
            case "qr": {
                QrCode c = QrCode.of(q.get("text").asText());
                StringBuilder b = new StringBuilder(c.version() + " ");
                for (int y = -1; y <= c.size(); y++) {
                    for (int x = -1; x <= c.size(); x++) {
                        b.append(c.dark(x, y) ? 1 : 0);
                    }
                }
                return b + c.terminal(q.get("quiet").asInt(), false) + c.terminal(q.get("quiet").asInt(), true);
            }
            case "solomon":
                return HexFormat.of().formatHex(
                        QrCode.ReedSolomon.remainder(Base64.getDecoder().decode(q.get("bytes").asText()), q.get("degree").asInt()));
            case "refused": {
                int i = q.get("viewer").asInt();
                String uri = viewers.fill(q.get("uri"), i);
                return viewers.all.get(i).refused(q.get("method").asText(), viewers.fill(q.get("host"), i), viewers.fill(q.get("origin"), i),
                        URI.create(uri), viewers.fill(q.get("token"), i), viewers.fill(q.get("type"), i), viewers.fill(q.get("cookie"), i))
                        + " " + SessionViewer.hostName(viewers.fill(q.get("host"), i)).replace("" + viewers.all.get(i).port(), "P")
                        + " " + SessionViewer.query(URI.create(q.get("uri").asText().replaceAll("[{}]", "")).getRawQuery(), "t");
            }
            case "tail": {
                Path file = tree.resolve("tail-" + q.get("n").asInt());
                EventFeed feed = new EventFeed();
                Files.write(file, new byte[0]);
                List<String> seen = new ArrayList<>();
                feed.attach(seen::add);
                try (LogTail t = LogTail.start(file, feed)) {
                    for (JsonNode part : q.get("parts")) {
                        if (part.isNull()) {
                            Files.write(file, new byte[0]);
                        } else {
                            Files.write(file, Base64.getDecoder().decode(part.asText()), StandardOpenOption.APPEND);
                        }
                        t.readAvailable(0);
                        seen.add("/");
                    }
                }
                return String.join(" ", seen);
            }
            default:
                throw new IllegalArgumentException(kind);
        }
    }

    public static void main(String[] args) throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        Path tree = Files.createDirectories(Path.of(args[2]));
        Viewers viewers = new Viewers();
        try (var in = Files.lines(Path.of(args[0]));
                BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (String line : (Iterable<String>) in::iterator) {
                JsonNode q = mapper.readTree(line);
                String a;
                try {
                    a = answer(q.get("kind").asText(), q, tree, viewers);
                } catch (RuntimeException e) {
                    a = "no: " + e.getMessage();
                }
                // As JSON text: one line, and a lone surrogate stays visible.
                StringBuilder b = new StringBuilder();
                for (char c : a.toCharArray()) {
                    b.append(c < 32 || c > 126 || c == '\\' ? String.format("\\%04x", (int) c) : String.valueOf(c));
                }
                out.write(b.append('\n').toString());
            }
        }
        viewers.all.forEach(SessionViewer::close);
        System.exit(0);
    }
}
