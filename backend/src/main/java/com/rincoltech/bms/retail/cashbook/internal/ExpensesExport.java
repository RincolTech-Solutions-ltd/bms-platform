package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.ExpenseRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.stereotype.Component;

/**
 * Export on Expenses and the Expenses report (issue #1243, ADR-196): the expenses of {@code GET /retail/expenses} under the
 * shop, days, category and item on screen, deleted ones left out as the totals leave them out. Two tables, or three: the rows
 * of the level on screen with their total and count; with more than one shop, the same rows with each shop in its own column
 * and a Total column last; then every expense, one row each. The caller's branches are frozen at the request.
 */
@Component
class ExpensesExport implements ScreenExport {

    static final String KEY = "retail.export.expenses";
    static final List<String> LEVELS = List.of("branch", "year", "month", "category", "day", "item");
    static final int PAGE = 500;
    static final String CASH_ONLY = "cash_only";

    private final CashbookRepository repo;
    private final CashReportsService reports;
    private final CashbookSupport support;

    ExpensesExport(CashbookRepository repo, CashReportsService reports, CashbookSupport support) {
        this.repo = repo;
        this.reports = reports;
        this.support = support;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Expenses";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/expenses-report";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return CashbookSupport.READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                LEVELS,
                true,
                List.of(
                        new Param("category_id", "text", false, "The category opened above."),
                        new Param("item_id", "text", false, "The item opened above."),
                        new Param(
                                CASH_ONLY,
                                "text",
                                false,
                                "true for those paid from the cash drawer only (issue #1870).")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        CashbookSupport.requireTill();
        Principal principal = CurrentPrincipal.require();
        String level = ScreenExports.level(params, LEVELS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(CashbookSupport.READ, asked.isEmpty() ? null : asked);
        LocalDate[] range = support.range(
                ReportParams.date(params, ScreenExports.FROM, null), ReportParams.date(params, ScreenExports.TO, null));
        CashReportsService.DailyScope names = reports.scope(asked);
        LocalDate today = support.today();
        Map<String, Object> normal = new LinkedHashMap<>();
        if (level != null) {
            normal.put(ScreenExports.LEVEL, level);
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, range[0].toString());
        normal.put(ScreenExports.TO, range[1].toString());
        putId(normal, params, "category_id");
        putId(normal, params, "item_id");
        if ("true".equalsIgnoreCase(String.valueOf(params.get(CASH_ONLY)))) {
            normal.put(CASH_ONLY, "true");
        }
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.names().values()), asked.isEmpty()),
                ScreenExports.periodWords(range[0], range[1], today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        Map<String, Object> shops = new LinkedHashMap<>();
        names.names().forEach((id, name) -> shops.put(id.toString(), name));
        scope.put("shops", shops);
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> branches = branches(run);
        List<UUID> now = principal.branchFilter(CashbookSupport.READ, branches);
        return principal.hasPermission(CashbookSupport.TILL)
                && (branches == null ? now == null : now.containsAll(branches));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> shops = shops(run);
        String level = (String) run.params().get(ScreenExports.LEVEL);
        if (level != null) {
            String word = ScreenExports.levelWord(level);
            Map<String, String> titles = new LinkedHashMap<>();
            Map<String, long[]> sums = new LinkedHashMap<>();
            Map<UUID, String> seen = new LinkedHashMap<>();
            // Each group's amount per shop, summed as the expenses are read: never every expense held at once.
            Map<String, Map<UUID, Long>> perShop = new LinkedHashMap<>();
            boolean pivot = !level.equals("branch");
            each(run, out, e -> {
                String key = key(level, e);
                titles.putIfAbsent(key, title(level, e, shops));
                long[] s = sums.computeIfAbsent(key, k -> new long[2]);
                s[0] += e.amountMinor();
                s[1]++;
                seen.putIfAbsent(e.branchId(), shops.getOrDefault(e.branchId(), "Closed shop"));
                if (pivot) {
                    perShop.computeIfAbsent(key, k -> new LinkedHashMap<>())
                            .merge(e.branchId(), e.amountMinor(), Long::sum);
                }
            });
            ReportOutput.Table table = out.table(
                    "groups",
                    "Expenses by " + word.toLowerCase(Locale.ENGLISH),
                    List.of(
                            new Column("group", word, Kind.TEXT),
                            new Column("count", "Expenses", Kind.COUNT),
                            new Column("total_minor", "Amount", Kind.MONEY)));
            long total = 0;
            long count = 0;
            for (Map.Entry<String, long[]> e : sums.entrySet()) {
                table.row(titles.get(e.getKey()), e.getValue()[1], e.getValue()[0]);
                total += e.getValue()[0];
                count += e.getValue()[1];
            }
            table.total("Total", count, total);
            // ADR-196 decision 4: more than one shop, each its own column, the Total last.
            if (pivot && seen.size() > 1) {
                List<ShopColumns.Shop> columns = seen.entrySet().stream()
                        .map(x -> new ShopColumns.Shop(x.getKey(), x.getValue()))
                        .toList();
                ShopColumns byShop = new ShopColumns(
                        columns,
                        List.of(new Column("group", word, Kind.TEXT)),
                        "Amount",
                        Kind.MONEY,
                        ShopColumns.HELD_ROWS);
                titles.forEach((key, title) -> byShop.add(
                        key,
                        java.util.Collections.singletonList(title),
                        columns.getFirst().id(),
                        null));
                perShop.forEach((key, amounts) -> amounts.forEach((shop, amount) ->
                        byShop.add(key, java.util.Collections.singletonList(titles.get(key)), shop, amount)));
                byShop.write(out, "by_shop", "Expenses by shop", "Total");
            }
        }
        ReportOutput.Table rows = out.table(
                "expenses",
                "Expenses",
                List.of(
                        new Column("business_date", "Day", Kind.DATE),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("category", "Category", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("amount_minor", "Amount", Kind.MONEY),
                        new Column("paid_from", "Paid from", Kind.TEXT),
                        new Column("explanation", "Note", Kind.TEXT),
                        new Column("by", "Recorded by", Kind.TEXT)));
        long[] total = new long[1];
        each(run, out, e -> {
            rows.row(
                    e.businessDate(),
                    shops.getOrDefault(e.branchId(), "Closed shop"),
                    e.categoryName(),
                    e.itemName(),
                    e.amountMinor(),
                    paidFrom(e.paidFrom()),
                    e.explanation(),
                    e.byName());
            total[0] += e.amountMinor();
        });
        rows.total(null, "Total", null, null, total[0], null, null, null);
        out.note("Deleted expenses are left out.");
        if ("true".equals(run.params().get(CASH_ONLY))) {
            out.note("Only the expenses paid from the cash drawer.");
        }
    }

    /** Every live expense under the screen's filters, newest first, a page at a time. */
    private void each(Prepared run, ReportOutput out, Consumer<ExpenseRow> each) {
        Map<String, Object> p = run.params();
        Instant after = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<ExpenseRow> page = repo.expensePage(
                    branches(run),
                    LocalDate.parse(String.valueOf(p.get(ScreenExports.FROM))),
                    LocalDate.parse(String.valueOf(p.get(ScreenExports.TO))),
                    uuidOf(p.get("category_id")),
                    uuidOf(p.get("item_id")),
                    false,
                    "true".equals(p.get(CASH_ONLY)),
                    after,
                    afterId,
                    PAGE);
            page.forEach(each);
            if (page.size() < PAGE) {
                return;
            }
            after = page.getLast().createdAt();
            afterId = page.getLast().id();
        }
    }

    private static String key(String level, ExpenseRow e) {
        return switch (level) {
            case "branch" -> String.valueOf(e.branchId());
            case "year" -> String.valueOf(e.businessDate().getYear());
            case "month" -> e.businessDate().toString().substring(0, 7);
            case "day" -> e.businessDate().toString();
            case "category" -> String.valueOf(e.categoryId());
            default -> String.valueOf(e.itemId());
        };
    }

    private static String title(String level, ExpenseRow e, Map<UUID, String> shops) {
        return switch (level) {
            case "branch" -> shops.getOrDefault(e.branchId(), "Closed shop");
            case "category" -> e.categoryName();
            case "item" -> e.itemName();
            default -> ScreenExports.periodKey(level, key(level, e));
        };
    }

    private static String paidFrom(String paidFrom) {
        return switch (paidFrom == null ? "cash" : paidFrom) {
            case "savings" -> "Savings";
            case "bank" -> "Bank";
            default -> "Shop cash";
        };
    }

    private static void putId(Map<String, Object> normal, Map<String, Object> params, String name) {
        Object v = params.get(name);
        if (v == null || String.valueOf(v).isBlank()) {
            return;
        }
        try {
            normal.put(name, UUID.fromString(String.valueOf(v).trim()).toString());
        } catch (IllegalArgumentException e) {
            throw ReportParams.invalid(name, "Give an id.");
        }
    }

    @SuppressWarnings("unchecked")
    private static List<UUID> branches(Prepared run) {
        Object b = run.scope().get("branches");
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    @SuppressWarnings("unchecked")
    private static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        ((Map<String, Object>) run.scope().get("shops"))
                .forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        return out;
    }

    private static UUID uuidOf(Object v) {
        return v == null ? null : UUID.fromString(String.valueOf(v));
    }
}
