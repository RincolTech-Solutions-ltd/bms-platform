package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * What the Exports of the payables lists share (issue #1317, slice 3e-2 of #1243, ADR-196): Supplier invoices and Supplier
 * payments, each every record under the filter and search on screen, newest first as the list, then, with more than one shop,
 * each supplier's amount with every shop in its own column and a Total last. The lists are the administrator's ({@code
 * retail.payable.manage}, ADR-084) and every record of the shops, so there is no own-records rule. A search is run once, at
 * the request; the records it found are frozen and the text is kept masked.
 */
abstract class PayableListExport<R> implements ScreenExport {

    static final String PERMISSION = OrdersService.PAYABLE;

    final RetailBranchContext branches;
    final RetailCapabilities capabilities;
    final CurrentTenant tenant;
    final BusinessClock clock;
    final int matchesHeld;

    PayableListExport(
            RetailBranchContext branches,
            RetailCapabilities capabilities,
            CurrentTenant tenant,
            BusinessClock clock,
            int matchesHeld) {
        this.branches = branches;
        this.capabilities = capabilities;
        this.tenant = tenant;
        this.clock = clock;
        this.matchesHeld = matchesHeld;
    }

    /** True when the screen needs the purchasing capability (Supplier invoices); checked at the request and at download. */
    abstract boolean needsPurchasing();

    /** The list's own filter, after the shop: its name, kind and words. */
    abstract Param filterParam();

    /** The filter's allowed values. */
    abstract List<String> filterValues();

    /** What the records are called in a refusal, for example "invoices". */
    abstract String what();

    /** A page of the records, newest entered first, after the cursor, under the frozen shops and the filter. */
    abstract List<R> page(List<UUID> filter, String choice, Search.Query search, Instant after, UUID afterId);

    abstract UUID id(R row);

    abstract Instant createdAt(R row);

    abstract UUID branchId(R row);

    abstract UUID supplierId(R row);

    abstract String supplierName(R row);

    /** True when the record is left out of the totals (voided or reversed). */
    abstract boolean out(R row);

    /** The record's amount in the totals and the shop columns. */
    abstract long amount(R row);

    abstract String recordsTitle();

    abstract List<Column> columns();

    abstract Object[] cells(R row, String shop);

    /** The total row's cells, its words and its amount in place. */
    /** What the record still owes, counted into the total row's owed figure; nothing for a list without one. */
    long owed(R row) {
        return 0;
    }

    /** The total row's cells: the amount, and what is still owed, each in its own place. */
    abstract Object[] totalCells(long total, long owed);

    abstract String byShopTitle();

    abstract String amountWord();

    abstract String outNote();

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PERMISSION;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(),
                false,
                List.of(filterParam(), new Param(PurchaseExports.SEARCH, "text", false, "The search on screen.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        if (needsPurchasing()) {
            capabilities.require(RetailCapabilities.PURCHASING);
        }
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        String choice = PurchaseExports.choice(params, filterParam().name(), filterValues());
        String q = PurchaseExports.search(params);
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        Map<String, Object> scope = new LinkedHashMap<>();
        List<UUID> filter =
                PurchaseExports.freeze(PERMISSION, principal, branches, asked, normal, scope, null, null, today);
        if (choice != null) {
            normal.put(filterParam().name(), choice);
        }
        PurchaseExports.putSearch(normal, q);
        if (q != null) {
            scope.put(PurchaseExports.MATCHES, PurchaseExports.ids(found(filter, choice, Search.parse(q))));
        }
        return new Prepared(normal, scope, today);
    }

    /** The records the search finds, as the caller would page through the list now; more than the limit is refused. */
    private List<UUID> found(List<UUID> filter, String choice, Search.Query search) {
        List<UUID> out = new ArrayList<>();
        Instant after = null;
        UUID afterId = null;
        while (true) {
            List<R> page = page(filter, choice, search, after, afterId);
            page.forEach(r -> out.add(id(r)));
            if (out.size() > matchesHeld) {
                throw PurchaseExports.tooWide(what());
            }
            if (page.size() < PurchaseExports.PAGE) {
                return out;
            }
            after = createdAt(page.getLast());
            afterId = id(page.getLast());
        }
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        return PurchaseExports.dedupe(run);
    }

    /** The shops still covered, and for Supplier invoices purchasing still on (as the screen). */
    @Override
    public boolean stillAllowed(Prepared run) {
        return (!needsPurchasing() || capabilities.enabled(RetailCapabilities.PURCHASING))
                && PurchaseExports.covers(PERMISSION, CurrentPrincipal.require(), run);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = PurchaseExports.uuids(run, PurchaseExports.BRANCHES);
        Map<UUID, String> shops = PurchaseExports.shops(run);
        String choice = (String) run.params().get(filterParam().name());
        List<UUID> matches = PurchaseExports.uuids(run, PurchaseExports.MATCHES);
        Set<UUID> wanted = matches == null ? null : new HashSet<>(matches);

        ReportOutput.Table table = out.table("records", recordsTitle(), columns());
        Map<String, Map<UUID, Long>> bySupplier = new LinkedHashMap<>();
        Map<String, String> supplierNames = new LinkedHashMap<>();
        Set<UUID> withFigures = new HashSet<>();
        long total = 0;
        long owed = 0;
        Instant after = null;
        UUID afterId = null;
        while (true) {
            out.checkpoint();
            List<R> page = page(filter, choice, null, after, afterId);
            for (R r : page) {
                // One shop check for the rows, the total and the shop columns (review of #1328): only the shops of the
                // file, as frozen at the request.
                if (wanted != null && !wanted.contains(id(r)) || !shops.containsKey(branchId(r))) {
                    continue;
                }
                table.row(cells(r, shops.getOrDefault(branchId(r), "")));
                if (!out(r)) {
                    total += amount(r);
                    owed += owed(r);
                    String key = String.valueOf(supplierId(r));
                    supplierNames.put(key, PurchaseExports.nonNull(supplierName(r)));
                    bySupplier
                            .computeIfAbsent(key, k -> new LinkedHashMap<>())
                            .merge(branchId(r), amount(r), Long::sum);
                    withFigures.add(branchId(r));
                }
            }
            if (page.size() < PurchaseExports.PAGE) {
                break;
            }
            after = createdAt(page.getLast());
            afterId = id(page.getLast());
        }
        table.total(totalCells(total, owed));

        // ADR-196 decision 4: more than one shop, each its own column, the Total last; a closed shop only with figures.
        List<ShopColumns.Shop> columns = PurchaseOrdersExport.columns(shops, PurchaseExports.closed(run), withFigures);
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("supplier", "Supplier", Kind.TEXT)),
                    amountWord(),
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            bySupplier.forEach((supplier, each) -> each.forEach((shop, amount) -> {
                byShop.add(supplier, List.of(supplierNames.get(supplier)), shop, amount);
            }));
            byShop.write(out, "by_shop", byShopTitle(), "Total");
        }
        out.note(outNote());
    }
}
