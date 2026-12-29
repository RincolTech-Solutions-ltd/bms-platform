package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportFailure;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.Branches.Branch;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.internal.StockApi.StockRow;
import com.rincoltech.bms.retail.stock.internal.StockSummaryApi.Group;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on My stock (issue #1243, ADR-196): the stock list's shop and category groups and its filters, read through the
 * queries of {@code GET /retail/stock/summary} and the stock list. Two tables: the rows of the level on screen with their
 * items, items below zero and the stock's value: at buying price for a caller who may see buying prices in every shop
 * covered (ADR-247), at selling price for one who may see profit in every shop covered; then every item with its quantity
 * in each shop in its own column and the Total last (ADR-196 decision 4).
 */
@Component
class StockExport implements ScreenExport {

    static final String KEY = "retail.export.stock";
    static final String READ = "retail.stock.read";
    static final List<String> LEVELS = StockSummaryRepository.LEVELS;
    static final int GROUPS = 5_000;
    static final int PAGE = 1_000;

    private final StockSummaryRepository summaries;
    private final StockRepository stock;
    private final RetailBranchContext branches;
    private final BusinessClock clock;
    private final CurrentTenant tenant;

    StockExport(
            StockSummaryRepository summaries,
            StockRepository stock,
            RetailBranchContext branches,
            BusinessClock clock,
            CurrentTenant tenant) {
        this.summaries = summaries;
        this.stock = stock;
        this.branches = branches;
        this.clock = clock;
        this.tenant = tenant;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Stock";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/stock";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                LEVELS,
                false,
                List.of(
                        new Param("query", "text", false, "The item search on screen."),
                        new Param("category_id", "text", false, "The category opened above."),
                        new Param("negative_only", "enum", false, "Only items below zero.", List.of("yes")),
                        new Param(
                                "stock_level", "enum", false, "Only items running low or out.", List.of("low", "out")),
                        new Param("include_inactive", "enum", false, "Items no longer sold too.", List.of("yes"))));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        String level = ScreenExports.level(params, LEVELS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        Map<String, Object> shops = new LinkedHashMap<>();
        for (Branch b : branches.visible(READ)) {
            if (asked.isEmpty() || asked.contains(b.id())) {
                shops.put(b.id().toString(), b.name());
            }
        }
        boolean cost = shops.keySet().stream().allMatch(b -> RetailCatalogue.maySeeCost(principal, UUID.fromString(b)));
        boolean value =
                shops.keySet().stream().allMatch(b -> principal.may(StockService.PROFIT_READ, UUID.fromString(b)));
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        if (level != null) {
            normal.put(ScreenExports.LEVEL, level);
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        Object query = params.get("query");
        if (query != null && !String.valueOf(query).isBlank()) {
            normal.put("query", String.valueOf(query).trim());
        }
        Object category = params.get("category_id");
        if (category != null && !String.valueOf(category).isBlank()) {
            try {
                normal.put(
                        "category_id",
                        UUID.fromString(String.valueOf(category).trim()).toString());
            } catch (IllegalArgumentException e) {
                throw ReportParams.invalid("category_id", "Give an id.");
            }
        }
        for (String flag : List.of("negative_only", "include_inactive")) {
            if (ReportParams.choice(params, flag, List.of("yes"), null) != null) {
                normal.put(flag, "yes");
            }
        }
        String level2 = ReportParams.choice(params, "stock_level", List.of("low", "out"), null);
        if (level2 != null) {
            normal.put("stock_level", level2);
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put("shops", shops);
        scope.put("cost", cost);
        scope.put("value", value);
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Two files of equal parameters made under different sight are different files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cost", run.scope().get("cost"));
        out.put("value", run.scope().get("value"));
        return out;
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        boolean cost = Boolean.TRUE.equals(run.scope().get("cost"));
        boolean value = value(run);
        return shops(run).keySet().stream()
                .allMatch(b -> principal.may(READ, b)
                        && (!cost || RetailCatalogue.maySeeCost(principal, b))
                        && (!value || principal.may(StockService.PROFIT_READ, b)));
    }

    /**
     * Whether the file holds the stock at the selling price, the owner's figure (ADR-055). A run asked for before ADR-247 has
     * no such mark: its cost mark was {@code retail.profit.read} and stood for both.
     */
    private static boolean value(Prepared run) {
        Object value = run.scope().get("value");
        return Boolean.TRUE.equals(value == null ? run.scope().get("cost") : value);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<UUID, String> shops = shops(run);
        if (shops.isEmpty()) {
            out.note("You may see no shop's stock.");
            return;
        }
        Map<String, Object> p = run.params();
        boolean cost = Boolean.TRUE.equals(run.scope().get("cost"));
        boolean value = value(run);
        String level = (String) p.get(ScreenExports.LEVEL);
        if (level != null) {
            String word = ScreenExports.levelWord(level);
            List<Column> columns = new ArrayList<>(List.of(
                    new Column("group", word, Kind.TEXT),
                    new Column("items_count", "Items", Kind.COUNT),
                    new Column("negative_count", "Below zero", Kind.COUNT)));
            if (value) {
                columns.add(new Column("value_minor", "Value at selling price", Kind.MONEY));
            }
            if (cost) {
                columns.add(new Column("cost_minor", "Value at buying price", Kind.MONEY));
            }
            ReportOutput.Table table =
                    out.table("groups", "Stock by " + word.toLowerCase(java.util.Locale.ENGLISH), columns);
            long items = 0;
            long negative = 0;
            long valueSum = 0;
            long costSum = 0;
            for (Group g : whole(summaries.groups(spec(p, level, cost, value, List.copyOf(shops.keySet()))))) {
                List<Object> cells = new ArrayList<>(java.util.Arrays.asList(
                        g.label() != null ? g.label() : g.key(), g.itemsCount(), g.negativeCount()));
                if (value) {
                    cells.add(g.valueMinor());
                    valueSum += g.valueMinor() == null ? 0 : g.valueMinor();
                }
                if (cost) {
                    cells.add(g.costMinor());
                    costSum += g.costMinor() == null ? 0 : g.costMinor();
                }
                table.row(cells.toArray());
                items += g.itemsCount();
                negative += g.negativeCount();
            }
            List<Object> totals = new ArrayList<>(List.of("Total", items, negative));
            if (value) {
                totals.add(valueSum);
            }
            if (cost) {
                totals.add(costSum);
            }
            table.total(totals.toArray());
            if (level.equals("branch")) {
                out.note("An item held in two shops counts once in each shop's items, and once in the total.");
            }
        }
        writeItems(p, out, shops);
    }

    /** Every item with its quantity in each shop, a column per shop and the Total last. */
    private void writeItems(Map<String, Object> p, ReportOutput out, Map<UUID, String> shops) {
        List<ShopColumns.Shop> columns = shops.entrySet().stream()
                .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                .toList();
        ShopColumns items = new ShopColumns(
                columns,
                List.of(
                        new Column("code", "Code", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("category", "Category", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT)),
                "Quantity",
                Kind.QUANTITY,
                ShopColumns.HELD_ROWS);
        Search.Query query = Search.parse((String) p.get("query"));
        UUID category = p.get("category_id") == null ? null : UUID.fromString(String.valueOf(p.get("category_id")));
        String stockLevel = StockService.levelOf((String) p.get("stock_level"));
        for (ShopColumns.Shop shop : columns) {
            int afterRank = 0;
            String afterCode = null;
            UUID afterId = null;
            while (true) {
                out.checkpoint();
                List<Search.Ranked<StockRow>> page = stock.stock(
                        shop.id(),
                        query,
                        category,
                        "yes".equals(p.get("negative_only")),
                        "yes".equals(p.get("include_inactive")),
                        stockLevel,
                        afterRank,
                        afterCode,
                        afterId,
                        PAGE);
                for (Search.Ranked<StockRow> ranked : page) {
                    StockRow r = ranked.row();
                    items.add(
                            r.productId().toString(),
                            java.util.Arrays.asList(r.code(), r.description(), r.category(), r.unit()),
                            shop.id(),
                            r.qty() == null ? BigDecimal.ZERO : new BigDecimal(r.qty()));
                }
                if (page.size() < PAGE) {
                    break;
                }
                Search.Ranked<StockRow> last = page.getLast();
                afterRank = last.rank();
                afterCode = last.row().code();
                afterId = last.row().productId();
            }
        }
        items.write(out, "items", "Items", "Total");
        out.note("Quantities are in each item's smallest unit.");
    }

    private static StockSummaryRepository.Spec spec(
            Map<String, Object> p, String level, boolean cost, boolean value, List<UUID> ids) {
        return new StockSummaryRepository.Spec(
                level,
                cost,
                value,
                ids,
                Search.parse((String) p.get("query")),
                p.get("category_id") == null ? null : UUID.fromString(String.valueOf(p.get("category_id"))),
                "yes".equals(p.get("negative_only")),
                "yes".equals(p.get("include_inactive")),
                StockService.levelOf((String) p.get("stock_level")),
                0,
                GROUPS + 1);
    }

    /**
     * The groups of a level, whole or not at all (review of #1280): past {@link #GROUPS} rows the run ends
     * {@code report_too_large}, never a short table.
     */
    static <T> List<T> whole(List<T> groups) {
        if (groups.size() > GROUPS) {
            throw new ReportFailure("report_too_large", "The level has more rows than an export holds.");
        }
        return groups;
    }

    @SuppressWarnings("unchecked")
    private static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        ((Map<String, Object>) run.scope().get("shops"))
                .forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        return out;
    }
}
