import java.util.ArrayList;
import java.util.List;

// Reads the export format: one contact per line, fields separated by ';'.
public final class ContactParser {
    private ContactParser() {
    }

    public static Contact parseLine(String line) {
        String[] f = line.split(";", -1);
        if (f.length < 2) {
            throw new IllegalArgumentException("not a contact: " + line);
        }
        return new Contact(f[0].strip(), f[1].strip());
    }

    public static List<Contact> parse(String text) {
        List<Contact> out = new ArrayList<>();
        for (String line : text.split("\n")) {
            if (!line.isBlank()) {
                out.add(parseLine(line));
            }
        }
        return out;
    }
}
