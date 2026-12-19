package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.WithdrawalRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on Withdrawals (issue #1243 slice 2, ADR-196): the cash withdrawn from the bank, as {@code GET /retail/withdrawals}
 * lists it, under the shop, days and person on screen. No figure of it carries profit.
 */
@Component
class WithdrawalsExport extends CashRecordsExport<WithdrawalRow> {

    static final String KEY = "retail.export.withdrawals";

    private final CashbookRepository repo;

    WithdrawalsExport(CashbookRepository repo, CashReportsService reports, CashbookSupport support) {
        super(reports, support);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Withdrawals";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/withdrawals";
    }

    @Override
    String amountWord() {
        return "Withdrawn";
    }

    @Override
    String recordsTitle() {
        return "Withdrawals";
    }

    @Override
    List<WithdrawalRow> page(
            Prepared run, List<UUID> branches, LocalDate from, LocalDate to, Instant after, UUID afterId) {
        return repo.withdrawalPage(branches, from, to, false, after, afterId, PAGE);
    }

    @Override
    Instant createdAt(WithdrawalRow row) {
        return row.createdAt();
    }

    @Override
    boolean voided(WithdrawalRow row) {
        return row.voided().voided();
    }

    @Override
    Rec rec(WithdrawalRow w) {
        return new Rec(w.id(), w.branchId(), w.businessDate(), w.by(), w.byName(), w.amountMinor());
    }

    @Override
    List<Column> columns(boolean sensitive) {
        return List.of(
                new Column("business_date", "Day", Kind.DATE),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("amount_minor", "Withdrawn", Kind.MONEY),
                new Column("purpose", "Purpose", Kind.TEXT),
                new Column("by", "Recorded by", Kind.TEXT),
                new Column("imported", "From the old app", Kind.TEXT));
    }

    @Override
    Object[] cells(WithdrawalRow w, String shop, boolean column, boolean sensitive) {
        return new Object[] {
            w.businessDate(), shop, w.amountMinor(), w.purpose(), w.byName(), w.historical() ? "Yes" : ""
        };
    }
}
