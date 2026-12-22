package com.acme.service;

import com.acme.model.Item40;

/** Prices item 40. */
public final class Service40 {
    private Service40() {
    }

    public static long price(Item40 item, int qty) {
        return item.cents() * qty;
    }
}
