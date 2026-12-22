public final class Receipt {
    private Receipt() {
    }

    public static String line(String item, double amount) {
        return item + " " + ((long) (amount * 100) / 100.0);
    }
}
