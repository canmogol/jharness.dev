package dev.jharness.events;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** For tests on macOS: the paths of one folder that start with a name the system reserves at the top of the disk. */
public final class OtherNames {

    private OtherNames() {}

    public static List<Path> of(Path real) throws IOException {
        List<Path> out = new ArrayList<>();
        for (String top : List.of(
                "/.nofollow",
                "/.NoFollow",
                "/.nofollow/System/Volumes/Data",
                "/.resolve/1",
                "/.resolve/1/System/Volumes/Data")) {
            out.add(Path.of(top + real));
        }
        out.add(Path.of("/.vol/" + Files.getAttribute(real, "unix:dev") + "/" + Files.getAttribute(real, "unix:ino")));
        return out;
    }
}
