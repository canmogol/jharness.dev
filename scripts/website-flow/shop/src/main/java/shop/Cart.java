package shop;

import java.util.ArrayList;
import java.util.List;

public class Cart {
    private final List<Integer> cents = new ArrayList<>();

    public void add(int price) { cents.add(price); }

    public int total() { return cents.stream().mapToInt(Integer::intValue).sum(); }

    /** 10 % off from 100 euros on. */
    public int discounted() { return total() > 10_000 ? total() * 90 / 100 : total(); }
}
