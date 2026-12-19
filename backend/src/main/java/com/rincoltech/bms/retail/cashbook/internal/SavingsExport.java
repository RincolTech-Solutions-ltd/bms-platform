package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.SavingsRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Component;

/**
 * Export on Savings (issue #1243 slice 2, ADR-196): the savings records of {@code GET /retail/savings} under the shop, days
 * and person on screen. A saved amount is a share of the profit (ADR-080, ADR-115): it is in the file only for the shops where
 * the caller may see it on the screen ({@link SavingsService#amountShown}), and the amount level tables then count only those
 * shops' records; elsewhere the record is listed with its day and what was sold, the amount blank.
 */
@Component
class SavingsExport extends CashRecordsExport<SavingsRow> {

    static final String KEY = "retail.export.savings";

    private final CashbookRepository repo;

    SavingsExport(CashbookRepository repo, CashReportsService reports, CashbookSupport support) {
        super(reports, support);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Savings";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/savings";
    }

    @Override
    String amountWord() {
        return "Saved";
    }

    @Override
    String recordsTitle() {
        return "Savings";
    }

    @Override
    Set<UUID> sensitiveIn(Map<UUID, String> shops) {
        return shops.keySet().stream().filter(this::maySeeSensitive).collect(Collectors.toSet());
    }

    /** As the screen shows a saved amount (ADR-115): profit read there, or the owner's setting on and a seller there. */
    @Override
    boolean maySeeSensitive(UUID shop) {
        if (CashbookSupport.mayProfit(shop)) {
            return true;
        }
        if (!support.salespeopleSavings().on()) {
            return false;
        }
        Principal principal = CurrentPrincipal.require();
        return principal.may(CashbookSupport.SAVINGS_RECORD, shop) || principal.may(CashbookSupport.SALE_CREATE, shop);
    }

    @Override
    List<SavingsRow> page(
            Prepared run, List<UUID> branches, LocalDate from, LocalDate to, Instant after, UUID afterId) {
        // A saved amount outside the shops whose amounts the caller may see is never read into a level table.
        Set<UUID> shown = sensitive(run);
        return repo.savingsPage(branches, from, to, false, after, afterId, PAGE).stream()
                .map(r -> shown.contains(r.branchId()) ? r : hidden(r))
                .toList();
    }

    /** The record with its amount taken out, for a shop whose saved amounts the caller may not see. */
    private static SavingsRow hidden(SavingsRow r) {
        return new SavingsRow(
                r.id(),
                r.branchId(),
                r.businessDate(),
                0L,
                r.currency(),
                null,
                false,
                r.totalSoldMinor(),
                r.createdAt(),
                r.by(),
                r.byName(),
                r.journalEntryId(),
                r.historical(),
                r.voided(),
                null,
                null);
    }

    @Override
    Instant createdAt(SavingsRow row) {
        return row.createdAt();
    }

    @Override
    boolean voided(SavingsRow row) {
        return row.voided().voided();
    }

    @Override
    Rec rec(SavingsRow s) {
        return new Rec(s.id(), s.branchId(), s.businessDate(), s.by(), s.byName(), s.amountMinor());
    }

    @Override
    List<Column> columns(boolean sensitive) {
        List<Column> c = new ArrayList<>(List.of(
                new Column("business_date", "Day", Kind.DATE),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("total_sold_minor", "Sold that day", Kind.MONEY)));
        if (sensitive) {
            c.add(new Column("amount_minor", "Saved", Kind.MONEY));
        }
        c.add(new Column("by", "Recorded by", Kind.TEXT));
        c.add(new Column("imported", "From the old app", Kind.TEXT));
        return c;
    }

    @Override
    Object[] cells(SavingsRow s, String shop, boolean column, boolean sensitive) {
        List<Object> c = new ArrayList<>();
        c.add(s.businessDate());
        c.add(shop);
        c.add(s.totalSoldMinor());
        if (column) {
            c.add(sensitive ? s.amountMinor() : null);
        }
        c.add(s.byName());
        c.add(s.historical() ? "Yes" : "");
        return c.toArray();
    }
}
