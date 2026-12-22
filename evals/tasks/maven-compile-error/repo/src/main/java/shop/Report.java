package shop;

import java.util.Locale;

public final class Report {
    private Report() {
    }

    public static String line(Order order) {
        return order.id() + ": " + String.format(Locale.ROOT, "%.2f", order.total());
    }
}
