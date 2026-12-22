package com.acme.service;

import com.acme.model.Item28;

/** Prices item 28. */
public final class Service28 {
    private Service28() {
    }

    public static long price(Item28 item, int qty) {
        return item.cents() * qty;
    }
}
