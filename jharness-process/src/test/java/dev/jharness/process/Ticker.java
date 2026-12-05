package dev.jharness.process;

/** Spec 092 tests: a program that prints and keeps running, as a dev server does. */
public final class Ticker {

    private Ticker() {}

    public static void main(String[] args) throws Exception {
        switch (args[0]) {
            case "serve" -> {
                System.out.println("starting");
                System.out.flush();
                Thread.sleep(300);
                System.out.println("ready on " + System.getenv("HTTP_PROXY"));
                System.out.flush();
                Thread.sleep(30_000);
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
                Thread.sleep(30_000);
            }
        }
    }
}
