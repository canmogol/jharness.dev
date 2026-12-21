package shop;

/** An order; its total is in cents. */
public record Order(String id, long totalCents) {
}
