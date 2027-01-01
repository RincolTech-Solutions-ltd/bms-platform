package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Prepared;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.LineBranch;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.Purchase;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.PurchaseLine;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingRepository.SellAround;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Past purchases for staff (issue #1881, ADR-196 addendum For staff): what came in of each item in each shop, its unit and
 * selling price, and where a purchase changed the selling price, the old and the new one, those items first. No supplier, no
 * buying price, no amount paid. The old price is read from the price history, where the purchase wrote it; the purchase line
 * keeps only the new one.
 */
final class StaffPurchases {

    private final PurchasingRepository repo;

    StaffPurchases(PurchasingRepository repo) {
        this.repo = repo;
    }

    /** One item of the file: its words, its quantity in each shop, and its selling prices over the purchases, oldest first. */
    private static final class Item {
        final String name;
        final String code;
        final String unit;
        final String currency;
        final Map<UUID, BigDecimal> qty = new LinkedHashMap<>();
        Long sell;
        Long was;
        Long now;

        Item(String name, String code, String unit, String currency) {
            this.name = name;
            this.code = code;
            this.unit = unit;
            this.currency = currency;
        }

        boolean changed() {
            return was != null && now != null && !was.equals(now);
        }
    }

    /** Writes the table from these purchases, oldest first; voided ones and shops outside the file are left out. */
    void write(ReportOutput out, Prepared run, List<Purchase> purchases) {
        Map<UUID, String> shops = PurchaseExports.shops(run);
        List<Purchase> kept =
                purchases.stream().filter(x -> !"voided".equals(x.status())).toList();
        Map<String, SellAround> prices = new HashMap<>();
        repo.sellAround(kept.stream().map(Purchase::id).toList())
                .forEach(s -> prices.put(s.purchaseId() + ":" + s.productId(), s));
        Map<UUID, Item> items = new LinkedHashMap<>();
        List<UUID> withFigures = new ArrayList<>();
        for (Purchase x : kept) {
            out.checkpoint();
            for (PurchaseLine l : x.lines()) {
                Item item = items.computeIfAbsent(
                        l.productId(),
                        k -> new Item(
                                PurchaseExports.nonNull(l.description()),
                                PurchaseExports.nonNull(l.code()),
                                PurchaseExports.nonNull(l.baseUnit()),
                                x.currency()));
                for (LineBranch b : l.qtyByBranch()) {
                    if (shops.containsKey(b.branchId())) {
                        item.qty.merge(b.branchId(), new BigDecimal(b.qty()), BigDecimal::add);
                        if (!withFigures.contains(b.branchId())) {
                            withFigures.add(b.branchId());
                        }
                    }
                }
                SellAround s = prices.get(x.id() + ":" + l.productId());
                if (s != null) {
                    item.sell = s.after() != null ? s.after() : item.sell;
                    if (s.changed()) {
                        item.was = item.was == null ? s.changedFrom() : item.was;
                        item.now = s.changedTo();
                    }
                }
            }
        }
        List<UUID> columns =
                shops.keySet().stream().filter(withFigures::contains).toList();
        boolean several = columns.size() > 1;
        List<Column> heads = new ArrayList<>(List.of(
                new Column("item", "Item", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT)));
        for (int i = 0; i < columns.size(); i++) {
            heads.add(new Column("shop_" + (i + 1), several ? shops.get(columns.get(i)) : "Quantity", Kind.QUANTITY));
        }
        if (several) {
            heads.add(new Column("qty", "Total quantity", Kind.QUANTITY));
        }
        heads.add(new Column("sell_minor", "Selling price", Kind.MONEY));
        heads.add(new Column("price_change", "Price change", Kind.TEXT));
        ReportOutput.Table table = out.table("staff_items", "Items that came in", heads);
        List<Item> ordered = new ArrayList<>(items.values());
        // Changed prices first, then the rest, each in the order they came in.
        ordered.sort((a, b) -> Boolean.compare(b.changed(), a.changed()));
        boolean unknown = false;
        for (Item item : ordered) {
            if (item.qty.isEmpty()) {
                continue;
            }
            List<Object> cells = new ArrayList<>(List.of(item.name, item.code, item.unit));
            BigDecimal all = BigDecimal.ZERO;
            for (UUID shop : columns) {
                BigDecimal q = item.qty.getOrDefault(shop, BigDecimal.ZERO);
                cells.add(q);
                all = all.add(q);
            }
            if (several) {
                cells.add(all);
            }
            cells.add(item.sell);
            cells.add(item.changed() ? changeWords(item) : "");
            unknown |= item.sell == null;
            table.row(cells.toArray());
        }
        out.note(
                "Quantities are in each item's usual unit. The selling price is for that unit, as it was when the goods came"
                        + " in. Voided purchases are left out.");
        if (unknown) {
            out.note("An item with no selling price in its price history shows none.");
        }
    }

    /** "Was UGX 1,000, now UGX 1,200". */
    private static String changeWords(Item item) {
        return "Was " + item.currency + " " + OrderPaper.money(item.was, item.currency) + ", now " + item.currency + " "
                + OrderPaper.money(item.now, item.currency);
    }
}
