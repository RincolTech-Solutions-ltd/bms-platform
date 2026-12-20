package com.rincoltech.bms.core.reporting;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * A table with one column per shop and a Total column last (issue #1243, ADR-196 decision 4): never "Shop A (8), Shop B (12)"
 * in one cell. Rows are added in the order they should print, a value per shop at a time; a row met again adds to its cell.
 * With one shop the table has the one value column and no Total.
 *
 * <p>The rows are held until {@link #write}: a table of shops as columns cannot be streamed a row at a time, because a row is
 * whole only once every shop was read. It is bounded by {@code rowCap}, past which the run ends {@code report_too_large}.
 */
public final class ShopColumns {

    /** A shop, as its column is headed. */
    public record Shop(UUID id, String name) {}

    private record Row(List<Object> lead, Map<UUID, Object> values) {}

    /**
     * The most rows a table of shops as columns may hold in memory before the run ends {@code report_too_large} (review of
     * #1280): a full catalogue over every shop is far below it, and an unbounded table could fill the runner's heap.
     */
    public static final int HELD_ROWS = 50_000;

    private final List<Shop> shops;
    private final List<Column> lead;
    private final String valueLabel;
    private final Kind kind;
    private final int rowCap;
    private final Map<String, Row> rows = new LinkedHashMap<>();

    /**
     * @param lead the columns before the shops (the group's name, a code)
     * @param valueLabel what each shop's cell holds, for example "Amount sold"; the heading of the one column with one shop
     * @param kind {@code MONEY}, {@code COUNT} (whole numbers) or {@code QUANTITY} (exact decimals)
     */
    public ShopColumns(List<Shop> shops, List<Column> lead, String valueLabel, Kind kind, int rowCap) {
        if (kind != Kind.MONEY && kind != Kind.COUNT && kind != Kind.QUANTITY) {
            throw new IllegalArgumentException("A shop column holds money, a count or a quantity.");
        }
        // The Total row's word goes in the first text column; a table without one could not say Total (review of
        // #1318).
        if (lead.stream().noneMatch(c -> c.kind() == Kind.TEXT)) {
            throw new IllegalArgumentException("A table of shops as columns needs a text column before the shops.");
        }
        this.shops = List.copyOf(shops);
        this.lead = List.copyOf(lead);
        this.valueLabel = valueLabel;
        this.kind = kind;
        this.rowCap = rowCap;
    }

    /** Adds {@code value} to the row {@code key} (made with {@code leadCells} the first time) under {@code shop}. */
    public void add(String key, List<Object> leadCells, UUID shop, Object value) {
        Row row = rows.get(key);
        if (row == null) {
            if (rows.size() >= rowCap) {
                throw new ReportFailure("report_too_large", "The table has more rows than the limit.");
            }
            row = new Row(new ArrayList<>(leadCells), new LinkedHashMap<>());
            rows.put(key, row);
        }
        if (value != null) {
            row.values().merge(shop, value, this::sum);
        }
    }

    public int size() {
        return rows.size();
    }

    /** The headings in order: the lead columns, a column per shop, then Total when there is more than one shop. */
    public List<Column> columns() {
        List<Column> out = new ArrayList<>(lead);
        if (shops.size() == 1) {
            out.add(new Column("value", valueLabel, kind));
            return out;
        }
        for (int i = 0; i < shops.size(); i++) {
            out.add(new Column("shop_" + (i + 1), shops.get(i).name(), kind));
        }
        out.add(new Column("total", "Total", kind));
        return out;
    }

    /**
     * Writes the rows with no total row: for rows of different items in their own units, where a sum down the column would
     * add pieces to litres (review of #1320). Each row's own Total column still adds the shops, one item in one unit.
     */
    public void writeWithoutTotalRow(ReportOutput out, String key, String title) {
        ReportOutput.Table table = out.table(key, title, columns());
        for (Row row : rows.values()) {
            out.checkpoint();
            table.row(cells(row.lead(), row.values()));
        }
    }

    /** Writes the table, then a total row headed {@code totalWord} in the first text column. */
    public void write(ReportOutput out, String key, String title, String totalWord) {
        ReportOutput.Table table = out.table(key, title, columns());
        Map<UUID, Object> totals = new LinkedHashMap<>();
        for (Row row : rows.values()) {
            out.checkpoint();
            table.row(cells(row.lead(), row.values()));
            row.values().forEach((shop, value) -> totals.merge(shop, value, this::sum));
        }
        // The word goes in the first text column: a date column (a day's row) cannot hold it (issue #1311).
        int at = 0;
        for (int i = 0; i < lead.size(); i++) {
            if (lead.get(i).kind() == Kind.TEXT) {
                at = i;
                break;
            }
        }
        List<Object> totalLead = new ArrayList<>();
        for (int i = 0; i < lead.size(); i++) {
            totalLead.add(i == at ? totalWord : null);
        }
        table.total(cells(totalLead, totals));
    }

    private Object[] cells(List<Object> leadCells, Map<UUID, Object> values) {
        List<Object> cells = new ArrayList<>(leadCells);
        Object all = zero();
        for (Shop shop : shops) {
            Object v = values.get(shop.id());
            cells.add(v == null ? zero() : v);
            if (v != null) {
                all = sum(all, v);
            }
        }
        if (shops.size() > 1) {
            cells.add(all);
        }
        return cells.toArray();
    }

    private Object zero() {
        return kind == Kind.QUANTITY ? BigDecimal.ZERO : (Object) 0L;
    }

    private Object sum(Object a, Object b) {
        if (kind == Kind.QUANTITY) {
            return decimal(a).add(decimal(b));
        }
        return ((Number) a).longValue() + ((Number) b).longValue();
    }

    private static BigDecimal decimal(Object v) {
        return v instanceof BigDecimal d ? d : new BigDecimal(String.valueOf(v));
    }
}
