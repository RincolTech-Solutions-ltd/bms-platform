package com.rincoltech.bms.retail.reports.internal;

import java.sql.Date;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * Read-only SQL of the profit drill (issue #1255, ADR-194). Each statement sums one source over a date range and the
 * caller's branch scope, grouped by the period a date falls in, and reads the bound tenant's rows by name as well as by
 * row-level security. The sources are the same rows the other reports read: the sale lines net of returns of the sales
 * analysis and of Business evaluation's cards ({@link SalesAnalysisRepository#NET_LINES}), the usage and damage reports of
 * the daily profit report (undone ones left out), the write-offs of credit sales and the expense records of the cash book.
 * Every date is the business's own date (a sale's date, the day a usage happened, the day an expense is for), so a period
 * is one of the business's own timezone without any conversion.
 */
@Repository
class ProfitDrillRepository {

    static final String TENANT = "current_setting('app.tenant_id')::uuid";

    private final JdbcClient jdbc;

    ProfitDrillRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    enum Group {
        YEAR("year"),
        MONTH("month"),
        WEEK("week"),
        DAY("day");

        final String word;

        Group(String word) {
            this.word = word;
        }

        /** The first day of the period a date column falls in; a week starts on a Monday (ISO). */
        String bucket(String column) {
            return this == DAY ? column : "CAST(date_trunc('" + word + "', CAST(" + column + " AS timestamp)) AS date)";
        }
    }

    record SalesCost(long sales, long cost) {}

    record CategoryAmount(String category, long amount) {}

    private static Map<String, Object> params(List<UUID> branchIds, LocalDate from, LocalDate to) {
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("from", Date.valueOf(from));
        params.put("to", Date.valueOf(to));
        if (branchIds != null) {
            params.put("branchIds", branchIds);
        }
        return params;
    }

    private static String branches(List<UUID> branchIds, String column) {
        return branchIds == null ? "" : " AND " + column + " IN (:branchIds)";
    }

    /** Sales and cost of goods by period: completed sales less customer returns, on the day of the sale or the return. */
    Map<LocalDate, SalesCost> sales(Group group, List<UUID> branchIds, LocalDate from, LocalDate to) {
        Map<LocalDate, SalesCost> out = new LinkedHashMap<>();
        if (branchIds != null && branchIds.isEmpty()) {
            return out;
        }
        jdbc.sql("SELECT " + group.bucket("s.sale_date") + " AS p, sum(l.line_total_minor) AS sales,"
                        + " sum(l.line_cost_minor) AS cost FROM " + SalesAnalysisRepository.NET_LINES
                        + " WHERE s.tenant_id = " + TENANT + " AND s.status = 'completed'"
                        + " AND s.sale_date BETWEEN :from AND :to" + branches(branchIds, "s.branch_id")
                        + " GROUP BY 1")
                .params(params(branchIds, from, to))
                .query(rs -> {
                    out.put(rs.getDate("p").toLocalDate(), new SalesCost(rs.getLong("sales"), rs.getLong("cost")));
                });
        return out;
    }

    /** Own use and damage at their cost, by the day they happened; an undone report counts nowhere. */
    Map<LocalDate, Long> ownUse(Group group, List<UUID> branchIds, LocalDate from, LocalDate to) {
        return sums(
                "SELECT " + group.bucket("u.occurred_on") + " AS p, sum(u.cost_total_minor) AS amount"
                        + " FROM retail_usage_reports u"
                        + " WHERE u.tenant_id = " + TENANT + " AND u.occurred_on BETWEEN :from AND :to"
                        + " AND NOT EXISTS (SELECT 1 FROM retail_usage_undos d"
                        + " WHERE d.tenant_id = u.tenant_id AND d.report_id = u.id)"
                        + branches(branchIds, "u.branch_id") + " GROUP BY 1",
                branchIds,
                from,
                to);
    }

    /**
     * Bad debts by the day they were written off: what the buyer still owed on the sale. The sale was counted in full when it
     * was made, so all of that is lost; a delivery fee written off with it was never a sale here, so it is left out.
     */
    Map<LocalDate, Long> badDebts(Group group, List<UUID> branchIds, LocalDate from, LocalDate to) {
        return sums(
                "SELECT " + group.bucket("w.written_off_on") + " AS p, sum(w.unpaid_minor - w.fee_minor) AS amount"
                        + " FROM retail_sale_writeoffs w"
                        + " WHERE w.tenant_id = " + TENANT + " AND w.written_off_on BETWEEN :from AND :to"
                        + branches(branchIds, "w.branch_id") + " GROUP BY 1",
                branchIds,
                from,
                to);
    }

    /** Expenses by the day they are for, voided ones left out. Every expense belongs to a shop. */
    Map<LocalDate, Long> expenses(Group group, List<UUID> branchIds, LocalDate from, LocalDate to) {
        return sums(
                "SELECT " + group.bucket("e.business_date") + " AS p, sum(e.amount_minor) AS amount"
                        + " FROM retail_expenses e"
                        + " WHERE e.tenant_id = " + TENANT + " AND e.voided_at IS NULL"
                        + " AND e.business_date BETWEEN :from AND :to" + branches(branchIds, "e.branch_id")
                        + " GROUP BY 1",
                branchIds,
                from,
                to);
    }

    /** The expenses of the range by category, largest first, under the category's name now. */
    List<CategoryAmount> expenseCategories(List<UUID> branchIds, LocalDate from, LocalDate to) {
        if (branchIds != null && branchIds.isEmpty()) {
            return List.of();
        }
        return jdbc.sql("SELECT c.name, sum(e.amount_minor) AS amount FROM retail_expenses e"
                        + " JOIN retail_expense_categories c ON c.tenant_id = e.tenant_id AND c.id = e.category_id"
                        + " WHERE e.tenant_id = " + TENANT + " AND e.voided_at IS NULL"
                        + " AND e.business_date BETWEEN :from AND :to" + branches(branchIds, "e.branch_id")
                        + " GROUP BY c.id, c.name ORDER BY amount DESC, c.name")
                .params(params(branchIds, from, to))
                .query((rs, n) -> new CategoryAmount(rs.getString("name"), rs.getLong("amount")))
                .list();
    }

    /**
     * What buyers still owe now on the completed credit sales of the range: each sale's total less what was paid on it (a
     * return to the account and a write-off raise what was paid, so neither is owed). A delivery fee left on the account is
     * not a sale, so it is not in it.
     */
    long stillOwed(List<UUID> branchIds, LocalDate from, LocalDate to) {
        if (branchIds != null && branchIds.isEmpty()) {
            return 0;
        }
        Long owed = jdbc.sql("SELECT coalesce(sum(GREATEST(s.total_minor - s.paid_minor, 0)), 0) FROM retail_sales s"
                        + " WHERE s.tenant_id = " + TENANT + " AND s.payment_method = 'credit'"
                        + " AND s.status = 'completed' AND s.sale_date BETWEEN :from AND :to"
                        + branches(branchIds, "s.branch_id"))
                .params(params(branchIds, from, to))
                .query(Long.class)
                .single();
        return owed == null ? 0 : owed;
    }

    private Map<LocalDate, Long> sums(String sql, List<UUID> branchIds, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> out = new LinkedHashMap<>();
        if (branchIds != null && branchIds.isEmpty()) {
            return out;
        }
        jdbc.sql(sql).params(params(branchIds, from, to)).query(rs -> {
            out.put(rs.getDate("p").toLocalDate(), rs.getLong("amount"));
        });
        return out;
    }
}
