package com.acme.service;

import com.acme.model.Item46;

/** Prices item 46. */
public final class Service46 {
    private Service46() {
    }

    public static long price(Item46 item, int qty) {
        return item.cents() * qty;
    }
}
