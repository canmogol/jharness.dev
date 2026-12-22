package com.acme.service;

import com.acme.model.Item30;

/** Prices item 30. */
public final class Service30 {
    private Service30() {
    }

    public static long price(Item30 item, int qty) {
        return item.cents() * qty;
    }
}
