public final class Express implements Shipping {
    @Override
    public long cost(int grams) {
        return 1290 + grams / 50;
    }
}
