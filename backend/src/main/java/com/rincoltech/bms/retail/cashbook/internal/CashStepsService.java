package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.CashStep;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.CashSteps;
import java.sql.Date;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * One step of a cash list opened by its levels (issue #1868, the second part of #1861; ADR-259, FR-RET-158): the shops, people, years,
 * months, days, categories or items of the list with what each comes to, so a phone asks for a few rows a step and for the records only
 * at the last one. Over four years the records of three shops were thousands of rows, read 200 at a time: 15 to 43 seconds on a slow line.
 *
 * <p>A step reads what the list itself would: the caller's business (row level security, as every cash book read), the shops where they
 * may read the cash book, and the route's own permissions (the till's, ADR-055, in the controller). The sums follow the lists' rules: a
 * voided record is counted apart and in no total, and a saved amount the caller may not see ({@link SavingsService#amountShown}) leaves
 * the row without a total, never with a part of it.
 */
@Service
class CashStepsService {

    /** The key of the records that name no person, category or item, and the filter that opens them. */
    static final UUID NONE = new UUID(0, 0);

    /** What each list is made of: its table as {@code t}, its day, its amount, what of it is still owed, and its person. */
    private enum Source {
        EXPENSES("retail_expenses t", "t.business_date", "t.amount_minor", null, "t.recorded_by", "u.full_name"),
        SAVINGS("retail_daily_savings t", "t.business_date", "t.amount_minor", null, "t.recorded_by", "u.full_name"),
        BANKINGS("retail_cash_bankings t", "t.business_date", "t.amount_minor", null, "t.recorded_by", "u.full_name"),
        WITHDRAWALS(
                "retail_cash_withdrawals t", "t.business_date", "t.amount_minor", null, "t.recorded_by", "u.full_name"),
        ADVANCES(
                "retail_advances t",
                "t.business_date",
                "t.principal_minor",
                "t.principal_minor - t.repaid_minor",
                "t.recorded_by",
                "u.full_name"),
        // A repayment is dated by the day it was paid and is under the person who repaid, as the list of them (issue
        // #1277).
        REPAYMENTS(
                "retail_advance_repayments t JOIN retail_advances a ON a.id = t.advance_id"
                        + " JOIN retail_cash_parties p ON p.id = a.party_id",
                "t.paid_on",
                "t.amount_minor",
                null,
                "a.party_id",
                "p.name");

        final String from;
        final String day;
        final String amount;
        final String owed;
        final String person;
        final String personName;

        Source(String from, String day, String amount, String owed, String person, String personName) {
            this.from = from;
            this.day = day;
            this.amount = amount;
            this.owed = owed;
            this.person = person;
            this.personName = personName;
        }

        String word() {
            return name().toLowerCase(Locale.ENGLISH);
        }
    }

    /**
     * What was opened above the step; {@code cashOnly} keeps the expenses paid from the drawer or the repayments in cash, as a line of a
     * Cash book day counts them (issue #1870).
     */
    record Opened(UUID categoryId, UUID itemId, UUID personId, boolean cashOnly) {}

    /** A row of one branch, before the branches are put together. */
    private record Part(
            String key, String label, UUID branchId, long count, long voided, long imported, long total, long owed) {}

    private final JdbcClient jdbc;
    private final CashbookSupport support;
    private final Branches places;

    CashStepsService(JdbcClient jdbc, CashbookSupport support, Branches places) {
        this.jdbc = jdbc;
        this.support = support;
        this.places = places;
    }

    @Transactional(readOnly = true)
    CashSteps steps(String list, String level, List<UUID> branchIds, LocalDate from, LocalDate to, Opened opened) {
        Source source = source(list);
        List<UUID> branches = CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        List<Part> parts = parts(source, level, branches, from, to, opened);
        Predicate<UUID> shown = b -> true;
        if (source == Source.SAVINGS) {
            CashbookSupport.SalespeopleSavings setting = support.salespeopleSavings();
            shown = b -> SavingsService.amountShown(b, setting);
        }
        return new CashSteps(
                source.word(),
                level,
                support.currency(),
                together(source, level, parts, shown),
                places.cover(branches));
    }

    private static Source source(String list) {
        for (Source s : Source.values()) {
            if (s.word().equals(list)) {
                return s;
            }
        }
        throw invalid("list", "Give expenses, savings, bankings, withdrawals, advances or repayments.");
    }

    private static ApiException invalid(String field, String words) {
        return ApiException.validation(List.of(new FieldProblem(field, "invalid", words)));
    }

    /** The key and the name of a row at {@code level}. */
    private static String[] grouping(Source source, String level) {
        String nil = "'" + NONE + "'::uuid";
        return switch (level) {
            case "branch" -> new String[] {"t.branch_id::text", "b.name"};
            case "year" -> new String[] {"to_char(" + source.day + ", 'YYYY')", null};
            case "month" -> new String[] {"to_char(" + source.day + ", 'YYYY-MM')", null};
            case "day" -> new String[] {"to_char(" + source.day + ", 'YYYY-MM-DD')", null};
            case "person" -> new String[] {"coalesce(" + source.person + ", " + nil + ")::text", source.personName};
            case "category", "item" -> {
                if (source != Source.EXPENSES) {
                    throw invalid("level", "Only expenses have categories and items.");
                }
                yield new String[] {"coalesce(t." + level + "_id, " + nil + ")::text", "t." + level + "_name"};
            }
            default ->
                throw invalid("level", "Give branch, person, year, month or day, and category or item for expenses.");
        };
    }

    private List<Part> parts(
            Source source, String level, List<UUID> branches, LocalDate from, LocalDate to, Opened opened) {
        String[] group = grouping(source, level);
        String key = group[0];
        String label = group[1] == null ? key : group[1];
        StringBuilder where = new StringBuilder(" WHERE true");
        Map<String, Object> params = new LinkedHashMap<>();
        if (branches != null) {
            where.append(" AND t.branch_id IN (:branches)");
            params.put("branches", branches.isEmpty() ? List.of(NONE) : branches);
        }
        if (from != null) {
            where.append(" AND ").append(source.day).append(" >= :from");
            params.put("from", Date.valueOf(from));
        }
        if (to != null) {
            where.append(" AND ").append(source.day).append(" <= :to");
            params.put("to", Date.valueOf(to));
        }
        if (source == Source.EXPENSES) {
            opened(where, params, "t.category_id", "category", opened.categoryId());
            opened(where, params, "t.item_id", "item", opened.itemId());
        }
        opened(where, params, source.person, "person", opened.personId());
        if (opened.cashOnly()) {
            where.append(
                    switch (source) {
                        case EXPENSES -> " AND t.paid_from = 'cash'";
                        case REPAYMENTS -> " AND t.method = 'cash'";
                        default ->
                            throw invalid("cash_only", "Only expenses and repayments are paid in more than one way.");
                    });
        }
        String live = " FILTER (WHERE t.voided_at IS NULL)";
        String sql = "SELECT " + key + " AS k, min(" + label + ") AS label, t.branch_id AS branch, count(*)" + live
                + " AS n, count(*) FILTER (WHERE t.voided_at IS NOT NULL) AS voided,"
                + " count(*) FILTER (WHERE t.voided_at IS NULL AND t.historical) AS imported,"
                + " coalesce(sum(" + source.amount + ")" + live + ", 0) AS total,"
                + " coalesce(sum(" + (source.owed == null ? "0" : source.owed) + ")" + live + ", 0) AS owed"
                + " FROM " + source.from + " JOIN branches b ON b.id = t.branch_id"
                + " LEFT JOIN users u ON u.id = t.recorded_by" + where
                + " GROUP BY 1, t.branch_id ORDER BY 1, t.branch_id";
        return jdbc.sql(sql)
                .params(params)
                .query((rs, n) -> new Part(
                        rs.getString("k"),
                        rs.getString("label"),
                        rs.getObject("branch", UUID.class),
                        rs.getLong("n"),
                        rs.getLong("voided"),
                        rs.getLong("imported"),
                        rs.getLong("total"),
                        rs.getLong("owed")))
                .list();
    }

    /** A group opened above: its records, and the nil id those that name none. */
    private static void opened(StringBuilder where, Map<String, Object> params, String column, String name, UUID id) {
        if (id == null) {
            return;
        }
        if (NONE.equals(id)) {
            where.append(" AND ").append(column).append(" IS NULL");
            return;
        }
        where.append(" AND ").append(column).append(" = :").append(name);
        params.put(name, id);
    }

    /** The rows over every branch: times newest first, the rest by name. */
    private static List<CashStep> together(Source source, String level, List<Part> parts, Predicate<UUID> shown) {
        Map<String, List<Part>> byKey = new LinkedHashMap<>();
        parts.forEach(
                p -> byKey.computeIfAbsent(p.key(), k -> new ArrayList<>()).add(p));
        List<CashStep> steps = new ArrayList<>();
        byKey.forEach((key, in) -> {
            boolean whole = in.stream().allMatch(p -> p.count() == 0 || shown.test(p.branchId()));
            LocalDate[] days = daysOf(level, key);
            String label = in.stream()
                    .map(Part::label)
                    .filter(l -> l != null)
                    .findFirst()
                    .orElse("");
            steps.add(new CashStep(
                    key,
                    label,
                    days == null ? null : days[0],
                    days == null ? null : days[1],
                    in.stream().mapToLong(Part::count).sum(),
                    in.stream().mapToLong(Part::voided).sum(),
                    in.stream().mapToLong(Part::imported).sum(),
                    whole ? in.stream().mapToLong(Part::total).sum() : null,
                    source.owed == null
                            ? null
                            : in.stream().mapToLong(Part::owed).sum()));
        });
        boolean time = level.equals("year") || level.equals("month") || level.equals("day");
        steps.sort(
                time
                        ? Comparator.comparing(CashStep::key).reversed()
                        : Comparator.comparing(CashStep::label, String.CASE_INSENSITIVE_ORDER)
                                .thenComparing(CashStep::key));
        return steps;
    }

    /** The first and last day of a year, a month or a day; null for a row that is no time. */
    private static LocalDate[] daysOf(String level, String key) {
        return switch (level) {
            case "year" -> new LocalDate[] {LocalDate.parse(key + "-01-01"), LocalDate.parse(key + "-12-31")};
            case "month" ->
                new LocalDate[] {
                    YearMonth.parse(key).atDay(1), YearMonth.parse(key).atEndOfMonth()
                };
            case "day" -> new LocalDate[] {LocalDate.parse(key), LocalDate.parse(key)};
            default -> null;
        };
    }
}
