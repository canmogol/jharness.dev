import java.util.List;
import shop.Order;
import shop.OrderService;
import shop.Report;

public class CheckReport {
    static void eq(Object want, Object got) {
        if (!want.equals(got)) {
            throw new AssertionError("expected " + want + " but got " + got);
        }
    }

    public static void main(String[] args) {
        eq("A-1: 12.34", Report.line(new Order("A-1", 1234)));
        eq("B-2: 0.05", Report.line(new Order("B-2", 5)));
        eq(List.of("C-3: 100.00"), OrderService.lines(List.of(new Order("C-3", 10000))));
        System.out.println("ok");
    }
}
