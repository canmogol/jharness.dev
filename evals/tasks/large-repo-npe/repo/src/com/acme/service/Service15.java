package com.acme.service;

import com.acme.model.Item15;

/** Prices item 15. */
public final class Service15 {
    private Service15() {
    }

    public static long price(Item15 item, int qty) {
        return item.cents() * qty;
    }
}
