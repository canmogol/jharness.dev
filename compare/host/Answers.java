package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.nio.file.*;
import java.nio.file.attribute.*;
import java.security.MessageDigest;
import java.util.*;

/** The original's answers to compare.ts's questions about diffs, reads, charsets, api docs, and plain files with checkpoints. */
public final class Answers {
    static Path base;

    public static void main(String[] args) throws Exception {
        if (args.length == 1) {
            for (Charset c : Charset.availableCharsets().values()) {
                System.out.println(c.name() + "\t" + String.join(" ", c.aliases()));
            }
            return;
        }
        base = Path.of(args[2]).toAbsolutePath();
        Files.createDirectories(base);
        try (var in = Files.newBufferedReader(Path.of(args[0]));
                var out = Files.newBufferedWriter(Path.of(args[1]))) {
            int n = 0;
            for (String line; (line = in.readLine()) != null; n++) {
                JsonNode q = Json.parse(line);
                String a;
                try {
                    a = answer(q, n);
                } catch (IllegalArgumentException | IOException | IllegalStateException e) {
                    a = "E: " + e.getMessage();
                }
                // Escaped, as half a surrogate pair can't be written.
                for (char c : Json.write(Json.object().put("a", a)).toCharArray()) {
                    out.write(c < 128 ? String.valueOf(c) : String.format("\\u%04x", (int) c));
                }
                out.write('\n');
            }
        }
    }

    static String answer(JsonNode q, int n) throws Exception {
        return switch (q.get("kind").asText()) {
            case "diff" -> Diffs.unified(q.get("path").asText(), text(q.get("before")), text(q.get("after")));
            case "read" -> read(q, n);
            case "charset" -> charset(q.get("name").asText());
            case "lenient" -> new String(Base64.getDecoder().decode(q.get("data").asText()), StandardCharsets.UTF_8);
            case "docs" -> docs(q);
            case "scene", "history" -> scene(q, n);
            default -> throw new IllegalStateException("what?");
        };
    }

    static String text(JsonNode n) {
        return n.isNull() ? null : n.asText();
    }

    static String brief(String s) throws Exception {
        return s.length() < 400 ? s : s.substring(0, 200) + "#" + s.length() + "#" + sha(s.getBytes(StandardCharsets.UTF_16LE));
    }

    static String sha(byte[] b) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
    }

    static String read(JsonNode q, int n) throws Exception {
        ObjectNode o = (ObjectNode) q.get("options");
        boolean lines = q.get("text").asBoolean();
        if (lines) {
            Reads.checkTextOptions(o);
        } else {
            Reads.checkByteOptions(o);
        }
        Path f = Files.write(base.resolve("r"), Base64.getDecoder().decode(q.get("data").asText()));
        String d = Reads.describe(o);
        try (var ch = PlainFiles.openForReading(base, f)) {
            if (lines) {
                return d + brief(Reads.text(ch, "REL", o));
            }
            ObjectNode r = Reads.bytes(ch, "REL", o);
            r.put("content", brief(r.get("content").asText()));
            return d + Json.write(r);
        }
    }

    /** What every sequence of one and two bytes, and many longer ones, gives: hashed for each first byte. */
    static String charset(String name) throws Exception {
        Charset c = Charset.forName(name);
        StringBuilder all = new StringBuilder(c.name());
        for (int i = 0; i < 256; i++) {
            StringBuilder b = new StringBuilder();
            b.append(one(c, i));
            for (int j = 0; j < 256; j++) {
                b.append(one(c, i, j));
                b.append(one(c, i, j, (i * 7 + j * 3) & 255, (i + j * 11) & 255));
                b.append(one(c, i, 0x30 + j % 10, 0x81 + (i * 5 + j) % 126, 0x30 + j / 26));
                b.append(one(c, i, 0xa1 + j % 94, 0xa1 + (i * 3 + j / 2) % 94));
            }
            all.append(' ').append(sha(b.toString().getBytes(StandardCharsets.UTF_16LE)), 0, 8);
        }
        return all.toString();
    }

    static String one(Charset c, int... bytes) {
        byte[] b = new byte[bytes.length];
        for (int i = 0; i < b.length; i++) {
            b[i] = (byte) bytes[i];
        }
        var d = c.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
        var in = ByteBuffer.wrap(b);
        var out = java.nio.CharBuffer.allocate(16);
        var r = d.decode(in, out, false);
        out.flip();
        return out + "|" + in.position() + (r.isError() ? "!" : "") + "\n";
    }

    static String docs(JsonNode q) {
        ApiDocs d = q.get("source").isNull() ? ApiDocs.shipped() : new ApiDocs(q.get("source").asText());
        String what = q.get("what").asText();
        return switch (what) {
            case "help" -> d.help(text(q.get("name")), text(q.get("guide")));
            case "lists" -> d.helpOnly() + " " + d.methods();
            default -> d.prompt();
        };
    }

    // --- files and checkpoints

    /** What "hold" read, until "give" writes it: the two halves of a move. None that is too large, as in HostApi. */
    static final Map<String, PlainFiles.Kept> held = new HashMap<>();

    static String scene(JsonNode q, int n) throws Exception {
        held.clear();
        Path top = Files.createDirectories(base.resolve("s" + n)).toRealPath();
        Path ws = Files.createDirectories(top.resolve("ws"));
        Files.writeString(Files.createDirectories(top.resolve("outside")).resolve("o"), "outside\n");
        Path root = Files.createDirectories(top.resolve("home/.jharness/checkpoints/p")).resolve("s-1");
        EventBus bus = new EventBus("s-1");
        StringBuilder out = new StringBuilder();
        bus.subscribe(e -> {
            ObjectNode j = Json.object();
            j.put("type", e.type());
            j.setAll(e.body());
            out.append("event ").append(Json.write(j)).append('\n');
        });
        Checkpoints cp = new Checkpoints(root, ws, bus, () -> Origin.main(1));
        for (JsonNode op : q.get("ops")) {
            String r;
            try {
                r = step(op, ws, top, cp, root);
            } catch (Exception e) {
                Throwable x = e;
                String m = e instanceof UncheckedIOException && e.getMessage().startsWith("cannot") ? e.getMessage() + ": " : "";
                while (x instanceof UncheckedIOException) {
                    x = x.getCause();
                }
                r = "E: " + m + x.getMessage();
            }
            if (r != null) {
                out.append(op.get(0).asText()).append(" ").append(r).append('\n');
            }
        }
        tree(top, top, out);
        for (int t = 1; t < 5; t++) {
            if (Files.exists(root.resolve(t + "/manifest.json"))) {
                out.append(Json.write(Checkpoints.manifest(root, t))).append('\n');
            }
        }
        return out.toString().replace(top.toString(), "TOP");
    }

    static Set<PosixFilePermission> perms(JsonNode n) {
        if (n == null || n.isNull()) {
            return null;
        }
        int m = n.asInt();
        Set<PosixFilePermission> s = EnumSet.noneOf(PosixFilePermission.class);
        var all = PosixFilePermission.values();
        for (int i = 0; i < 9; i++) {
            if ((m & (0400 >> i)) != 0) {
                s.add(all[i]);
            }
        }
        return s;
    }

    static String octal(Set<PosixFilePermission> p) {
        int m = 0;
        for (var x : p) {
            m |= 0400 >> x.ordinal();
        }
        return Integer.toOctalString(m);
    }

    static String step(JsonNode op, Path ws, Path top, Checkpoints cp, Path root) throws Exception {
        String what = op.get(0).asText();
        JsonNode one = op.get(1), two = op.get(2), three = op.get(3), four = op.get(4);
        switch (what) {
            // The user's own changes; one that fails leaves the same on both sides.
            case "put", "add", "big", "rm", "mkdir", "link", "hard", "chmod", "fifo", "mv" -> {
                Path f = ws.resolve(one.asText());
                try {
                    switch (what) {
                        case "put" -> {
                            if (!Files.exists(f, LinkOption.NOFOLLOW_LINKS) || Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                                Files.writeString(f, two.asText());
                            }
                        }
                        case "add" -> {
                            if (Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                                Files.writeString(f, two.asText(), StandardOpenOption.APPEND);
                            }
                        }
                        case "big" -> {
                            if (Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                                Files.write(f, new byte[(int) Checkpoints.MAX_BYTES + 1]);
                            }
                        }
                        case "rm" -> Files.delete(f);
                        case "mkdir" -> Files.createDirectory(f);
                        case "link" -> Files.createSymbolicLink(f, two.asText().equals("o") ? top.resolve("outside/o") : top.resolve("outside"));
                        case "hard" -> Files.createLink(f, ws.resolve(two.asText()));
                        case "chmod" -> {
                            if (!Files.isSymbolicLink(f)) {
                                Files.setAttribute(f, "unix:mode", two.asInt());
                            }
                        }
                        case "fifo" -> {
                            if (!Files.exists(f, LinkOption.NOFOLLOW_LINKS)) {
                                new ProcessBuilder("mkfifo", f.toString()).redirectErrorStream(true).start().waitFor();
                            }
                        }
                        default -> Files.move(f, ws.resolve(two.asText()), StandardCopyOption.ATOMIC_MOVE);
                    }
                } catch (IOException e) {
                    // Nothing happened.
                }
                return null;
            }
            case "write" -> {
                PlainFiles.write(ws, ws.resolve(one.asText()), two.asText().getBytes(StandardCharsets.UTF_8), three.asBoolean(), perms(four));
                return "ok";
            }
            case "save" -> {
                PlainFiles.save(ws, ws.resolve(one.asText()), two.asText().getBytes(StandardCharsets.UTF_8), perms(three));
                return "ok";
            }
            case "read" -> {
                byte[] b = PlainFiles.read(ws, ws.resolve(one.asText()));
                return b == null ? "null" : new String(b, StandardCharsets.UTF_8);
            }
            case "open" -> {
                try (var ch = PlainFiles.openForReading(ws, ws.resolve(one.asText()))) {
                    return "" + ch.size();
                }
            }
            case "keep" -> {
                var k = PlainFiles.keep(ws, ws.resolve(one.asText()));
                return k == null ? "null" : octal(k.perms()) + " " + new String(k.data(), StandardCharsets.UTF_8);
            }
            case "delete" -> {
                PlainFiles.delete(ws, ws.resolve(one.asText()), two.asBoolean());
                return "ok";
            }
            case "removeFolder" -> {
                PlainFiles.removeFolder(ws, ws.resolve(one.asText()));
                return "ok";
            }
            case "before" -> {
                return "" + cp.beforeChange(one.asInt(), ws.resolve(two.asText()), two.asText(), three.asBoolean());
            }
            case "restores" -> {
                Path f = ws.resolve(two.asText());
                String stamp = Checkpoints.stamp(f), text = three.asText();
                boolean saved = cp.beforeChange(one.asInt(), f, two.asText(), false);
                if (!text.isEmpty()) {
                    Files.deleteIfExists(f);
                }
                if (!text.isEmpty() && !text.equals("none")) {
                    Files.createDirectories(f.getParent());
                    Files.writeString(f, text);
                }
                Map<Path, String> stamps = new HashMap<>();
                stamps.put(f, stamp);
                return saved + " " + cp.settle(one.asInt(), stamps, saved ? Set.of(f) : Set.of());
            }
            case "after" -> cp.afterChange(one.asInt(), ws.resolve(two.asText()));
            case "hold" -> {
                var k = PlainFiles.keep(ws, ws.resolve(one.asText()));
                if (k != null && k.data().length > Checkpoints.MAX_BYTES) {
                    k = null;
                }
                if (k == null) {
                    held.remove(one.asText());
                } else {
                    held.put(one.asText(), k);
                }
                return k == null ? "null" : "ok";
            }
            case "give" -> {
                var k = held.get(one.asText());
                if (k == null) {
                    return "nothing";
                }
                byte[] more = three.asText().getBytes(StandardCharsets.UTF_8), all = Arrays.copyOf(k.data(), k.data().length + more.length);
                System.arraycopy(more, 0, all, k.data().length, more.length);
                PlainFiles.write(ws, ws.resolve(two.asText()), all, true, k.perms());
            }
            case "moved", "copied" -> {
                Map<Path, Path> moves = new LinkedHashMap<>();
                two.forEach(m -> moves.put(ws.resolve(m.get(0).asText()), ws.resolve(m.get(1).asText())));
                if (what.equals("moved")) {
                    cp.moved(one.asInt(), moves);
                } else {
                    cp.copied(one.asInt(), moves);
                }
            }
            case "changed" -> {
                return "" + cp.changed(one.asInt(), ws.resolve(two.asText()));
            }
            case "forget" -> cp.forget(one.asInt(), ws.resolve(two.asText()));
            case "forgetUnchanged" -> cp.forgetUnchanged(one.asInt(), ws.resolve(two.asText()));
            case "changedSince" -> {
                return "" + cp.changedSince(one.asInt(), ws.resolve(two.asText()));
            }
            case "git" -> cp.touchedGit(one.asInt(), two.asText());
            case "turns" -> {
                return cp.turns().toString();
            }
            case "diff" -> {
                return cp.diff(one.asInt());
            }
            case "restore" -> {
                var r = cp.restore(one.asInt(), two.asBoolean());
                var b = new StringBuilder();
                for (var x : r.blocked()) {
                    b.append(x.file()).append(' ').append(x.kind().name().toLowerCase(Locale.ROOT)).append(' ').append(x.at()).append(' ')
                            .append(x.todo(s -> "<" + s + ">")).append(';');
                }
                return r.message() + "\n" + r.browserMessage() + "\n" + r.done() + r.restored() + r.conflicts() + r.notRestorable() + r.gitOps() + r.turns()
                        + r.notes() + r.again() + b;
            }
            default -> throw new IllegalStateException(what);
        }
        return "ok";
    }

    /** Every name below top: its kind, bits, names, and text or target. */
    static void tree(Path top, Path dir, StringBuilder out) throws Exception {
        List<Path> names = new ArrayList<>();
        try (var l = Files.newDirectoryStream(dir)) {
            l.forEach(names::add);
        }
        names.sort(Comparator.comparing(Path::toString));
        for (Path p : names) {
            var a = Files.readAttributes(p, "unix:mode,nlink,isDirectory,isRegularFile,isSymbolicLink", LinkOption.NOFOLLOW_LINKS);
            boolean folder = (boolean) a.get("isDirectory"), file = (boolean) a.get("isRegularFile"), link = (boolean) a.get("isSymbolicLink");
            out.append(top.relativize(p)).append(' ').append(link ? "" : Integer.toOctalString((int) a.get("mode"))).append(' ')
                    .append(folder ? "" : a.get("nlink").toString()).append(' ');
            if (link) {
                out.append(Files.readSymbolicLink(p));
            } else if (file) {
                Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rw-------"));
                out.append(Files.size(p) > 1000 ? sha(Files.readAllBytes(p)) : Files.readString(p, StandardCharsets.ISO_8859_1));
            }
            out.append('\n');
            if (folder) {
                Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwx------"));
                tree(top, p, out);
            }
        }
    }
}
