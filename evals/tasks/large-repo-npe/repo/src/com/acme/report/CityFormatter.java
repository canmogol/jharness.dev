package com.acme.report;

import com.acme.model.Customer;

public final class CityFormatter {
    private CityFormatter() {
    }

    public static String city(Customer c) {
        return c.address().city().toUpperCase(java.util.Locale.ROOT);
    }
}
