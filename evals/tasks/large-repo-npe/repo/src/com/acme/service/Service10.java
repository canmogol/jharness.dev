package com.acme.service;

import com.acme.model.Item10;

/** Prices item 10. */
public final class Service10 {
    private Service10() {
    }

    public static long price(Item10 item, int qty) {
        return item.cents() * qty;
    }
}
