package dev.jharness.security;

import java.nio.file.Path;
import java.util.List;

/** The original's deny list and file policy as ours are since spec 256: without regard to case on every system. There only macOS had it so. */
public final class AnyCase {
    private AnyCase() {}

    public static DenyList deny(List<String> globs) {
        return DenyList.withCase(globs, true);
    }

    public static FilePolicy policy(Workspace workspace, List<Path> mounts, List<String> deny, Path home) {
        FilePolicy p = new FilePolicy(workspace, mounts, deny, home);
        try {
            var f = FilePolicy.class.getDeclaredField("deny");
            f.setAccessible(true);
            f.set(p, deny(deny));
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
        return p;
    }
}
