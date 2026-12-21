public final class Standard implements Shipping {
    @Override
    public long cost(int grams) {
        return 490 + grams / 100;
    }
}
