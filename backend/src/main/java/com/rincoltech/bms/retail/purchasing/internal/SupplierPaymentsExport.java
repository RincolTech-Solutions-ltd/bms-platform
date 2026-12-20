package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.purchasing.internal.PaymentsRepository.Row;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Supplier payments (issue #1317, slice 3e-2 of #1243, ADR-196): every payment under the status and search on
 * screen; reversed ones listed and left out of the totals. The screen stays open with purchasing off (ADR-084), so the file
 * does too.
 */
@Component
class SupplierPaymentsExport extends PayableListExport<Row> {

    static final String KEY = "retail.export.supplier_payments";
    static final String STATUS = "status";
    static final Map<String, String> METHODS = Map.of("cash", "Cash", "mobile_money", "Mobile money", "bank", "Bank");

    private final PaymentsRepository repo;

    SupplierPaymentsExport(
            PaymentsRepository repo,
            RetailBranchContext branches,
            RetailCapabilities capabilities,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        super(branches, capabilities, tenant, clock, matchesHeld);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Supplier payments";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/supplier-payments";
    }

    @Override
    boolean needsPurchasing() {
        return false;
    }

    @Override
    Param filterParam() {
        return new Param(STATUS, "enum", false, "Not reversed or reversed; every payment when absent.", filterValues());
    }

    @Override
    List<String> filterValues() {
        return List.of("posted", "reversed");
    }

    @Override
    String what() {
        return "payments";
    }

    @Override
    List<Row> page(List<UUID> filter, String choice, Search.Query search, Instant after, UUID afterId) {
        return repo.page(filter, null, choice, null, null, search, after, afterId, PurchaseExports.PAGE);
    }

    @Override
    UUID id(Row row) {
        return row.id();
    }

    @Override
    Instant createdAt(Row row) {
        return row.createdAt();
    }

    @Override
    UUID branchId(Row row) {
        return row.branchId();
    }

    @Override
    UUID supplierId(Row row) {
        return row.supplierId();
    }

    @Override
    String supplierName(Row row) {
        return row.supplierName();
    }

    @Override
    boolean out(Row row) {
        return "reversed".equals(row.status());
    }

    @Override
    long amount(Row row) {
        return row.amountMinor();
    }

    @Override
    String recordsTitle() {
        return "Supplier payments";
    }

    @Override
    List<Column> columns() {
        return List.of(
                new Column("paid_on", "Paid on", Kind.DATE),
                new Column("payment_no", "Payment", Kind.TEXT),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("supplier", "Supplier", Kind.TEXT),
                new Column("method", "Paid by", Kind.TEXT),
                new Column("reference", "Reference", Kind.TEXT),
                new Column("status", "Status", Kind.TEXT),
                new Column("amount_minor", "Amount", Kind.MONEY));
    }

    @Override
    Object[] cells(Row p, String shop) {
        return new Object[] {
            p.paidOn(),
            PurchaseExports.nonNull(p.paymentNo()),
            shop,
            PurchaseExports.nonNull(p.supplierName()),
            METHODS.getOrDefault(p.method(), PurchaseExports.nonNull(p.method())),
            PurchaseExports.nonNull(p.reference()),
            "reversed".equals(p.status()) ? "Reversed" : "Paid",
            p.amountMinor()
        };
    }

    @Override
    Object[] totalCells(long total, long owed) {
        return new Object[] {null, "Total of payments not reversed", null, null, null, null, null, total};
    }

    @Override
    String byShopTitle() {
        return "Paid by supplier and shop";
    }

    @Override
    String amountWord() {
        return "Paid";
    }

    @Override
    String outNote() {
        return "Reversed payments are listed and left out of every total.";
    }
}
