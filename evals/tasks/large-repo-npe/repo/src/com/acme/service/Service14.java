package com.acme.service;

import com.acme.model.Item14;

/** Prices item 14. */
public final class Service14 {
    private Service14() {
    }

    public static long price(Item14 item, int qty) {
        return item.cents() * qty;
    }
}
