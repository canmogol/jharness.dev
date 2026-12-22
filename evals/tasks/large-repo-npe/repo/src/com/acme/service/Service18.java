package com.acme.service;

import com.acme.model.Item18;

/** Prices item 18. */
public final class Service18 {
    private Service18() {
    }

    public static long price(Item18 item, int qty) {
        return item.cents() * qty;
    }
}
