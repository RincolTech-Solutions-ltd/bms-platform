package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.purchasing.internal.PaymentsApi.PayableRow;
import com.rincoltech.bms.retail.purchasing.internal.PaymentsApi.Payables;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on What I owe suppliers, the supplier payables (issue #1243 slice 3, ADR-196): what each supplier is owed as of the
 * export's business day, by how late it is, with the goods received and not yet invoiced beside it, counted as the screen
 * counts them (in a limited branch scope an invoice counts only when all its shops are in scope). With more than one shop,
 * what each supplier is owed with each shop in its own column and a Total last. The branches the caller may manage payables
 * in are frozen at the request and checked again at download.
 */
@Component
class SupplierPayablesExport implements ScreenExport {

    static final String KEY = "retail.export.supplier_payables";

    private final PayablesService service;
    private final RetailBranchContext branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    SupplierPayablesExport(
            PayablesService service, RetailBranchContext branches, CurrentTenant tenant, BusinessClock clock) {
        this.service = service;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "What I owe suppliers";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/supplier-payables";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return OrdersService.PAYABLE;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(List.of(), false, List.of());
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(OrdersService.PAYABLE, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        // The open and the closed shops in scope: a closed shop may still owe a supplier.
        Set<UUID> closed = Set.copyOf(branches.inactiveInScope(OrdersService.PAYABLE));
        Map<String, Object> shops = new LinkedHashMap<>();
        for (Branches.Branch b : branches.visible(OrdersService.PAYABLE, closed)) {
            if ((asked.isEmpty() || asked.contains(b.id())) && (filter == null || filter.contains(b.id()))) {
                shops.put(b.id().toString(), b.name());
            }
        }
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        List<String> names = shops.values().stream().map(String::valueOf).toList();
        ScreenExports.stamp(normal, ScreenExports.shopWords(names, asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        scope.put("shops", shops);
        scope.put(
                "closed",
                closed.stream()
                        .map(UUID::toString)
                        .filter(shops::containsKey)
                        .sorted()
                        .toList());
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** The shops the file covers are still the downloader's to manage payables in, else the file is theirs no longer. */
    @Override
    public boolean stillAllowed(Prepared run) {
        List<UUID> frozen = branches(run);
        List<UUID> now = CurrentPrincipal.require().branchFilter(OrdersService.PAYABLE, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = branches(run);
        Map<UUID, String> shops = shops(run);
        // As of the export's business day, frozen at the request: the job reads no clock.
        LocalDate today = run.asOf();
        Payables report = service.reportOf(filter, null, today);

        ReportOutput.Table table = out.table(
                "suppliers",
                "What I owe suppliers, as of " + ScreenExports.day(today),
                List.of(
                        new Column("supplier", "Supplier", Kind.TEXT),
                        new Column("not_due_minor", "Not yet due", Kind.MONEY),
                        new Column("days_1_30_minor", "1 to 30 days", Kind.MONEY),
                        new Column("days_31_60_minor", "31 to 60 days", Kind.MONEY),
                        new Column("days_61_90_minor", "61 to 90 days", Kind.MONEY),
                        new Column("over_90_minor", "Over 90 days", Kind.MONEY),
                        new Column("owed_minor", "Owed", Kind.MONEY),
                        new Column("unbilled_minor", "Received, not invoiced", Kind.MONEY)));
        for (PayableRow r : report.suppliers()) {
            out.checkpoint();
            table.row(cells(r.supplierName(), r));
        }
        table.total(cells("Total", report.totals()));

        // ADR-196 decision 4: more than one shop, what each supplier is owed there in its own column, the Total last.
        List<ShopColumns.Shop> columns = new ArrayList<>();
        Map<UUID, List<PayableRow>> each = new LinkedHashMap<>();
        if (shops.size() > 1) {
            List<?> closed = (List<?>) run.scope().get("closed");
            for (Map.Entry<UUID, String> shop : shops.entrySet()) {
                out.checkpoint();
                List<PayableRow> rows =
                        service.reportOf(List.of(shop.getKey()), null, today).suppliers();
                // A closed shop keeps its column only when it has figures (review of #1302).
                if (rows.isEmpty()
                        && closed != null
                        && closed.contains(shop.getKey().toString())) {
                    continue;
                }
                each.put(shop.getKey(), rows);
                columns.add(new ShopColumns.Shop(shop.getKey(), shop.getValue()));
            }
        }
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("supplier", "Supplier", Kind.TEXT)),
                    "Owed",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            long inColumns = 0;
            for (PayableRow r : report.suppliers()) {
                byShop.add(
                        String.valueOf(r.supplierId()),
                        List.of(name(r)),
                        columns.getFirst().id(),
                        null);
            }
            for (Map.Entry<UUID, List<PayableRow>> e : each.entrySet()) {
                for (PayableRow r : e.getValue()) {
                    byShop.add(String.valueOf(r.supplierId()), List.of(name(r)), e.getKey(), r.owedMinor());
                    inColumns += r.owedMinor();
                }
            }
            byShop.write(out, "owed_by_shop", "What I owe suppliers by shop", "Total");
            if (inColumns != report.totals().owedMinor()) {
                out.note("An invoice for goods of more than one shop is in the first table, but in no shop's column.");
            }
        }
        out.note(
                "Owed counts supplier invoices and stock bought on credit that stand; received, not invoiced is beside it.");
    }

    private static String name(PayableRow r) {
        return r.supplierName() == null ? "" : r.supplierName();
    }

    private static Object[] cells(String name, PayableRow r) {
        return new Object[] {
            name == null ? "" : name,
            r.notDueMinor(),
            r.days1To30Minor(),
            r.days31To60Minor(),
            r.days61To90Minor(),
            r.over90Minor(),
            r.owedMinor(),
            r.unbilledReceiptsMinor()
        };
    }

    @SuppressWarnings("unchecked")
    static List<UUID> branches(Prepared run) {
        Object b = run.scope().get("branches");
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    @SuppressWarnings("unchecked")
    static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get("shops");
        if (s != null) {
            ((Map<String, Object>) s).forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        }
        return out;
    }
}
