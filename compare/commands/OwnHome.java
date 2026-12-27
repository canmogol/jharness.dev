package dev.jharness.cli;

/** The original reads the user's secrets from user.home, whatever --home says: it runs here only with a made-up one, which the caller names twice. */
final class OwnHome {
    static void check() {
        String own = System.getenv("OWN_HOME");
        if (own == null || own.isBlank() || !own.equals(System.getProperty("user.home"))) {
            System.err.println("compare: the original needs -Duser.home=FOLDER of a made-up home, and OWN_HOME=FOLDER");
            System.exit(3);
        }
    }

    private OwnHome() {}
}
