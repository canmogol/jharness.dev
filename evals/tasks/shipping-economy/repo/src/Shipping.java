public interface Shipping {
    /** The cost in cents of a parcel of this many grams. */
    long cost(int grams);
}
