package com.acme.service;

import com.acme.model.Item25;

/** Prices item 25. */
public final class Service25 {
    private Service25() {
    }

    public static long price(Item25 item, int qty) {
        return item.cents() * qty;
    }
}
