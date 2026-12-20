package com.rincoltech.bms.core.reporting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Shops as columns, the Total last (issue #1243, ADR-196 decision 4). Shop names and figures are fabricated. */
class ShopColumnsTest {

    private static final UUID A = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
    private static final UUID B = UUID.fromString("00000000-0000-4000-8000-0000000000b2");

    /** Keeps what a table was written with. */
    private static final class Recorded implements ReportOutput {
        List<Column> columns;
        final List<List<Object>> rows = new ArrayList<>();
        List<Object> total;

        @Override
        public Table table(String key, String title, List<Column> columns) {
            this.columns = columns;
            return new Table() {
                @Override
                public void row(Object... cells) {
                    rows.add(Arrays.asList(cells));
                }

                @Override
                public void total(Object... cells) {
                    total = Arrays.asList(cells);
                }
            };
        }

        @Override
        public void note(String text) {}

        @Override
        public long rows() {
            return rows.size();
        }

        @Override
        public void checkpoint() {}
    }

    private static final List<Column> LEAD = List.of(new Column("group", "Month", Kind.TEXT));

    @Test
    void eachShopHasItsOwnColumnAndTheTotalIsLast() {
        ShopColumns table = new ShopColumns(
                List.of(new ShopColumns.Shop(A, "Test Shop A"), new ShopColumns.Shop(B, "Test Shop B")),
                LEAD,
                "Amount sold",
                Kind.MONEY,
                100);
        table.add("2026-11", List.of("Nov 2026"), A, 8_000L);
        table.add("2026-11", List.of("Nov 2026"), B, 12_000L);
        table.add("2026-12", List.of("Dec 2026"), B, 5_000L);
        table.add("2026-12", List.of("Dec 2026"), B, 1_000L);
        Recorded out = new Recorded();
        table.write(out, "by_shop", "Amount sold by shop", "Total");

        assertThat(out.columns)
                .extracting(Column::label)
                .containsExactly("Month", "Test Shop A", "Test Shop B", "Total");
        assertThat(out.rows)
                .containsExactly(
                        List.of("Nov 2026", 8_000L, 12_000L, 20_000L), List.of("Dec 2026", 0L, 6_000L, 6_000L));
        assertThat(out.total).containsExactly("Total", 8_000L, 18_000L, 26_000L);
    }

    @Test
    void oneShopIsOneValueColumnWithNoTotalColumn() {
        ShopColumns table =
                new ShopColumns(List.of(new ShopColumns.Shop(A, "Test Shop A")), LEAD, "Quantity", Kind.QUANTITY, 100);
        table.add("x", List.of("Test Item"), A, new BigDecimal("2.5"));
        table.add("x", List.of("Test Item"), A, new BigDecimal("1.25"));
        Recorded out = new Recorded();
        table.write(out, "items", "Items", "Total");

        assertThat(out.columns).extracting(Column::label).containsExactly("Month", "Quantity");
        assertThat(out.rows).containsExactly(List.of("Test Item", new BigDecimal("3.75")));
        assertThat(out.total).containsExactly("Total", new BigDecimal("3.75"));
    }

    @Test
    void moreRowsThanTheCapEndTheRunAsTooLarge() {
        ShopColumns table =
                new ShopColumns(List.of(new ShopColumns.Shop(A, "Test Shop A")), LEAD, "Amount", Kind.MONEY, 1);
        table.add("one", List.of("One"), A, 1L);
        assertThatThrownBy(() -> table.add("two", List.of("Two"), A, 1L))
                .isInstanceOfSatisfying(
                        ReportFailure.class, f -> assertThat(f.code()).isEqualTo("report_too_large"));
    }

    @Test
    void theTotalWordGoesInTheFirstTextColumnSoADayCanLeadAsADate() {
        List<Column> lead =
                List.of(new Column("day", "Day", Kind.DATE), new Column("weekday", "Day of the week", Kind.TEXT));
        ShopColumns table = new ShopColumns(
                List.of(new ShopColumns.Shop(A, "Test Shop A"), new ShopColumns.Shop(B, "Test Shop B")),
                lead,
                "Profit",
                Kind.MONEY,
                ShopColumns.HELD_ROWS);
        java.time.LocalDate day = java.time.LocalDate.of(2026, 10, 8);
        table.add("d", List.of(day, "Thursday"), A, 300L);
        table.add("d", List.of(day, "Thursday"), B, 200L);
        Recorded out = new Recorded();
        table.write(out, "by_day", "Profit by day and shop", "Total");
        assertThat(out.rows).containsExactly(List.of(day, "Thursday", 300L, 200L, 500L));
        assertThat(out.total).containsExactly(null, "Total", 300L, 200L, 500L);
    }

    @Test
    void rowsOfDifferentUnitsHaveTheirOwnTotalColumnAndNoTotalRow() {
        ShopColumns table = new ShopColumns(
                List.of(new ShopColumns.Shop(A, "Test Shop A"), new ShopColumns.Shop(B, "Test Shop B")),
                List.of(new Column("item", "Item", Kind.TEXT)),
                "Damaged",
                Kind.QUANTITY,
                10);
        table.add("p1", List.of("Test Item 01"), A, new BigDecimal("2"));
        table.add("p1", List.of("Test Item 01"), B, new BigDecimal("1"));
        table.add("p2", List.of("Test Item 02"), B, new BigDecimal("0.5"));
        Recorded out = new Recorded();
        table.writeWithoutTotalRow(out, "damaged", "Damaged");
        assertThat(out.rows).hasSize(2);
        assertThat(out.rows.get(0))
                .containsExactly("Test Item 01", new BigDecimal("2"), new BigDecimal("1"), new BigDecimal("3"));
        assertThat(out.rows.get(1))
                .containsExactly("Test Item 02", BigDecimal.ZERO, new BigDecimal("0.5"), new BigDecimal("0.5"));
        assertThat(out.total).isNull();
    }

    @Test
    void aTableWithNoTextColumnIsRefused() {
        assertThatThrownBy(() -> new ShopColumns(
                        List.of(new ShopColumns.Shop(A, "Test Shop A")),
                        List.of(new Column("day", "Day", Kind.DATE)),
                        "Profit",
                        Kind.MONEY,
                        ShopColumns.HELD_ROWS))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("text column");
    }
}
