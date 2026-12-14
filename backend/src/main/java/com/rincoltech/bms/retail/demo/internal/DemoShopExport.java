package com.rincoltech.bms.retail.demo.internal;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.json.JsonMapper;

/**
 * The Demo Shop as a normalised retail export ({@code docs/specs/retail-pilot-data-dictionary.md}, the files the
 * {@code import-retail} command reads), dated back from {@code today}: everything bought 30 days ago, two weeks of sales up
 * to yesterday (two on credit), one damaged bottle and a few expenses. The same day always gives the same files, so a reset
 * twice in a day gives the same shop. What was bought less what was sold and damaged is exactly the stock of {@link DemoShop}.
 */
final class DemoShopExport {

    /** The days of sales before today. */
    static final int SALE_DAYS = 14;

    /** The day of the purchases, before today. */
    static final int BOUGHT_DAYS_AGO = 30;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final LocalDate today;

    DemoShopExport(LocalDate today) {
        this.today = today;
    }

    /** A sale line of the export. */
    record Sale(String ref, String code, int qty, String customer, LocalDate day, int hour) {}

    /** The sales, in order: three to five a day at the shop, the cartons' items among them. */
    List<Sale> sales() {
        List<Sale> out = new ArrayList<>();
        int n = 0;
        for (int ago = SALE_DAYS; ago >= 1; ago--) {
            int count = 3 + ago % 3;
            for (int k = 0; k < count; k++) {
                DemoShop.Item item = DemoShop.ITEMS.get((ago * 7 + k * 5) % DemoShop.ITEMS.size());
                int qty = 1 + (ago + k) % 4;
                String customer = null;
                if (ago == 9 && k == 0) {
                    customer = DemoShop.CUSTOMERS.get(0).name();
                } else if (ago == 4 && k == 1) {
                    customer = DemoShop.CUSTOMERS.get(1).name();
                }
                out.add(new Sale(
                        String.format("DSS-%04d", ++n), item.code(), qty, customer, today.minusDays(ago), 9 + 2 * k));
            }
        }
        return out;
    }

    /** The one damaged item: a bottle of water dropped at the shop five days ago. */
    static final String DAMAGED = "DS02";

    /** Writes the export's files into {@code dir}. */
    void write(Path dir) {
        Map<String, Integer> sold = new HashMap<>();
        for (Sale s : sales()) {
            sold.merge(s.code(), s.qty(), Integer::sum);
        }
        sold.merge(DAMAGED, 1, Integer::sum);
        String seller = "demo.seller";

        file(
                dir,
                "branches.jsonl",
                List.of(
                        row("code", DemoShop.SHOP, "name", DemoShop.SHOP_NAME),
                        row("code", DemoShop.STORE, "name", DemoShop.STORE_NAME)));
        file(
                dir,
                "categories.jsonl",
                DemoShop.CATEGORIES.stream().map(c -> row("name", c)).toList());
        file(dir, "units.jsonl", List.of(row("name", "piece")));
        file(
                dir,
                "products.jsonl",
                DemoShop.ITEMS.stream()
                        .map(i -> row(
                                "code", i.code(),
                                "description", i.name(),
                                "category", i.category(),
                                "unit", i.unit(),
                                "cost_minor", i.buy(),
                                "sell_minor", i.sell(),
                                "active", true))
                        .toList());
        file(
                dir,
                "suppliers.jsonl",
                DemoShop.SUPPLIERS.stream().map(s -> row("name", s)).toList());
        file(
                dir,
                "customers.jsonl",
                DemoShop.CUSTOMERS.stream()
                        .map(c -> row("name", c.name(), "contact", c.contact()))
                        .toList());

        List<Map<String, Object>> purchases = new ArrayList<>();
        for (int i = 0; i < DemoShop.ITEMS.size(); i++) {
            DemoShop.Item item = DemoShop.ITEMS.get(i);
            Map<String, Object> qty = new LinkedHashMap<>();
            qty.put(DemoShop.SHOP, quantity(item.shop() + sold.getOrDefault(item.code(), 0)));
            qty.put(DemoShop.STORE, quantity(item.store()));
            purchases.add(row(
                    "source_ref", String.format("DSP-%03d", i + 1),
                    "product_code", item.code(),
                    "supplier", DemoShop.SUPPLIERS.get(i % DemoShop.SUPPLIERS.size()),
                    "kind", "purchase",
                    "unit_cost_minor", item.buy(),
                    "unit_sell_minor", item.sell(),
                    "qty_by_branch", qty,
                    "purchased_on", today.minusDays(BOUGHT_DAYS_AGO).toString(),
                    "source_user", "demo.owner"));
        }
        file(dir, "purchases.jsonl", purchases);

        List<Map<String, Object>> sales = new ArrayList<>();
        for (Sale s : sales()) {
            DemoShop.Item item = item(s.code());
            boolean credit = s.customer() != null;
            Map<String, Object> r = row(
                    "source_ref", s.ref(),
                    "branch", DemoShop.SHOP,
                    "product_code", s.code(),
                    "qty", quantity(s.qty()),
                    "unit_price_minor", item.sell(),
                    "unit_cost_minor", item.buy(),
                    "payment_method", credit ? "credit" : "cash",
                    "sold_at", s.day() + String.format("T%02d:00:00", s.hour()),
                    "source_user", seller);
            if (credit) {
                r.put("buyer", s.customer());
                r.put("buyer_contact", contact(s.customer()));
                r.put("due_date", s.day().plusDays(30).toString());
            }
            sales.add(r);
        }
        file(dir, "sales.jsonl", sales);

        DemoShop.Item water = item(DAMAGED);
        file(
                dir,
                "usage.jsonl",
                List.of(row(
                        "source_ref",
                        "DSU-001",
                        "branch",
                        DemoShop.SHOP,
                        "product_code",
                        DAMAGED,
                        "kind",
                        "damaged",
                        "reason",
                        "Dropped on the floor",
                        "qty",
                        quantity(1),
                        "unit_cost_minor",
                        water.buy(),
                        "reported_at",
                        today.minusDays(5) + "T16:00:00",
                        "source_user",
                        seller)));

        List<Map<String, Object>> balances = new ArrayList<>();
        for (DemoShop.Item item : DemoShop.ITEMS) {
            balances.add(row("branch", DemoShop.SHOP, "product_code", item.code(), "qty", quantity(item.shop())));
            balances.add(row("branch", DemoShop.STORE, "product_code", item.code(), "qty", quantity(item.store())));
        }
        file(dir, "balances.jsonl", balances);

        file(
                dir,
                "expense_categories.jsonl",
                DemoShop.EXPENSE_ITEMS.stream()
                        .map(i -> row("category", DemoShop.EXPENSE_CATEGORY, "item", i, "requires_explanation", false))
                        .toList());
        List<Map<String, Object>> expenses = new ArrayList<>();
        long[] amounts = {30000, 5000, 4000, 6000};
        for (int i = 0; i < amounts.length; i++) {
            expenses.add(row(
                    "source_ref",
                    String.format("DSE-%03d", i + 1),
                    "branch",
                    DemoShop.SHOP,
                    "business_date",
                    today.minusDays(2L + 3L * i).toString(),
                    "category",
                    DemoShop.EXPENSE_CATEGORY,
                    "item",
                    DemoShop.EXPENSE_ITEMS.get(i % DemoShop.EXPENSE_ITEMS.size()),
                    "amount_minor",
                    amounts[i],
                    "source_user",
                    "demo.owner"));
        }
        file(dir, "expenses.jsonl", expenses);
    }

    static DemoShop.Item item(String code) {
        return DemoShop.ITEMS.stream()
                .filter(i -> i.code().equals(code))
                .findFirst()
                .orElseThrow();
    }

    private static String contact(String customer) {
        return DemoShop.CUSTOMERS.stream()
                .filter(c -> c.name().equals(customer))
                .findFirst()
                .orElseThrow()
                .contact();
    }

    private static String quantity(int pieces) {
        return pieces + ".000";
    }

    private static Map<String, Object> row(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            out.put((String) pairs[i], pairs[i + 1]);
        }
        return out;
    }

    private static void file(Path dir, String name, List<Map<String, Object>> rows) {
        StringBuilder text = new StringBuilder();
        for (Map<String, Object> r : rows) {
            text.append(JSON.writeValueAsString(r)).append('\n');
        }
        try {
            Files.writeString(dir.resolve(name), text, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
