import java.util.List;

public class CheckContacts {
    static void eq(Object want, Object got) {
        if (!want.equals(got)) {
            throw new AssertionError("expected " + want + " but got " + got);
        }
    }

    public static void main(String[] args) {
        Contact a = new Contact("Ann", "123", "ann@example.org");
        eq("ann@example.org", a.email());
        eq(a, ContactParser.parseLine("Ann;123;ann@example.org"));
        eq(new Contact("Bob", "456", ""), ContactParser.parseLine("Bob;456"));
        eq("Ann;123;ann@example.org", ContactWriter.line(a));
        List<Contact> both = ContactParser.parse("Ann;123;ann@example.org\nBob;456\n");
        eq("Ann;123;ann@example.org\nBob;456;\n", ContactWriter.write(both));
        eq(both, ContactParser.parse(ContactWriter.write(both)));
        System.out.println("ok");
    }
}
