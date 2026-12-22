package com.acme.service;

import com.acme.model.Item31;

/** Prices item 31. */
public final class Service31 {
    private Service31() {
    }

    public static long price(Item31 item, int qty) {
        return item.cents() * qty;
    }
}
