package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Prepared;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Agg;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Dimension;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Order;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.ToLongFunction;

/**
 * The tables the Exports of the sales analysis and the margins share (issue #1243 slice 2, ADR-196): the sums of the shops,
 * categories, items or salespeople of the period, and the same rows with each shop in its own column and a Total last.
 * Every row of the period is exported, not only the screen's top rows, up to {@link #ROWS}.
 */
final class SalesTables {

    /** The most rows of one dimension a file takes: far above a shop's catalogue, and bounded for the runner's heap. */
    static final int ROWS = 5_000;

    private SalesTables() {}

    /**
     * The rows of one dimension with their sales, count and quantity; cost, profit and margin only when {@code profit}, and the
     * damage and use of an item when {@code lost} is given.
     */
    static void write(
            ReportOutput out,
            String key,
            String title,
            String word,
            List<Agg> rows,
            boolean item,
            boolean profit,
            Map<UUID, Long> lost) {
        List<Column> columns = new ArrayList<>();
        columns.add(new Column("name", word, Kind.TEXT));
        if (item) {
            columns.add(new Column("code", "Code", Kind.TEXT));
            columns.add(new Column("unit", "Unit", Kind.TEXT));
            columns.add(new Column("qty", "Quantity sold", Kind.QUANTITY));
        }
        columns.add(new Column("sales_minor", "Sales", Kind.MONEY));
        columns.add(new Column("sale_count", "Sales made", Kind.COUNT));
        if (profit) {
            columns.add(new Column("cost_minor", "Cost of goods", Kind.MONEY));
            columns.add(new Column("profit_minor", "Gross profit", Kind.MONEY));
            columns.add(new Column("margin_bp", "Margin", Kind.BASIS_POINTS));
        }
        if (profit && lost != null) {
            columns.add(new Column("damage_and_use_minor", "Less damage and use", Kind.MONEY));
            columns.add(new Column("profit_after_damage_minor", "Profit less damage and use", Kind.MONEY));
        }
        ReportOutput.Table table = out.table(key, title, columns);
        long sales = 0;
        long cost = 0;
        long lostAll = 0;
        for (Agg a : rows) {
            out.checkpoint();
            List<Object> cells = new ArrayList<>();
            cells.add(a.label() == null ? "" : a.label());
            if (item) {
                cells.add(a.code());
                cells.add(a.unit());
                cells.add(a.qty());
            }
            cells.add(a.sales());
            cells.add(a.saleCount());
            if (profit) {
                cells.add(a.cost());
                cells.add(a.sales() - a.cost());
                cells.add(AnalyticsSupport.marginBp(a.sales() - a.cost(), a.sales()));
            }
            if (profit && lost != null) {
                long l = lost.getOrDefault(a.id(), 0L);
                cells.add(l);
                cells.add(ItemByShopService.afterDamage(a.sales(), a.cost(), l));
                lostAll += l;
            }
            table.row(cells.toArray());
            sales += a.sales();
            cost += a.cost();
        }
        List<Object> total = new ArrayList<>();
        total.add("Total");
        if (item) {
            total.add(null);
            total.add(null);
            total.add(null);
        }
        total.add(sales);
        total.add(null);
        if (profit) {
            total.add(cost);
            total.add(sales - cost);
            total.add(AnalyticsSupport.marginBp(sales - cost, sales));
        }
        if (profit && lost != null) {
            total.add(lostAll);
            total.add(null);
        }
        table.total(total.toArray());
    }

    /**
     * The rows of {@code whole} again with each shop's {@code value} in its own column and a Total last (ADR-196 decision 4),
     * each shop read on its own; nothing when there is one shop.
     */
    static void byShop(
            ReportOutput out,
            SalesAnalysisRepository repo,
            Dimension dimension,
            Order order,
            Prepared run,
            LocalDate from,
            LocalDate to,
            List<Agg> whole,
            String key,
            String title,
            String word,
            String valueLabel,
            ToLongFunction<Agg> value) {
        Map<UUID, String> shops = ReportShops.shops(run);
        if (shops.size() < 2) {
            return;
        }
        // Each shop read on its own first, so a closed shop with figures keeps its column and one without has none.
        Map<UUID, List<Agg>> each = new LinkedHashMap<>();
        for (UUID shop : shops.keySet()) {
            out.checkpoint();
            each.put(shop, repo.grouped(dimension, List.of(shop), from, to, order, null, ROWS));
        }
        Set<UUID> withFigures = new HashSet<>();
        each.forEach((shop, rows) -> {
            if (!rows.isEmpty()) {
                withFigures.add(shop);
            }
        });
        List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
        if (columns.size() < 2) {
            return;
        }
        ShopColumns table = new ShopColumns(
                columns, List.of(new Column("name", word, Kind.TEXT)), valueLabel, Kind.MONEY, ShopColumns.HELD_ROWS);
        // The whole's order first, so every row keeps its place whatever shop sold it.
        for (Agg a : whole) {
            table.add(
                    String.valueOf(a.id()),
                    List.of(a.label() == null ? "" : a.label()),
                    columns.getFirst().id(),
                    null);
        }
        each.forEach((shop, rows) -> {
            for (Agg a : rows) {
                table.add(
                        String.valueOf(a.id()),
                        List.of(a.label() == null ? "" : a.label()),
                        shop,
                        value.applyAsLong(a));
            }
        });
        table.write(out, key, title, "Total");
    }
}
