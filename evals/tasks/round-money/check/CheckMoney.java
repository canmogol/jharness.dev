public class CheckMoney {
    static void eq(Object want, Object got) {
        if (!want.equals(got)) {
            throw new AssertionError("expected " + want + " but got " + got);
        }
    }

    public static void main(String[] args) {
        eq(2.35, Money.round(2.349));
        eq(1.0, Money.round(0.996));
        eq(10.13, Invoice.total(10.126));
        eq(12.38, Invoice.total(5.006, 7.37));
        eq("tea 7.34", Receipt.line("tea", 7.339));
        eq(1.91, TaxReport.tax(10.06, 0.19));
        System.out.println("ok");
    }
}
