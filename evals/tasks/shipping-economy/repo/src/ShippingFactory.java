public final class ShippingFactory {
    private ShippingFactory() {
    }

    public static Shipping of(String kind) {
        switch (kind) {
            case "standard":
                return new Standard();
            case "express":
                return new Express();
            default:
                return null;
        }
    }
}
