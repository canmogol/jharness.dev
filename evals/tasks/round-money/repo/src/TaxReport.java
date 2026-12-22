public final class TaxReport {
    private TaxReport() {
    }

    public static double tax(double net, double rate) {
        return (long) ((net * rate) * 100) / 100.0;
    }
}
