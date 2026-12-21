package com.acme.service;

import com.acme.model.Item35;

/** Prices item 35. */
public final class Service35 {
    private Service35() {
    }

    public static long price(Item35 item, int qty) {
        return item.cents() * qty;
    }
}
