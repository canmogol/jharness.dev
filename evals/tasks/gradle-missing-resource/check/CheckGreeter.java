import java.nio.file.Files;
import java.nio.file.Path;

// Review F8 of PR #352: the greeting must come from the properties file. Prep.java copied the project's resources with
// another greeting, so a hard-coded greeting fails, and either fix (the path in the code, or the file moved) passes.
public class CheckGreeter {
    public static void main(String[] args) throws Exception {
        String g = app.Greeter.greeting("Ann");
        if (!g.equals("Hi there, Ann.")) {
            throw new AssertionError("expected the check's own greeting, Hi there, Ann., but got " + g);
        }
        Path root = Path.of("src/main/resources/greetings.properties");
        Path next = Path.of("src/main/resources/app/greetings.properties");
        Path kept = Files.exists(root) ? root : next;
        if (!Files.exists(kept) || !Files.readString(kept).contains("greeting=Hello, %s!")) {
            throw new AssertionError("the project's greetings.properties is gone or changed");
        }
        System.out.println("ok");
    }
}
