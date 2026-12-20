package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.internal.CatalogueApi.Product;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Export on Items (issue #1317, slice 3e-3 of #1243, ADR-196): every item under the category, unit, in use switch and search
 * on screen, by code as the list, with its category, unit and prices. Items are the business's, not a shop's, so there are no
 * shop columns (My stock's Export has the stock by shop). The selling price is in the file only for someone who may see
 * prices, the buying price only with profit read, as on screen; both are frozen at the request and checked again at
 * download. A search is run once at the request, the items it found are frozen and the text is kept masked.
 */
@Component
class ItemsExport implements ScreenExport {

    static final String KEY = "retail.export.items";
    static final String READ = "retail.stock.read";
    static final String SEARCH = "q";
    static final String CATEGORY = "category_id";
    static final String UNIT = "unit_id";
    static final String ACTIVE = "active";
    static final List<String> ACTIVE_CHOICES = List.of("true", "false");
    static final String PRICES = "prices";
    static final String COST = "cost";

    /** Items read per statement. */
    static final int PAGE = 500;

    private final CatalogueRepository repo;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int matchesHeld;

    ItemsExport(
            CatalogueRepository repo,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.repo = repo;
        this.tenant = tenant;
        this.clock = clock;
        this.matchesHeld = matchesHeld;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Items";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/catalogue/products";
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
                List.of(),
                false,
                List.of(
                        new Param(SEARCH, "text", false, "The search on screen."),
                        new Param(CATEGORY, "text", false, "The category chosen on screen."),
                        new Param(UNIT, "text", false, "The unit shown on screen."),
                        new Param(
                                ACTIVE,
                                "enum",
                                false,
                                "true for items in use, false for those switched off.",
                                ACTIVE_CHOICES)));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        UUID category = uuid(params, CATEGORY);
        UUID unit = uuid(params, UNIT);
        String active = ReportParams.choice(params, ACTIVE, ACTIVE_CHOICES, null);
        if (category != null) {
            normal.put(CATEGORY, category.toString());
        }
        if (unit != null) {
            normal.put(UNIT, unit.toString());
        }
        if (active != null) {
            normal.put(ACTIVE, active);
        }
        String q = search(params);
        if (q != null) {
            // Never the raw text: a search by barcode or code is stored with all but its last four characters masked.
            normal.put(SEARCH, Masking.search(q));
        }
        ScreenExports.stamp(normal, ScreenExports.shopWords(List.of(), true), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(PRICES, RetailCatalogue.maySeePrices(principal));
        scope.put(COST, principal.hasPermission(CatalogueService.PROFIT_READ));
        if (q != null) {
            List<Search.Ranked<Product>> found =
                    repo.page(Search.parse(q), category, unit, active(active), null, 0, null, null, matchesHeld + 1);
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many items",
                        "Narrow the search or the category and try again.");
            }
            scope.put(
                    "matches", found.stream().map(r -> r.row().id().toString()).toList());
        }
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return "All shops";
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put(PRICES, run.scope().get(PRICES));
        out.put(COST, run.scope().get(COST));
        out.put("matches", run.scope().get("matches"));
        return out;
    }

    /** A file with prices or buying prices is refused once the downloader may no longer see them. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        return (!flag(run, PRICES) || RetailCatalogue.maySeePrices(principal))
                && (!flag(run, COST) || principal.hasPermission(CatalogueService.PROFIT_READ));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<String, Object> p = run.params();
        UUID category = uuidOf(p.get(CATEGORY));
        UUID unit = uuidOf(p.get(UNIT));
        Boolean active = active((String) p.get(ACTIVE));
        boolean prices = flag(run, PRICES);
        boolean cost = prices && flag(run, COST);
        Object m = run.scope().get("matches");
        Set<String> wanted = m == null
                ? null
                : new HashSet<>(((List<?>) m).stream().map(String::valueOf).toList());

        List<Column> columns = new ArrayList<>(List.of(
                new Column("code", "Code", Kind.TEXT),
                new Column("item", "Item", Kind.TEXT),
                new Column("category", "Category", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT)));
        if (prices) {
            columns.add(new Column("sell_minor", "Selling price", Kind.MONEY));
        }
        if (cost) {
            columns.add(new Column("cost_minor", "Buying price", Kind.MONEY));
        }
        columns.add(new Column("status", "Status", Kind.TEXT));
        ReportOutput.Table table = out.table("items", "Items", columns);
        long count = 0;
        String afterCode = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<Search.Ranked<Product>> page =
                    repo.page(null, category, unit, active, null, 0, afterCode, afterId, PAGE);
            for (Search.Ranked<Product> ranked : page) {
                Product x = ranked.row();
                if (wanted != null && !wanted.contains(x.id().toString())) {
                    continue;
                }
                List<Object> cells = new ArrayList<>(
                        List.of(nonNull(x.code()), nonNull(x.description()), nonNull(x.category()), nonNull(x.unit())));
                if (prices) {
                    cells.add(x.sellMinor());
                }
                if (cost) {
                    cells.add(x.costMinor());
                }
                cells.add(x.active() ? "In use" : "Switched off");
                table.row(cells.toArray());
                count++;
            }
            if (page.size() < PAGE) {
                break;
            }
            afterCode = page.getLast().row().code();
            afterId = page.getLast().row().id();
        }
        Object[] total = new Object[columns.size()];
        total[0] = "Total";
        total[1] = count == 1 ? "1 item" : count + " items";
        table.total(total);
        out.note("Items are listed by code, as on screen.");
    }

    private static boolean flag(Prepared run, String key) {
        return Boolean.TRUE.equals(run.scope().get(key));
    }

    private static Boolean active(String choice) {
        return choice == null ? null : Boolean.valueOf(choice);
    }

    private static String search(Map<String, Object> params) {
        Object q = params.get(SEARCH);
        if (q == null || String.valueOf(q).isBlank()) {
            return null;
        }
        String text = String.valueOf(q).strip();
        return text.length() > 100 ? text.substring(0, 100) : text;
    }

    private static UUID uuid(Map<String, Object> params, String key) {
        Object v = params.get(key);
        if (v == null || String.valueOf(v).isBlank()) {
            return null;
        }
        try {
            return UUID.fromString(String.valueOf(v));
        } catch (IllegalArgumentException e) {
            throw ReportParams.invalid(key, "Not a known " + key.replace("_id", "") + ".");
        }
    }

    private static UUID uuidOf(Object v) {
        return v == null ? null : UUID.fromString(String.valueOf(v));
    }

    private static String nonNull(String s) {
        return s == null ? "" : s;
    }
}
