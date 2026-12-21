package dev.jharness.process;

/** Spec 092 tests: a program that prints and keeps running, as a dev server does. */
public final class Ticker {

    private Ticker() {}

    public static void main(String[] args) throws Exception {
        switch (args[0]) {
            case "serve" -> {
                System.out.println("starting");
                System.out.flush();
                Thread.sleep(300); // real time: a child program that starts slowly
                System.out.println("ready on " + System.getenv("HTTP_PROXY"));
                System.out.flush();
                Thread.sleep(30_000); // real time: a child program that keeps running
            }
            case "listen" -> {
                // Spec 093: a server on the port in JHARNESS_TEST_PORT, inside the sandbox, as a dev server listens.
                try (var server = new java.net.ServerSocket(Integer.parseInt(args[1]))) {
                    System.out.println("listening");
                    System.out.flush();
                    while (true) {
                        try (var c = server.accept()) {
                            c.getOutputStream()
                                    .write("hello from the sandbox\n"
                                            .getBytes(java.nio.charset.StandardCharsets.UTF_8));
                        }
                    }
                }
            }
            case "pwd" -> {
                // Spec 150: the folder the tool runs in.
                System.out.println("cwd " + new java.io.File(".").getCanonicalPath());
                System.out.flush();
            }
            case "fail" -> {
                System.out.println("broken");
                System.exit(3);
            }
            default -> {
                for (int i = 0; i < 3000; i++) {
                    System.out.println("line " + i);
                }
                System.out.flush();
                Thread.sleep(30_000); // real time: a child program that keeps running
            }
        }
    }
}
