package com.rincoltech.bms.retail.cashbook.internal;

import static com.rincoltech.bms.retail.cashbook.internal.CashbookSupport.mayProfit;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Day;
import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Position;
import com.rincoltech.bms.retail.purchasing.CashPurchases;
import com.rincoltech.bms.retail.reports.CashGapCauses;
import com.rincoltech.bms.retail.sales.CashSales;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.NavigableMap;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The cash book's "why" (issue #1146, ADR-172): reads the figures of one branch and day and runs {@link CashGapRules}. As
 * {@link CashGapCauses} it applies no permission (the evening report's port); {@link #forCaller} is the route's read, with
 * the cash book's checks.
 */
@Service
class CashGapService implements CashGapCauses {

    private final CashbookRepository repo;
    private final CashbookSupport support;
    private final CashFigures figures;
    private final CashSales sales;
    private final CashPurchases purchases;
    private final RetailBranchContext branchContext;
    private final CurrentTenant tenant;

    CashGapService(
            CashbookRepository repo,
            CashbookSupport support,
            CashFigures figures,
            CashSales sales,
            CashPurchases purchases,
            RetailBranchContext branchContext,
            CurrentTenant tenant) {
        this.repo = repo;
        this.support = support;
        this.figures = figures;
        this.sales = sales;
        this.purchases = purchases;
        this.branchContext = branchContext;
        this.tenant = tenant;
    }

    /**
     * The route's read: the branch within the caller's {@code retail.cashbook.read} scope (403 without the permission, before
     * any parameter is read; 404 outside a branch scope; 422 {@code unknown_branch} for an id the business does not have when
     * the scope is every branch, as every cash book route), the date today when absent and never after it. Every signal
     * rests on a figure for holders of {@code retail.profit.read} only (ADR-022 decision 13), so without it the answer has no signals and no causes.
     * With {@code read} false the checks still run but the day is not read and the answer is empty: the sentence route for a
     * business with no sentence, so it does not pay the read a second time.
     */
    @Transactional(readOnly = true)
    Explanation forCaller(UUID branchId, LocalDate date, boolean read) {
        UUID branch = branchContext.resolve(CashbookSupport.READ, branchId);
        LocalDate on = support.businessDate(date, "date");
        if (!read || !mayProfit(branch)) {
            return new Explanation(branch, on, support.currency(), List.of(), List.of());
        }
        return explain(branch, on);
    }

    /**
     * Reads the branch's derived cash book the way the daily report reads it (the live days from the first live day, so the
     * unbanked running total and the last banking agree with it, and the ledger positions from one balance at the start of the
     * {@link CashGapRules#LOOKBACK_DAYS}-day window), then the records the rules look at in that window only.
     */
    @Override
    @Transactional(readOnly = true)
    public Explanation explain(UUID branchId, LocalDate date) {
        ZoneId zone = tenant.profile().timezone();
        LocalDate window = date.minusDays(CashGapRules.LOOKBACK_DAYS);
        LocalDate firstLive = repo.firstLiveDay(branchId);
        LocalDate start = firstLive != null && firstLive.isBefore(window) ? firstLive : window;
        NavigableMap<LocalDate, Day> days = figures.days(branchId, start, date);
        Map<LocalDate, Position> positions = figures.positions(branchId, days, window, date);
        Map<LocalDate, Long> running = figures.unbankedRunning(branchId, firstLive, days);
        CashGapRules.Book book = CashGapRules.Book.of(firstLive, days, positions, running, support.toleranceMinor());
        List<Signal> signals = CashGapRules.signals(date, book);
        if (signals.isEmpty()) {
            return new Explanation(branchId, date, support.currency(), List.of(), List.of());
        }
        List<CashPurchases.Restock> restocks = purchases.cashRestocks(branchId, window, date, zone);
        List<CashGapRules.Late> late = new ArrayList<>(repo.enteredLate(branchId, window, date, zone));
        for (CashPurchases.Restock r : restocks) {
            if (r.enteredOn() != null
                    && ChronoUnit.DAYS.between(r.purchasedOn(), r.enteredOn()) > CashGapRules.LATE_AFTER_DAYS) {
                late.add(new CashGapRules.Late("restock", r.id(), r.purchasedOn(), r.amountMinor(), r.enteredOn()));
            }
        }
        CashGapRules.Inputs in = new CashGapRules.Inputs(
                date,
                book,
                repo.cashExpenses(branchId, window, date),
                restocks,
                sales.cashAndMobileSales(branchId, date),
                late);
        return new Explanation(
                branchId, date, support.currency(), signals, CashGapRules.causes(signals, in, support::money));
    }
}
