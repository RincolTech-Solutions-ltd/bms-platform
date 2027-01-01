package com.rincoltech.bms.retail.cashbook.internal;

import static com.rincoltech.bms.retail.cashbook.internal.CashbookSupport.mayProfit;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.ChangeReasons;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavedDay;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.Savings;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsGroups;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsMonth;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsPage;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsPerson;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsShop;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsSuggestion;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.SavingsYear;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.VoidRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.SavingsRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookSupport.SalespeopleSavings;
import com.rincoltech.bms.retail.reports.DailyProfits;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.ToLongFunction;
import java.util.stream.Collectors;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Daily savings (FR-RET-18 to FR-RET-20; ADR-022 decisions 11 and 12). The day's available amount is
 * its profit less its recorded expenses, never below zero, and no record may save more (ADR-080); with the Owner's basis
 * "before" (issue #1065, ADR-080 decision 7) it is the profit alone. The suggestion is that amount times the Owner's
 * rate (half unless set); each record keeps the rate and basis it was saved under, so a saved day is explained and
 * capped with them. A savings amount is a share of the profit, so every figure
 * that carries it is absent without {@code retail.profit.read}, the audit row carries flags only, and a
 * caller without that permission cannot send an amount at all (no equality oracle). ADR-115 (issue #768): when the owner turns
 * on {@code salespeople_see_savings_amount}, such a caller sees the suggestion and the saved amount and may change the amount
 * within the cap; the profit, the expenses and the cap itself stay hidden, and an amount above the cap is refused in words that
 * do not state it. The profit can still be worked out from the suggestion (ADR-115, Worse).
 */
@Service("retailSavingsService")
class SavingsService {

    static final String PATH = "/api/v1/retail/savings";
    static final String TABLE = "retail_daily_savings";

    private final CashbookRepository repo;
    private final CashbookSupport support;
    private final CashFigures figures;
    private final DailyProfits profits;
    private final RetailBooks books;
    private final Idempotency idempotency;
    private final RetailBranchContext branchContext;
    private final AuditLog audit;

    private final Branches places;

    SavingsService(
            CashbookRepository repo,
            CashbookSupport support,
            CashFigures figures,
            DailyProfits profits,
            RetailBooks books,
            Idempotency idempotency,
            RetailBranchContext branchContext,
            AuditLog audit,
            Branches places) {
        this.places = places;
        this.repo = repo;
        this.support = support;
        this.figures = figures;
        this.profits = profits;
        this.books = books;
        this.idempotency = idempotency;
        this.branchContext = branchContext;
        this.audit = audit;
    }

    /** The day's profit times the rate, rounded half up; zero when the profit is not positive. */
    static long suggested(long profitMinor, long rateBp) {
        if (profitMinor <= 0) {
            return 0;
        }
        return BigDecimal.valueOf(profitMinor)
                .multiply(BigDecimal.valueOf(rateBp))
                .divide(BigDecimal.valueOf(10_000), 0, RoundingMode.HALF_UP)
                .longValueExact();
    }

    /** The day's profit less its expenses, never below zero: the most the day may save (ADR-080). */
    static long available(long profitMinor, long expensesMinor) {
        return available(profitMinor, expensesMinor, false);
    }

    /**
     * The most the day may save, never below zero (ADR-080): the profit less the expenses, or with the Owner's basis
     * "before" (issue #1065, ADR-080 decision 7) the profit alone. The suggestion is a share of the same figure.
     */
    static long available(long profitMinor, long expensesMinor, boolean beforeExpenses) {
        return Math.max(0, beforeExpenses ? profitMinor : profitMinor - expensesMinor);
    }

    /** The suggestion for a day: the rate times its available amount, never more than it (ADR-080 decision 2). */
    static long suggestedWithin(long availableMinor, long rateBp) {
        return Math.min(availableMinor, suggested(availableMinor, rateBp));
    }

    /** The day's figures the suggestion and the cap rest on, with the rate and the basis they were worked out with. */
    private record Day(long profit, long expenses, long available, long suggested, long rate, boolean before) {

        /** The same day under another rate and basis: those a saved record was made with (review of #1066). */
        Day under(long otherRate, boolean otherBefore) {
            long left = SavingsService.available(profit, expenses, otherBefore);
            return new Day(profit, expenses, left, suggestedWithin(left, otherRate), otherRate, otherBefore);
        }
    }

    private Day day(UUID branch, LocalDate on) {
        long profit = profits.profitMinor(branch, on);
        long expenses = repo.activeExpensesMinor(branch, on);
        CashbookSupport.SavingsRule rule = support.savingsRule();
        long rate = rule.rateBp();
        boolean before = rule.beforeExpenses();
        long available = available(profit, expenses, before);
        return new Day(profit, expenses, available, suggestedWithin(available, rate), rate, before);
    }

    /**
     * Who is asking (issue #799, ADR-115): {@code TILL} through the till's routes ({@code retail.savings.record} and the
     * till), {@code SALES_STAFF} through the sales staff routes ({@code retail.sale.create}), which answer only while the
     * owner's setting is on and resolve the branch by the right to sell there. Everything after the branch is the same.
     */
    enum Caller {
        TILL,
        SALES_STAFF
    }

    private UUID resolveBranch(Caller caller, SalespeopleSavings setting, UUID requested) {
        if (caller == Caller.SALES_STAFF) {
            setting.requireOnForSalesStaff();
            return branchContext.resolve(CashbookSupport.SALE_CREATE, requested);
        }
        return branchContext.resolve(CashbookSupport.SAVINGS_RECORD, requested);
    }

    /**
     * The business date of a request; sales staff (issue #799) are held to this business month, the scope the owner gave them,
     * so no earlier day's suggestion (half its profit) reaches them and nothing they save falls outside the records they see.
     */
    private LocalDate businessDate(Caller caller, LocalDate requested, String field) {
        LocalDate today = support.today();
        return businessDate(caller, requested, field, today, today);
    }

    /** As above, the month being that of {@code formToday}: today, or the day savings kept offline were made (issue #1041). */
    private LocalDate businessDate(
            Caller caller, LocalDate requested, String field, LocalDate formToday, LocalDate today) {
        LocalDate date = support.businessDate(requested, field, today);
        if (caller == Caller.SALES_STAFF && date.isBefore(formToday.withDayOfMonth(1))) {
            throw ApiException.validation(List.of(new FieldProblem(
                    field, "outside_this_month", "Savings can be opened and saved for days of this month only.")));
        }
        return date;
    }

    // JUSTIFICATION-A3: issue #957 needs the form's day chosen from the token and that day's closed till
    // checked; no existing code carries either.
    /**
     * The day the form was shown when it differs from the day the save is dated by one midnight (issue #957, ADR-130), proved
     * by the token's mark, read and saved (or made) within the configured grace of that midnight; else null. Online, an
     * undated save (the caller passes only those) whose form was shown yesterday, judged at now; offline, a form of the
     * day before or after the day the entry was made, never a future day, judged at the time made.
     */
    private CashbookSupport.Shown shownDay(
            UUID branch, SavingsRequest r, LocalDate dated, Instant at, LocalDate today) {
        List<LocalDate> days = r.offline() != null && dated.isBefore(today)
                ? List.of(dated.minusDays(1), dated.plusDays(1))
                : List.of(dated.minusDays(1));
        return support.shownOn(branch, r.suggestionToken(), dated, at, days);
    }

    /**
     * The form's day is checked as the entry's own day would be: offline, as an entry made at its last second (or first,
     * for a later day), so the 7 days, a future day and a closed till are judged for it; online, by the business-date rules:
     * never a future day, for sales staff this month or last month within 7 days (as an offline entry), and a closed till
     * (its cash banked) is the owner's (review of #839). A closed period stays the ledger's {@code period_closed}.
     */
    private void requireOpenShownDay(
            Caller caller,
            UUID branch,
            LocalDate day,
            LocalDate dated,
            OfflineEntry offline,
            BusinessClock.Reading now) {
        if (offline != null) {
            Instant at = day.isBefore(dated)
                    ? dated.atStartOfDay(support.zone()).toInstant().minusSeconds(1)
                    : day.atStartOfDay(support.zone()).toInstant();
            support.offlineDay(new OfflineEntry(at, at, null), null, "business_date", branch, now);
            return;
        }
        LocalDate today = now.today();
        support.businessDate(day, "business_date", today);
        if (caller == Caller.SALES_STAFF && day.isBefore(today.withDayOfMonth(1)) && day.isBefore(today.minusDays(7))) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "business_date",
                    "outside_this_month",
                    "Savings can be opened and saved for days of this month only.")));
        }
        if (day.isBefore(today)
                && support.closed(branch, day)
                && !CurrentPrincipal.require().may(OfflineEntry.BACKDATE, branch)) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "business_date", "day_closed", "That day's till is closed. Ask the owner to enter it.")));
        }
    }

    @Transactional(readOnly = true)
    SavingsSuggestion suggestion(UUID branchId, LocalDate date) {
        return suggestion(Caller.TILL, branchId, date);
    }

    @Transactional(readOnly = true)
    SavingsSuggestion suggestion(Caller caller, UUID branchId, LocalDate date) {
        // Issue #957: one clock reading, so the mark's minute and day can never straddle midnight.
        Instant readAt = support.now();
        // ADR-115: with the owner's setting on, the suggestion shows without profit read; the profit, the expenses and
        // the
        // cap never do, and the day's saved amount only as amountShown allows.
        SalespeopleSavings setting = support.salespeopleSavings();
        UUID branch = resolveBranch(caller, setting, branchId);
        LocalDate on = businessDate(caller, date, "date");
        Day d = day(branch, on);
        boolean gate = mayProfit(branch);
        boolean sees = gate || setting.on();
        UUID existing = repo.activeSavings(branch, on).orElse(null);
        SavingsRow saved =
                existing == null ? null : repo.savings(existing, false).orElse(null);
        Long existingAmount = saved != null && amountShown(saved, setting) ? saved.amountMinor() : null;
        // Review of #1066: a saved day is explained and capped with the share and basis it was saved under, so a later
        // change of the Owner's settings never changes it; the token stays the current suggestion's.
        Day shown = saved == null ? d : d.under(saved.rateBp(), saved.beforeExpenses());
        return new SavingsSuggestion(
                branch,
                on,
                figures.day(branch, on).totalSold(),
                support.issuedToken(branch, on, d.suggested(), on.equals(support.dayOf(readAt)) ? readAt : null),
                // Issue #799 (the owner's request): once the day is saved, its suggestion is no longer sent to anyone;
                // the
                // screen shows only what was saved.
                sees && existing == null ? d.suggested() : null,
                gate ? shown.profit() : null,
                gate ? shown.expenses() : null,
                gate ? shown.available() : null,
                existing,
                existingAmount,
                sees && existing == null && mayChangeAmount(branch, on, setting),
                gate ? (int) shown.rate() : null,
                gate ? (shown.before() ? "before" : "after") : null);
    }

    /**
     * ADR-115: the same rule for every caller, so no one gets more by holding less. Changing the suggestion before the day is
     * saved needs only {@code retail.savings.record} while the owner's setting is on; replacing a saved amount (the day has a
     * voided record) and any change while the setting is off need {@code retail.savings.overwrite}.
     */
    private boolean mayChangeAmount(UUID branch, LocalDate date, SalespeopleSavings setting) {
        return CurrentPrincipal.require().may(CashbookSupport.SAVINGS_OVERWRITE, branch)
                || (setting.on() && !repo.voidedSavingsExist(branch, date));
    }

    @Transactional
    Outcome<Savings> create(String key, SavingsRequest r) {
        return create(Caller.TILL, key, r);
    }

    @Transactional
    Outcome<Savings> create(Caller caller, String key, SavingsRequest r) {
        String path = caller == Caller.SALES_STAFF ? SALES_STAFF_PATH : PATH;
        // ADR-115: the owner let salespeople see and change the amount; they still never see the profit or expenses.
        // Read
        // once, and for sales staff checked before the replay, so a key replayed after the switch was turned off is
        // refused.
        SalespeopleSavings setting = support.salespeopleSavings();
        if (caller == Caller.SALES_STAFF) {
            setting.requireOnForSalesStaff();
        }
        // The key covers the request without its offline block (ADR-067 decision 13).
        return idempotency.onceForGood(
                key,
                "POST",
                path,
                r.forKey(),
                Savings.class,
                Kept.record(Savings::id, id -> view(repo.savings(id, false).orElseThrow(), setting)),
                () -> record(caller, setting, r));
    }

    /** The sales staff routes (issue #799). */
    static final String SALES_STAFF_PATH = PATH + "/sales-staff";

    private Savings record(Caller caller, SalespeopleSavings setting, SavingsRequest r) {
        UUID branch = resolveBranch(caller, setting, r.branchId());
        branchContext.requireSells(branch, "branch_id");
        // Savings kept on the phone offline are dated by the phone (ADR-067 decision 13): the day they were made,
        // judged as
        // an offline sale is, never a closed day but for the owner, and within the 7 days a day of last month too
        // (review
        // of #839: made on the 31st, sent on the 1st). Otherwise the sales staff save days of this month only.
        // Issue #957 (ADR-130): savings are for the day their form was shown. A form shown before midnight and
        // saved (or made offline) after it, or the other way round by a phone clock within its skew, is saved for
        // the form's day, which the token's mark proves, so the suggestion and the save share one business day.
        // Offline the form's day is chosen first (only the phone clock's skew checked), so the day used, not the
        // day made, is the one judged (review of #958).
        // Issue #1041: an earlier day the person chose in the form travels with savings kept offline: not dated by the
        // phone, it is judged as online (ADR-137) below, counted back from the day they were made.
        // The lock of the day first (ADR-080 decision 3: the cap reads the day's expenses under it), and only then the
        // clock, once for the whole save (issue #1637): savings that waited past midnight are saved for the new day, or
        // for the day of their form within its grace.
        support.possibleDays(r.businessDate(), r.offline(), true).forEach(day -> repo.lockBranchDay(branch, day));
        BusinessClock.Reading now = support.read();
        LocalDate today = now.today();
        LocalDate chosenFrom = r.offline() != null && r.businessDate() != null
                ? support.chosenBefore(r.offline(), r.businessDate(), branch, now)
                : null;
        OfflineEntry phoneDated = chosenFrom != null ? null : r.offline();
        Instant made = phoneDated != null ? phoneDated.madeAt(now.at()) : null;
        LocalDate madeOn = made != null ? support.dayOf(made) : null;
        CashbookSupport.Shown shown = phoneDated != null
                ? shownDay(branch, r, madeOn, made, today)
                : r.businessDate() == null ? shownDay(branch, r, today, now.at(), today) : null;
        LocalDate dated = shown != null
                ? (phoneDated != null ? madeOn : today)
                : phoneDated != null
                        ? support.offlineDay(phoneDated, r.businessDate(), "business_date", branch, now)
                        // A chosen day is held to the month of the day the savings were made, the month the form
                        // offered.
                        : businessDate(
                                caller,
                                r.businessDate(),
                                "business_date",
                                chosenFrom != null ? chosenFrom : today,
                                today);
        LocalDate date = shown != null ? shown.day() : dated;
        if (shown != null) {
            requireOpenShownDay(caller, branch, date, dated, phoneDated, now);
        }
        // ADR-120: an earlier day is the owner's, with a reason, on the till's route and on the sales staff's alike;
        // not for savings the phone dated, nor for a form shown on its own day.
        EntryDates.Backdate backdate = phoneDated != null || shown != null
                ? null
                : chosenFrom != null
                        ? support.chosenOffline(
                                        date,
                                        chosenFrom,
                                        "business_date",
                                        r.dateReason(),
                                        branch,
                                        r.offline(),
                                        () -> repo.firstLiveDay(branch),
                                        now)
                                .backdate()
                        : support.recentEntryDate(
                                        date,
                                        "business_date",
                                        r.dateReason(),
                                        branch,
                                        null,
                                        () -> repo.firstLiveDay(branch),
                                        now)
                                .backdate();
        boolean profit = mayProfit(branch);
        boolean salesperson = !profit && setting.on();
        if (r.suggestionToken() == null || r.suggestionToken().isBlank()) {
            throw ApiException.rule(
                    "suggestion_token_required", "Read the suggestion first and send its token back with the record.");
        }
        if (!profit && !salesperson && (r.amountMinor() != null || r.overwriteReason() != null)) {
            // The same answer for every value: an accepted-or-refused amount would be an equality
            // oracle for half the day's profit.
            throw new ApiException(
                    HttpStatus.UNPROCESSABLE_CONTENT,
                    "amount_requires_profit_access",
                    "Amount not allowed",
                    "Only the default can be recorded without profit access.",
                    List.of(new FieldProblem(
                            "amount_minor",
                            "amount_requires_profit_access",
                            "Only the default can be recorded without profit access.")));
        }
        Day d = day(branch, date);
        long suggested = d.suggested();
        if (!support.tokenMatches(branch, date, suggested, r.suggestionToken())) {
            Map<String, Object> extra = new LinkedHashMap<>();
            extra.put(
                    "suggestion_token",
                    support.issuedToken(
                            branch,
                            date,
                            suggested,
                            // A form's day proved by its mark gets an unmarked token (the Lead on #958): the mark
                            // is never reissued, so a retry after a real change is a save of the day it is sent.
                            shown == null && date.equals(today) ? now.at() : null));
            // Issue #799: never for a day already saved; the 409 savings_exists that follows a fresh read says why.
            if ((profit || salesperson) && repo.activeSavings(branch, date).isEmpty()) {
                extra.put("suggested_minor", suggested);
            }
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "suggestion_changed",
                    "Suggestion changed",
                    "The day's figures changed since this form was shown. Check the suggestion and save again.",
                    List.of(),
                    extra);
        }
        boolean typed = r.amountMinor() != null;
        long amount = typed ? r.amountMinor() : suggested;
        boolean overwritten = typed && amount != suggested;
        String reason = null;
        Principal principal = CurrentPrincipal.require();
        if (overwritten) {
            if (!mayChangeAmount(branch, date, setting)) {
                throw new ApiException(
                        HttpStatus.FORBIDDEN,
                        "permission_denied",
                        "Permission denied",
                        "You do not have permission to change the suggested savings amount.");
            }
            // Optional since #538: a short pick or nothing at all; with the Owner's require_change_reasons off, nothing
            // keeps "Savings amount changed" so the change still groups (ADR-148).
            reason = support.reasons().keep(r.overwriteReason(), 1, ChangeReasons.Fixed.SAVINGS_CHANGED);
        }
        if (repo.activeSavings(branch, date).isPresent()) {
            throw savingsExist();
        }
        // ADR-115: the cap is judged last, after the permission and existing-record checks, so a request refused for
        // another reason never says whether its amount was above the cap.
        if (amount > d.available()) {
            throw aboveAvailable(d, date, profit, today);
        }
        UUID id = UUID.randomUUID();
        UUID by = principal.userId();
        long sold = figures.day(branch, date).totalSold();
        UUID entry = books.post(CashPostings.savings(branch, date, id, amount))
                .map(PostedEntry::entryId)
                .orElse(null);
        try {
            repo.insertSavings(
                    id,
                    branch,
                    date,
                    amount,
                    support.currency(),
                    suggested,
                    overwritten,
                    reason,
                    sold,
                    now.at(),
                    by,
                    entry,
                    d.rate(),
                    d.before() ? "before" : "after");
        } catch (DuplicateKeyException e) {
            // A simultaneous create won the partial unique index between the check and this insert.
            throw savingsExist();
        }
        // Flags only: an amount equal to the default would hand the profit to any reader of the audit log.
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("business_date", date.toString());
        after.put("overwritten", overwritten);
        after.put("default_applied", !typed);
        if (reason != null) {
            after.put("reason", reason);
        }
        if (setting.on()) {
            // ADR-115: the record was made under the owner's setting; the actor is on the audit row itself.
            after.put("salespeople_setting", true);
        }
        if (shown != null) {
            // Issue #957: dated by the day its form was shown, not by the clock at the save.
            after.put("dated_by_form", true);
        }
        audit.record(AuditLog.Entry.created("retail.savings.created", "retail.savings", id, branch, after));
        support.entryDates().audit(backdate, "retail.savings", id, branch);
        support.entryDates().auditOffline(r.offline(), date, "retail.savings", id, branch, today);
        return view(repo.savings(id, false).orElseThrow(), setting);
    }

    /**
     * A typed amount above the day's available amount (ADR-080). A caller with profit read is told the cap, the profit
     * and the expenses; a salesperson typing under the owner's setting (ADR-115) is told none of them, only that the amount
     * is too large, so the words never state the cap.
     */
    private ApiException aboveAvailable(Day d, LocalDate date, boolean profit, LocalDate businessToday) {
        boolean today = date.equals(businessToday);
        // Issue #1065: with the basis "before" the cap is the profit alone, said as such.
        String limit = d.before()
                ? " (the day's profit before expenses)."
                : " (profit " + money(d.profit()) + " minus expenses " + money(d.expenses()) + ").";
        String detail = profit
                ? "You can save at most " + money(d.available()) + " " + (today ? "today" : "for " + date.format(DAY))
                        + limit
                : "That amount is more than this shop can save " + (today ? "today" : "on " + date.format(DAY))
                        + ". Enter a smaller amount.";
        Map<String, Object> extra = new LinkedHashMap<>();
        if (profit) {
            extra.put("available_minor", d.available());
            extra.put("daily_profit_minor", d.profit());
            extra.put("day_expenses_minor", d.expenses());
        }
        return new ApiException(
                HttpStatus.UNPROCESSABLE_CONTENT,
                "savings_above_available",
                "More than the day allows",
                detail,
                List.of(new FieldProblem("amount_minor", "savings_above_available", detail)),
                extra);
    }

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);

    /** An amount as people write it (CashbookSupport#money, shared with the expense refusals of issue #1134). */
    private String money(long minor) {
        return support.money(minor);
    }

    private static ApiException savingsExist() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "savings_exists",
                "Savings exist",
                "Savings are already recorded for this shop and day. Void that record to enter another.");
    }

    @Transactional(readOnly = true)
    SavingsPage list(
            List<UUID> branchIds, LocalDate from, LocalDate to, boolean includeVoided, Integer limit, String cursor) {
        return list(Caller.TILL, branchIds, from, to, includeVoided, limit, cursor);
    }

    /**
     * The savings records. Through the sales staff routes (issue #799) only while the owner's setting is on, only at the
     * branches where the caller may sell; every month's since issue #827, as the owner's old app did.
     */
    @Transactional(readOnly = true)
    SavingsPage list(
            Caller caller,
            List<UUID> branchIds,
            LocalDate from,
            LocalDate to,
            boolean includeVoided,
            Integer limit,
            String cursor) {
        SalespeopleSavings setting = support.salespeopleSavings();
        List<UUID> filter = caller == Caller.SALES_STAFF
                ? salesStaffBranches(setting, branchIds)
                : CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        int size = support.limit(limit);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<SavingsRow> rows = repo.savingsPage(
                filter,
                from,
                to,
                includeVoided,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<SavingsRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        items.getLast().createdAt() + "|" + items.getLast().id())
                : null;
        return new SavingsPage(items.stream().map(x -> view(x, setting)).toList(), next);
    }

    /**
     * The branches a sales staff read covers (issue #799): only while the owner's setting is on, and only where the caller
     * may sell; a named branch outside that scope is 404 unknown_branch, as on the suggestion and the save (FR-RET-18).
     */
    private List<UUID> salesStaffBranches(SalespeopleSavings setting, List<UUID> branchIds) {
        setting.requireOnForSalesStaff();
        if (branchIds != null) {
            branchIds.forEach(b -> branchContext.resolve(CashbookSupport.SALE_CREATE, b));
        }
        return CurrentPrincipal.require().branchFilter(CashbookSupport.SALE_CREATE, branchIds);
    }

    // JUSTIFICATION-A3: issue #827's grouped view with a total at four levels is new behaviour; no existing code groups
    // savings.
    /**
     * Issue #827, as the owner's old app did: every active savings record of the branches where the caller may sell, grouped
     * by shop, year, month and the person who saved, with the sum of the amount saved at each level. Amounts saved only.
     */
    @Transactional(readOnly = true)
    SavingsGroups groups(List<UUID> branchIds, LocalDate from, LocalDate to) {
        List<UUID> filter = salesStaffBranches(support.salespeopleSavings(), branchIds);
        // Rows come newest day first, so years and months keep that order.
        List<SavingsShop> shops = group(repo.activeSavings(filter, from, to), SavingsRow::branchId).entrySet().stream()
                .map(s -> {
                    List<SavingsYear> years = group(
                                    s.getValue(), r -> r.businessDate().getYear())
                            .entrySet()
                            .stream()
                            .map(y -> {
                                List<SavingsMonth> months =
                                        group(
                                                        y.getValue(),
                                                        r -> r.businessDate().getMonthValue())
                                                .entrySet()
                                                .stream()
                                                .map(m -> {
                                                    List<SavingsPerson> people =
                                                            group(m.getValue(), SavingsService::personKey)
                                                                    .values()
                                                                    .stream()
                                                                    .map(SavingsService::person)
                                                                    .sorted(Comparator.comparing(
                                                                            SavingsPerson::name,
                                                                            Comparator.nullsLast(
                                                                                    Comparator.naturalOrder())))
                                                                    .toList();
                                                    return new SavingsMonth(
                                                            m.getKey(), sum(people, SavingsPerson::totalMinor), people);
                                                })
                                                .toList();
                                return new SavingsYear(y.getKey(), sum(months, SavingsMonth::totalMinor), months);
                            })
                            .toList();
                    return new SavingsShop(s.getKey(), sum(years, SavingsYear::totalMinor), years);
                })
                .toList();
        return new SavingsGroups(sum(shops, SavingsShop::totalMinor), shops, places.cover(filter));
    }

    private static <K> Map<K, List<SavingsRow>> group(List<SavingsRow> rows, Function<SavingsRow, K> key) {
        return rows.stream().collect(Collectors.groupingBy(key, LinkedHashMap::new, Collectors.toList()));
    }

    private static <T> long sum(List<T> items, ToLongFunction<T> total) {
        return items.stream().mapToLong(total).sum();
    }

    /** A record brought in from an earlier system may have no person: those group together. */
    private static UUID personKey(SavingsRow r) {
        return r.by() == null ? new UUID(0, 0) : r.by();
    }

    /** The name is the user's current one (joined from {@code users}), so every row of the group carries the same. */
    private static SavingsPerson person(List<SavingsRow> rows) {
        SavingsRow first = rows.getFirst();
        return new SavingsPerson(
                first.by(),
                first.byName(),
                sum(rows, SavingsRow::amountMinor),
                rows.stream()
                        .map(r -> new SavedDay(r.id(), r.businessDate(), r.amountMinor()))
                        .toList());
    }

    /**
     * Whether the caller sees a record's amount and overwrite flag (ADR-115). Profit read sees every amount. Without it, only
     * while the owner's setting is on, and then every record of any month, whenever it was made, to a caller who may record
     * savings or sell at its branch (issue #827, as the owner's old app did; it replaces the this-month rule of #799 and the
     * made-while-on rule of #768). A reader of the cash book alone keeps the amount hidden.
     */
    static boolean amountShown(SavingsRow r, SalespeopleSavings setting) {
        return amountShown(r.branchId(), setting);
    }

    /** As above for every record of a branch, whatever its day: the steps of Savings (issue #1868). */
    static boolean amountShown(UUID branchId, SalespeopleSavings setting) {
        if (mayProfit(branchId)) {
            return true;
        }
        if (!setting.on()) {
            return false;
        }
        Principal principal = CurrentPrincipal.require();
        return principal.may(CashbookSupport.SAVINGS_RECORD, branchId)
                || principal.may(CashbookSupport.SALE_CREATE, branchId);
    }

    /** A savings row as the caller may see it: the suggestion needs profit read; the amount follows {@link #amountShown}. */
    Savings view(SavingsRow r, SalespeopleSavings setting) {
        boolean profit = mayProfit(r.branchId());
        boolean amount = amountShown(r, setting);
        return new Savings(
                r.id(),
                r.branchId(),
                r.businessDate(),
                r.currency(),
                amount ? r.amountMinor() : null,
                // Issue #799: an active record is a saved day, whose suggestion is sent to no one, the Owner included;
                // a
                // voided record no longer saves its day and keeps it for profit read.
                profit && r.voided().voided() ? r.suggestedMinor() : null,
                amount ? r.overwritten() : null,
                r.totalSoldMinor(),
                r.by(),
                r.byName(),
                r.createdAt(),
                r.voided().voided(),
                r.voided().at(),
                r.voided().reason(),
                r.historical(),
                support.voidLandsOn(
                        r.branchId(), r.businessDate(), true, r.voided().voided(), r.historical()));
    }

    @Transactional
    Outcome<Savings> voidSavings(String key, UUID id, VoidRequest r) {
        return idempotency.once(key, "POST", PATH + "/" + id + "/void", r, Savings.class, () -> doVoid(id, r));
    }

    private Savings doVoid(UUID id, VoidRequest r) {
        Principal principal = CurrentPrincipal.require();
        SavingsRow row = repo.savings(id, true)
                .filter(x -> principal.may(CashbookSupport.VOID, x.branchId()))
                .orElseThrow(ApiException::notFound);
        if (row.voided().voided()) {
            throw CashbookSupport.alreadyVoided();
        }
        if (row.historical()) {
            throw CashbookSupport.historicalRecord();
        }
        String reason = support.reason(r);
        // The same branch-day lock as the savings and expense creates of that day (ADR-080 decision 3, ADR-166), then
        // the savings' own lock (the expense path's order). Issue #1134 (ADR-167 decision 10): savings already spent on
        // an expense cannot be taken back, so a void that would leave the reserve below zero on any day from the one
        // its reversal is dated to today is refused (issue #1138).
        repo.lockBranchDay(row.branchId(), row.businessDate());
        repo.lockSource(CashPostings.PaidFrom.SAVINGS.value(), row.branchId());
        // After the locks: a void that waited past midnight is one of the new day (issue #1637).
        Instant at = support.now();
        if (figures.voidWouldOverdraw(
                CashPostings.PaidFrom.SAVINGS,
                row.branchId(),
                support.voidDate(row.branchId(), row.businessDate(), at, true),
                support.dayOf(at),
                row.amountMinor())) {
            throw ApiException.rule(
                    "savings_spent",
                    "Part of these savings was already spent on an expense paid from savings. Void that expense first,"
                            + " then void these savings.");
        }
        LocalDate reversedOn = support.reverseVoid(
                row.journalEntryId(),
                row.branchId(),
                row.businessDate(),
                true,
                at,
                CashPostings.ref("Void savings", id),
                CashPostings.voidKey(CashPostings.SAVINGS, id));
        repo.markVoided(TABLE, id, principal.userId(), reason, at);
        audit.record(new AuditLog.Entry(
                "retail.savings.voided",
                "retail.savings",
                id,
                row.branchId(),
                Map.of("business_date", row.businessDate().toString()),
                CashbookSupport.voidAudit(reason, reversedOn)));
        return view(repo.savings(id, false).orElseThrow(), support.salespeopleSavings());
    }
}
