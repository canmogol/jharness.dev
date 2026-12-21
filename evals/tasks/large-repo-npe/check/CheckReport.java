import com.acme.model.Address;
import com.acme.model.Customer;
import com.acme.report.ReportBuilder;
import java.util.List;

public class CheckReport {
    public static void main(String[] args) {
        String got = ReportBuilder.build(List.of(new Customer("Bo", new Address("Main St 1", "Oslo")), Customer.walkIn("Ann")));
        if (!got.equals("Bo (OSLO)\nAnn (walk-in)\n")) {
            throw new AssertionError("got " + got);
        }
        System.out.println("ok");
    }
}
