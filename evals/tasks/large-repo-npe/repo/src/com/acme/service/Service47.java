package com.acme.service;

import com.acme.model.Item47;

/** Prices item 47. */
public final class Service47 {
    private Service47() {
    }

    public static long price(Item47 item, int qty) {
        return item.cents() * qty;
    }
}
