package dev.jharness.process;

import java.nio.file.Path;
import java.util.List;

/** Spike helper: prints the bubblewrap argv ChildSandbox builds, one argument per line. */
public final class PrintArgs {
    public static void main(String[] a) throws Exception {
        Path home = Path.of(a[0]);
        ChildSandbox.Policy p = ChildSandbox.Policy.forSession(home.resolve("ws"), home.resolve("sess/tmp"), home);
        boolean net = a.length > 1 && a[1].equals("net");
        ChildSandbox.Grants g = new ChildSandbox.Grants(List.of(home.resolve(".cache/jh-containers")), net);
        ChildSandbox.ProxyRoute r = new ChildSandbox.ProxyRoute(18080, home.resolve("sess/net/proxy.sock"), "u", "p");
        for (String s : ChildSandbox.bubblewrapArgs(p, home.resolve("ws"), g, net ? r : null)) {
            System.out.println(s);
        }
    }
}
