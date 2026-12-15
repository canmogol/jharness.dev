package dev.jharness.process;

import java.nio.file.Path;
import java.util.List;

/** Spike helper: prints the Seatbelt profile ChildSandbox builds for a run without grants. */
public final class PrintSeatbelt {
    public static void main(String[] a) {
        Path home = Path.of(a[0]);
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(Path.of(a[1]), Path.of(a[2]), home);
        System.out.print(ChildSandbox.seatbeltProfile(p, ChildSandbox.Grants.NONE, null, java.util.Optional.empty(), false));
    }
}
