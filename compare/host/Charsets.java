// Writes the JDK's own tables of the charsets that api.readBytes decodes by table: compare/host/charsets.sh.
import java.io.*;
import java.nio.*;
import java.nio.charset.*;
import java.nio.file.*;
import java.util.*;

public class Charsets {
    static final char NONE = 0xfffd;

    /** The one character that the bytes stand for, or NONE. */
    static char one(Charset c, int... b) {
        byte[] in = new byte[b.length];
        for (int i = 0; i < in.length; i++) in[i] = (byte) b[i];
        try {
            CharBuffer out = c.newDecoder().decode(ByteBuffer.wrap(in));
            return out.length() == 1 ? out.get(0) : NONE;
        } catch (CharacterCodingException e) {
            return NONE;
        }
    }

    public static void main(String[] args) throws Exception {
        var names = new StringBuilder();
        var tables = new ByteArrayOutputStream();
        for (Charset c : Charset.availableCharsets().values()) {
            String decoder = c.newDecoder().getClass().getName().replaceAll(".*\\.", "");
            boolean two = decoder.equals("DoubleByte$Decoder") || c.name().equals("EUC-JP") || c.name().equals("GB18030");
            boolean one = decoder.equals("SingleByte$Decoder") || c.name().equals("US-ASCII") || c.name().equals("ISO-8859-1");
            boolean utf = c.name().matches("UTF-(8|16|32)(BE|LE)?|x-UTF-16LE-BOM|X-UTF-32[BL]E-BOM");
            if (!one && !two && !utf) continue;
            var t = new ArrayList<Character>();
            if (!utf) for (int i = 0; i < 256; i++) t.add(one(c, i));
            var leads = new ArrayList<Integer>();
            if (two)
                for (int i = 0; i < 256; i++) {
                    if (t.get(i) != NONE) continue;
                    var row = new ArrayList<Character>();
                    for (int j = 0; j < 256; j++) row.add(one(c, i, j));
                    if (row.stream().allMatch(x -> x == NONE)) continue;
                    leads.add(i);
                    t.addAll(row);
                }
            if (c.name().equals("EUC-JP"))
                for (int i = 0; i < 256; i++) for (int j = 0; j < 256; j++) t.add(one(c, 0x8f, i, j));
            if (c.name().equals("GB18030"))
                for (int i = 0; i <= 0x99fb; i++) t.add(one(c, 0x81 + i / 12600, 0x30 + i / 1260 % 10, 0x81 + i / 10 % 126, 0x30 + i % 10));
            for (char x : t) { tables.write(x & 0xff); tables.write(x >> 8); }
            names.append(c.name()).append('\t').append(String.join(" ", new TreeSet<>(c.aliases()))).append('\t')
                    .append(String.join(" ", leads.stream().map(String::valueOf).toList())).append('\t').append(t.size()).append('\n');
        }
        Files.writeString(Path.of(args[0], "names"), names);
        Files.write(Path.of(args[0], "tables"), tables.toByteArray());
    }
}
