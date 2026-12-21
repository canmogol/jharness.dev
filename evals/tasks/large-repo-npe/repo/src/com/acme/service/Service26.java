package com.acme.service;

import com.acme.model.Item26;

/** Prices item 26. */
public final class Service26 {
    private Service26() {
    }

    public static long price(Item26 item, int qty) {
        return item.cents() * qty;
    }
}
