public class CheckShipping {
    static void eq(long want, long got) {
        if (want != got) {
            throw new AssertionError("expected " + want + " but got " + got);
        }
    }

    public static void main(String[] args) throws Exception {
        Shipping e = ShippingFactory.of("economy");
        eq(300, e.cost(0));
        eq(301, e.cost(1));
        eq(301, e.cost(10));
        eq(302, e.cost(11));
        eq(900, e.cost(100000));
        eq(490, ShippingFactory.of("standard").cost(0));
        try {
            ShippingFactory.of("teleport");
            throw new AssertionError("no exception for an unknown kind");
        } catch (IllegalArgumentException x) {
            if (!x.getMessage().contains("teleport")) {
                throw new AssertionError("the message doesn't name the kind: " + x.getMessage());
            }
        }
        System.out.println("ok");
    }
}
