package com.rincoltech.bms.retail.demo.internal;

import java.util.List;

/**
 * FABRICATED: the facts of the Demo Shop, the same as the help videos' seed ({@code frontend/src/api/retail-mock-demo-shop.ts},
 * ADR-162), so a video and the demo business show the same shop. {@code DemoShopTest} fails when their items, prices or stock
 * disagree; only the names differ, since a video shows plain shop names (ADR-183 decision 10). Every name, item, price and
 * phone number is invented; nothing comes from a real business.
 */
final class DemoShop {

    private DemoShop() {}

    /** The shop that sells (the head office) and the store that only holds stock. */
    static final String SHOP = "DS";

    static final String STORE = "ST";

    static final String SHOP_NAME = "Demo Shop";

    static final String STORE_NAME = "Demo Store";

    static final String OWNER = "Demo Owner";

    static final String SELLER = "Demo Seller";

    static final List<String> CATEGORIES = List.of("Drinks", "Food", "Soap and cleaning", "Stationery");

    /** An item: code, category, name, unit, buying and selling price in whole shillings, pieces at the shop and the store. */
    record Item(String code, String category, String name, String unit, long buy, long sell, int shop, int store) {}

    static final List<Item> ITEMS = List.of(
            new Item("DS01", "Drinks", "Soda 500ml", "piece", 1200, 2000, 48, 96),
            new Item("DS02", "Drinks", "Drinking water 1.5 litre", "piece", 1500, 2500, 30, 60),
            new Item("DS03", "Food", "Sugar 1kg packet", "piece", 4200, 5000, 40, 50),
            new Item("DS04", "Food", "Rice 5kg bag", "piece", 18000, 23000, 12, 20),
            new Item("DS05", "Food", "Cooking oil 1 litre", "piece", 6500, 8000, 24, 36),
            new Item("DS06", "Soap and cleaning", "Bar soap 800g", "piece", 3800, 5000, 60, 100),
            new Item("DS07", "Soap and cleaning", "Washing powder 500g", "piece", 3000, 4000, 36, 48),
            new Item("DS08", "Stationery", "Exercise book 96 pages", "piece", 700, 1000, 80, 200),
            new Item("DS09", "Stationery", "Blue pen", "piece", 300, 500, 100, 300),
            new Item("DS10", "Food", "Salt 500g", "piece", 500, 1000, 45, 60),
            new Item("DS11", "Drinks", "Juice 300ml", "piece", 1000, 1500, 40, 72),
            new Item("DS12", "Food", "Biscuits packet", "piece", 800, 1200, 50, 90));

    /** A customer: name and a phone in the fabricated {@code +2567000000NN} range. */
    record Customer(String name, String contact) {}

    static final List<Customer> CUSTOMERS = List.of(
            new Customer("Demo Customer 01", "+256700000011"),
            new Customer("Demo Customer 02", "+256700000012"),
            new Customer("Demo Customer 03", "+256700000013"));

    static final List<String> SUPPLIERS = List.of("Demo Wholesaler", "Demo Supplier 02");

    /** A carton of an item: how many pieces it holds and its own selling price. */
    record Carton(String code, int pieces, long sell) {}

    static final List<Carton> CARTONS =
            List.of(new Carton("DS01", 24, 45000), new Carton("DS06", 12, 57000), new Carton("DS11", 24, 33000));

    /** The wholesale price list: a lower piece price from a quantity. */
    static final String PRICE_LIST = "Wholesale prices";

    record ListPrice(String code, int fromQty, long price) {}

    static final List<ListPrice> LIST_PRICES =
            List.of(new ListPrice("DS01", 12, 1800), new ListPrice("DS03", 10, 4700), new ListPrice("DS08", 20, 900));

    /** Expense categories of the cash book, and their items. */
    static final String EXPENSE_CATEGORY = "Shop running";

    static final List<String> EXPENSE_ITEMS = List.of("Electricity", "Transport", "Cleaning");
}
