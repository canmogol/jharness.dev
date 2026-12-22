package com.acme.service;

import com.acme.model.Item12;

/** Prices item 12. */
public final class Service12 {
    private Service12() {
    }

    public static long price(Item12 item, int qty) {
        return item.cents() * qty;
    }
}
