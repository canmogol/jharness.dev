package shop;

import static org.junit.jupiter.api.Assertions.assertEquals;
import org.junit.jupiter.api.Test;

class CartTest {
    @Test void emptyCartCostsNothing() { assertEquals(0, new Cart().total()); }
    @Test void pricesAddUp() { var c = new Cart(); c.add(250); c.add(750); assertEquals(1000, c.total()); }
    @Test void discountStartsAt100Euros() { var c = new Cart(); c.add(10_000); assertEquals(9_000, c.discounted()); }
}
