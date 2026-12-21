package app;

import java.io.IOException;
import java.io.InputStream;
import java.util.Properties;

public final class Greeter {
    private Greeter() {
    }

    public static String greeting(String name) throws IOException {
        Properties p = new Properties();
        try (InputStream in = Greeter.class.getResourceAsStream("greetings.properties")) {
            if (in == null) {
                throw new IOException("greetings.properties not found");
            }
            p.load(in);
        }
        return String.format(p.getProperty("greeting"), name);
    }

    public static void main(String[] args) throws IOException {
        System.out.println(greeting(args.length > 0 ? args[0] : "world"));
    }
}
