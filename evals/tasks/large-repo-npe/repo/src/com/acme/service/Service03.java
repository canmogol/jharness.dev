package com.acme.service;

import com.acme.model.Item03;

/** Prices item 3. */
public final class Service03 {
    private Service03() {
    }

    public static long price(Item03 item, int qty) {
        return item.cents() * qty;
    }
}
