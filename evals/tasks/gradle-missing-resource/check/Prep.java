import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.stream.Stream;

// Review F8 of PR #352: copies the project's resources to .eval/res with another greeting in every
// greetings.properties, wherever the fix put it, so a hard-coded greeting can't pass.
public class Prep {
    public static void main(String[] args) throws IOException {
        Path from = Path.of("src/main/resources");
        Path to = Path.of(".eval/res");
        try (Stream<Path> files = Files.walk(from)) {
            for (Path p : files.filter(Files::isRegularFile).toList()) {
                Path dest = to.resolve(from.relativize(p).toString());
                Files.createDirectories(dest.getParent());
                if (p.getFileName().toString().equals("greetings.properties")) {
                    Files.writeString(dest, "greeting=Hi there, %s.\n");
                } else {
                    Files.copy(p, dest);
                }
            }
        }
    }
}
