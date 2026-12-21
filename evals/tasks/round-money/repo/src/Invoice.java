public final class Invoice {
    private Invoice() {
    }

    public static double total(double... lines) {
        double sum = 0;
        for (double l : lines) {
            sum += l;
        }
        return (long) (sum * 100) / 100.0;
    }
}
