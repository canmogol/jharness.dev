package com.acme.service;

import com.acme.model.Item43;

/** Prices item 43. */
public final class Service43 {
    private Service43() {
    }

    public static long price(Item43 item, int qty) {
        return item.cents() * qty;
    }
}
