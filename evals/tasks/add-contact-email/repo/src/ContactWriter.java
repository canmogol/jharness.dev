import java.util.List;

// Writes contacts back in the export format.
public final class ContactWriter {
    private ContactWriter() {
    }

    public static String line(Contact c) {
        return c.name() + ";" + c.phone();
    }

    public static String write(List<Contact> contacts) {
        StringBuilder sb = new StringBuilder();
        for (Contact c : contacts) {
            sb.append(line(c)).append('\n');
        }
        return sb.toString();
    }
}
