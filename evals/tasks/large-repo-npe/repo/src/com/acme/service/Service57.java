package com.acme.service;

import com.acme.model.Item57;

/** Prices item 57. */
public final class Service57 {
    private Service57() {
    }

    public static long price(Item57 item, int qty) {
        return item.cents() * qty;
    }
}
