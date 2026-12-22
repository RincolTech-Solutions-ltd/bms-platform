package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Day;
import com.rincoltech.bms.retail.reports.ShopDayCash;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The cash book's day of one shop for the evening close report (issue #1144, ADR-170), through the reports module's port so no
 * module but the importer depends on the cash book (ADR-022 decision 1): the expenses by category as the expenses report groups
 * them, and the savings, cash expected, expected to bank and banked of the daily cash summary ({@link CashFigures}). Reads no
 * principal; the evening report's own checks come first.
 */
@Service
class EveningCash implements ShopDayCash {

    private final CashFigures figures;
    private final CashbookRepository repo;
    private final CashbookSupport support;

    EveningCash(CashFigures figures, CashbookRepository repo, CashbookSupport support) {
        this.figures = figures;
        this.repo = repo;
        this.support = support;
    }

    @Override
    @Transactional(readOnly = true)
    public Cash of(UUID branchId, LocalDate date) {
        List<Expense> expenses = repo.expenseGroups("category", List.of(branchId), date, date, false).stream()
                .map(g -> new Expense(g.label(), g.total()))
                .toList();
        long expensesTotal = expenses.stream().mapToLong(Expense::amountMinor).sum();
        Day d = figures.days(branchId, date, date).get(date);
        if (d == null) {
            return new Cash(expensesTotal, expenses, 0, 0, 0, 0);
        }
        return new Cash(
                expensesTotal,
                expenses,
                d.savings() - d.savingsVoids(),
                d.cashExpected(),
                d.expectedToBank(),
                d.bankedNet());
    }

    @Override
    @Transactional(readOnly = true)
    public long toleranceMinor() {
        return support.toleranceMinor();
    }

    @Override
    @Transactional(readOnly = true)
    public NotBanked notBanked(UUID branchId, LocalDate from, LocalDate today) {
        List<Day> took = figures.days(branchId, from, today.minusDays(1)).values().stream()
                .filter(d -> !d.historical() && d.cashTakings() > 0)
                .toList();
        List<LocalDate> bankings = repo.bankingDays(branchId, today);
        return new NotBanked(
                figures.cashOnHand(branchId, today),
                bankings.isEmpty() ? null : bankings.getLast(),
                bankings.stream().filter(d -> !d.isBefore(from)).toList(),
                took.size(),
                took.stream()
                        .mapToLong(d -> d.cashTakings() - d.cashSaleVoids())
                        .sum());
    }

    /**
     * The expenses report's own grouping over the whole period, one query however many days are asked, in the currency the
     * expenses report labels them with.
     */
    @Override
    @Transactional(readOnly = true)
    public Spent expenses(UUID branchId, LocalDate from, LocalDate to) {
        long sum = 0;
        for (var g : repo.expenseGroups("category", List.of(branchId), from, to, false)) {
            sum = Math.addExact(sum, g.total());
        }
        return new Spent(sum, support.currency());
    }
}
