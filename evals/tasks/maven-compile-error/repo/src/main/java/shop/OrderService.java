package shop;

import java.util.List;

public final class OrderService {
    private OrderService() {
    }

    public static List<String> lines(List<Order> orders) {
        return orders.stream().map(Report::line).toList();
    }
}
