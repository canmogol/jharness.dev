package com.acme.report;

import com.acme.model.Customer;
import java.util.List;

public final class ReportBuilder {
    private ReportBuilder() {
    }

    public static String line(Customer c) {
        return c.name() + " (" + CityFormatter.city(c) + ")";
    }

    public static String build(List<Customer> customers) {
        StringBuilder sb = new StringBuilder();
        for (Customer c : customers) {
            sb.append(line(c)).append('\n');
        }
        return sb.toString();
    }
}
