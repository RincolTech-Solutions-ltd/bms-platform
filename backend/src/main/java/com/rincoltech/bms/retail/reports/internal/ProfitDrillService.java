package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.ExpenseCategory;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Figures;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Period;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Report;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillApi.Statement;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillRepository.CategoryAmount;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillRepository.Group;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillRepository.SalesCost;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The profit drill of Business evaluation (issue #1255, ADR-194): the profit made so far by year, month, week or day, with
 * no limit on the range (All is every year), gross and net, and the statement of the whole range. Net profit is gross profit
 * less own use and damage at cost, bad debts written off and expenses. A credit sale counts on the day it is sold, as on the
 * cards; what buyers still owe on the range's credit sales is said beside the statement, never taken off it.
 */
@Service
class ProfitDrillService {

    /** Every year: the drill's All has no first day. */
    static final LocalDate EARLIEST = LocalDate.of(1900, 1, 1);

    static final int TOP_CATEGORIES = 5;

    private final ProfitDrillRepository repo;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    ProfitDrillService(ProfitDrillRepository repo, CurrentTenant tenant, BusinessClock clock) {
        this.repo = repo;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    Report drill(List<UUID> branchIds, String groupParam, LocalDate from, LocalDate to) {
        // Every figure is profit or cost: the scope is that of retail.profit.read (ADR-017).
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PROFIT_READ, branchIds);
        Group group = group(groupParam);
        LocalDate end = to == null ? clock.today(tenant.profile().timezone()) : to;
        LocalDate start = from == null ? EARLIEST : from;
        if (start.isAfter(end)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("from", "invalid", "from must be on or before to.")));
        }
        return drillOf(filter, group, from, start, end);
    }

    /**
     * The drill of the branches in {@code filter} (null for every branch), read with no principal: the Export's job runs it
     * with the scope frozen at the request (issue #1243 slice 2). {@code from} is as asked, null for every year.
     */
    Report drillOf(List<UUID> filter, Group group, LocalDate from, LocalDate start, LocalDate end) {
        Map<LocalDate, SalesCost> sales = repo.sales(group, filter, start, end);
        Map<LocalDate, Long> ownUse = repo.ownUse(group, filter, start, end);
        Map<LocalDate, Long> badDebts = repo.badDebts(group, filter, start, end);
        Map<LocalDate, Long> expenses = repo.expenses(group, filter, start, end);

        TreeSet<LocalDate> keys = new TreeSet<>();
        keys.addAll(sales.keySet());
        keys.addAll(ownUse.keySet());
        keys.addAll(badDebts.keySet());
        keys.addAll(expenses.keySet());

        List<Period> periods = new ArrayList<>();
        long[] all = new long[5]; // sales, cost, own use, bad debts, expenses
        for (LocalDate key : keys) {
            SalesCost sc = sales.getOrDefault(key, new SalesCost(0, 0));
            long[] row = {
                sc.sales(),
                sc.cost(),
                ownUse.getOrDefault(key, 0L),
                badDebts.getOrDefault(key, 0L),
                expenses.getOrDefault(key, 0L)
            };
            for (int i = 0; i < all.length; i++) {
                all[i] = Math.addExact(all[i], row[i]);
            }
            LocalDate first = key.isBefore(start) ? start : key;
            LocalDate last = lastDay(group, key);
            periods.add(new Period(first, last.isAfter(end) ? end : last, figures(row)));
        }

        List<CategoryAmount> categories = repo.expenseCategories(filter, start, end);
        List<ExpenseCategory> top = categories.stream()
                .limit(TOP_CATEGORIES)
                .map(c -> new ExpenseCategory(c.category(), c.amount()))
                .toList();
        long others = categories.stream()
                .skip(TOP_CATEGORIES)
                .mapToLong(CategoryAmount::amount)
                .sum();
        Statement statement = new Statement(figures(all), top, others, repo.stillOwed(filter, start, end));
        return new Report(group.word, from, end, tenant.profile().currency(), periods, statement);
    }

    static Group group(String param) {
        if (param == null || param.isBlank()) {
            return Group.YEAR;
        }
        for (Group g : Group.values()) {
            if (g.word.equals(param.toLowerCase(Locale.ROOT))) {
                return g;
            }
        }
        throw ApiException.validation(
                List.of(new FieldProblem("group", "invalid", "group is year, month, week or day.")));
    }

    /** The last day of the period that starts on {@code first} (a week from its Monday). */
    static LocalDate lastDay(Group group, LocalDate first) {
        return switch (group) {
            case YEAR -> first.withDayOfYear(first.lengthOfYear());
            case MONTH -> first.withDayOfMonth(first.lengthOfMonth());
            case WEEK -> first.plusDays(6);
            case DAY -> first;
        };
    }

    /** Sales, cost, own use, bad debts and expenses as the figures of a period. */
    static Figures figures(long[] f) {
        long gross = Math.subtractExact(f[0], f[1]);
        long net = Math.subtractExact(gross, Math.addExact(Math.addExact(f[2], f[3]), f[4]));
        return new Figures(
                f[0],
                f[1],
                gross,
                f[2],
                f[3],
                f[4],
                net,
                AnalyticsSupport.marginBp(gross, f[0]),
                AnalyticsSupport.marginBp(net, f[0]));
    }
}
