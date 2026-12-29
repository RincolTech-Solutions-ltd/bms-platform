package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.ledger.LedgerPosting;
import com.rincoltech.bms.core.tenancy.ChangeReasons;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.BusinessClock.Reading;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.VoidRequest;
import com.rincoltech.bms.retail.stock.ClosedTills;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import com.rincoltech.bms.retail.stock.RetailBooks;
import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.SortedSet;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * What every cash book service shares: the permission names, the business date rules, the profit
 * gate of ADR-022 decision 13, the tenant settings of the cash book and the savings suggestion
 * token. No permission is checked here except the profit gate's question.
 */
@Component
class CashbookSupport implements ClosedTills {

    static final String READ = "retail.cashbook.read";
    static final String SAVINGS_RECORD = "retail.savings.record";
    static final String SAVINGS_OVERWRITE = "retail.savings.overwrite";
    /** ADR-115, issue #799: with the owner's savings switch on, a caller who may sell at a branch may record its savings. */
    static final String SALE_CREATE = "retail.sale.create";

    static final String BANKING_RECORD = "retail.banking.record";
    static final String EXPENSE_RECORD = "retail.expense.record";
    static final String EXPENSE_MANAGE = "retail.expense.manage";
    static final String WITHDRAWAL_RECORD = "retail.withdrawal.record";
    static final String ADVANCE_CREATE = "retail.advance.create";
    static final String ADVANCE_REPAY = "retail.advance.repay";
    static final String VOID = "retail.cashbook.void";
    static final String PROFIT_READ = "retail.profit.read";
    /** ADR-055 (the owner's decision of 21 October 2026): closing the till and doing the banking, given per person. */
    static final String TILL = "retail.till.close";

    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 200;
    static final int DEFAULT_REPORT_DAYS = 30;
    static final int MAX_REPORT_DAYS = 366;

    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final JdbcClient jdbc;
    private final EntryDates entryDates;
    private final ChangeReasons reasons;
    private final LedgerPosting ledger;
    private final RetailBooks books;
    private final TransactionTemplate savepoint;
    private final byte[] tokenKey;
    private final Duration shownGrace;

    CashbookSupport(
            CurrentTenant tenant,
            BusinessClock clock,
            JdbcClient jdbc,
            EntryDates entryDates,
            @Value("${bms.auth.data-key:}") String dataKey,
            @Value("${bms.retail.savings.shown-grace:PT30M}") Duration shownGrace,
            ChangeReasons reasons,
            LedgerPosting ledger,
            RetailBooks books,
            PlatformTransactionManager transactions) {
        this.reasons = reasons;
        this.ledger = ledger;
        this.books = books;
        // A savepoint inside the void's transaction (as StatementService does), so a refused back-dated reversal is
        // undone.
        this.savepoint = new TransactionTemplate(transactions);
        this.savepoint.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
        if (shownGrace.compareTo(Duration.ofMinutes(1)) < 0 || shownGrace.compareTo(Duration.ofMinutes(60)) > 0) {
            throw new IllegalArgumentException("bms.retail.savings.shown-grace must be 1 to 60 minutes (ADR-130)");
        }
        this.shownGrace = shownGrace;
        this.tenant = tenant;
        this.clock = clock;
        this.jdbc = jdbc;
        this.entryDates = entryDates;
        byte[] key;
        if (dataKey == null || dataKey.isBlank()) {
            // The dev and test profiles may leave the data key blank; a token then lives until a restart.
            key = new byte[32];
            new SecureRandom().nextBytes(key);
        } else {
            key = purposeKey(dataKey);
        }
        this.tokenKey = key;
    }

    /** HMAC-SHA256 of a fixed purpose label under the data key: the data key itself never keys the token. */
    private static byte[] purposeKey(String dataKey) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(dataKey.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal("bms.retail.cashbook.savings-suggestion.v1".getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException | InvalidKeyException e) {
            throw new IllegalStateException(e);
        }
    }

    LocalDate today() {
        return clock.today(tenant.profile().timezone());
    }

    /** The business date of an instant in the tenant's zone, so a void and its reversal share one clock reading. */
    LocalDate dayOf(Instant at) {
        return at.atZone(tenant.profile().timezone()).toLocalDate();
    }

    Instant now() {
        return clock.now();
    }

    /** One reading of the clock for a whole save, taken after its locks (issue #1637). */
    Reading read() {
        return clock.read(zone());
    }

    /**
     * Every day a save of this request can be dated, for the locks it takes before it reads the clock (issue #1637). A save
     * with no date is dated today, which may be tomorrow once its locks are held, so both days are locked: a day locked only
     * after a savings or bank lock could wait for a save that waits for that lock. In order, so two saves never wait for each
     * other. {@code requested} is the date the entry would be given: for one kept offline an earlier day the person chose
     * (ADR-137), else null. {@code byForm}: savings, which may be for the day their form was shown (ADR-130), one day off.
     */
    SortedSet<LocalDate> possibleDays(LocalDate requested, OfflineEntry offline, boolean byForm) {
        SortedSet<LocalDate> days = new TreeSet<>();
        if (offline == null && requested != null) {
            days.add(requested);
            return days;
        }
        Reading before = read();
        LocalDate day = offline == null ? before.today() : dayOf(offline.madeAt(before.at()));
        if (requested != null && requested.isBefore(day)) {
            days.add(requested);
            return days;
        }
        days.add(day);
        // Made now: sent online, or by a phone whose clock is ahead of the server's.
        if (offline == null || offline.occurredAt().isAfter(before.at()) || byForm) {
            days.add(day.plusDays(1));
        }
        if (byForm) {
            days.add(day.minusDays(1));
        }
        return days;
    }

    /**
     * The date a cash book void's reversal posts on (issue #1132, ADR-166), as a pure rule: the record's own day {@code day}
     * only when it is before today, its till is not closed (no active banking on it, so a banked day never shows a shortfall
     * it did not have), it is within {@link #RECENT_DAYS} or the caller may back-date at the branch, and its accounting month
     * is open. Otherwise today, the rule of ADR-022 decision 9.
     */
    static LocalDate voidDate(
            LocalDate day,
            LocalDate today,
            BooleanSupplier closed,
            BooleanSupplier mayBackdate,
            Predicate<LocalDate> periodOpen) {
        if (day == null || !day.isBefore(today)) {
            return today;
        }
        if (closed.getAsBoolean()) {
            return today;
        }
        if (day.isBefore(today.minusDays(RECENT_DAYS)) && !mayBackdate.getAsBoolean()) {
            return today;
        }
        return periodOpen.test(day) ? day : today;
    }

    /**
     * {@link #voidDate(LocalDate, LocalDate, BooleanSupplier, BooleanSupplier, Predicate)} for the caller at {@code branch}.
     * {@code drawer} says whether the record moved the till's cash: only then does a banked (closed) day send the reversal to
     * today. An expense paid from savings or the bank, or a repayment by mobile money or bank, never touched the drawer, so the
     * day's banking says nothing about it; the 7-day, back-date and open-month checks still apply (ADR-166 decision 1).
     */
    LocalDate voidDate(UUID branch, LocalDate day, Instant at, boolean drawer) {
        return voidDate(
                day,
                dayOf(at),
                () -> drawer && closed(branch, day),
                () -> CurrentPrincipal.require().may(EntryDates.BACKDATE, branch),
                ledger::periodOpen);
    }

    /**
     * The day a void of this record would correct now, for the caller (the {@code void_lands_on} of a cash book record,
     * issue #1132): null when the record is voided, imported, or the caller may not void it at its branch. {@code drawer} as
     * in {@link #voidDate(UUID, LocalDate, Instant, boolean)}.
     */
    LocalDate voidLandsOn(UUID branch, LocalDate day, boolean drawer, boolean voided, boolean historical) {
        if (voided || historical || !CurrentPrincipal.require().may(VOID, branch)) {
            return null;
        }
        // One list asks the same day and month again for every record of it: each is read once per transaction.
        Map<String, Boolean> seen = landsOnCache();
        return voidDate(
                day,
                dayOf(now()),
                () -> drawer && seen.computeIfAbsent("closed:" + branch + ":" + day, k -> closed(branch, day)),
                () -> CurrentPrincipal.require().may(EntryDates.BACKDATE, branch),
                d -> seen.computeIfAbsent("period:" + YearMonth.from(d), k -> ledger.periodOpen(d)));
    }

    private static final Object LANDS_ON_CACHE = new Object();

    /**
     * The closed-till and period answers already read for {@code void_lands_on} in this transaction (a list request is one
     * read-only transaction), dropped just before it ends; a fresh map outside one. A void never reads it: it decides under the
     * branch-day lock with fresh reads.
     */
    @SuppressWarnings("unchecked")
    private static Map<String, Boolean> landsOnCache() {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            return new HashMap<>();
        }
        Map<String, Boolean> held =
                (Map<String, Boolean>) TransactionSynchronizationManager.getResource(LANDS_ON_CACHE);
        if (held != null) {
            return held;
        }
        Map<String, Boolean> fresh = new HashMap<>();
        TransactionSynchronizationManager.bindResource(LANDS_ON_CACHE, fresh);
        // Let go before the transaction ends (commit or rollback alike), inside it: nothing runs after commit.
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void beforeCompletion() {
                TransactionSynchronizationManager.unbindResourceIfPossible(LANDS_ON_CACHE);
            }
        });
        return fresh;
    }

    /** The after-payload of a {@code retail.*.voided} audit row: the reason, and the date of the reversal when one was posted. */
    static Map<String, Object> voidAudit(String reason, LocalDate reversedOn) {
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("reason", reason);
        if (reversedOn != null) {
            after.put("reversed_on", reversedOn.toString());
        }
        return after;
    }

    /**
     * Posts the reversal of a cash book record's entry for a void (ADR-166) and returns the date it is dated, or null when the
     * record has no entry (an amount of zero). {@code recordDate} is the record's {@code business_date} ({@code paid_on} for a
     * repayment), the one anchor of the rule, the lock and {@code void_lands_on}: it is always the original entry's
     * {@code entry_date}, since every create posts and stores the same date and neither is ever changed (ADR-166 decision 1).
     * {@code drawer} as in {@link #voidDate(UUID, LocalDate, Instant, boolean)}. Run under the branch-day lock of that day. A
     * month closed between the check and the posting ({@code period_closed}) is
     * undone to a savepoint and the reversal is dated today instead.
     */
    LocalDate reverseVoid(
            UUID entryId,
            UUID branch,
            LocalDate recordDate,
            boolean drawer,
            Instant at,
            String reference,
            String idempotencyKey) {
        if (entryId == null) {
            return null;
        }
        LocalDate today = dayOf(at);
        LocalDate on = voidDate(branch, recordDate, at, drawer);
        if (on.equals(today)) {
            books.reverse(entryId, today, reference, idempotencyKey);
            return today;
        }
        try {
            savepoint.executeWithoutResult(s -> books.reverse(entryId, on, reference, idempotencyKey));
            return on;
        } catch (ApiException refused) {
            if (!"period_closed".equals(refused.code())) {
                throw refused;
            }
            books.reverse(entryId, today, reference, idempotencyKey);
            return today;
        }
    }

    ZoneId zone() {
        return tenant.profile().timezone();
    }

    String currency() {
        return tenant.profile().currency();
    }

    /** An amount as people write it: "UGX 4,000"; a currency with cents shows two decimals. */
    String money(long minor) {
        return money(currency(), minor);
    }

    /** {@link #money(long)} in a currency already read, outside a transaction (issue #1146). */
    static String money(String currency, long minor) {
        if ("UGX".equals(currency)) {
            return String.format(java.util.Locale.ROOT, "UGX %,d", minor);
        }
        return String.format(java.util.Locale.ROOT, "%s %,.2f", currency, minor / 100.0);
    }

    /**
     * The date of a new entry that may have been kept on the phone offline (ADR-067 decision 13): offline, the day it was
     * made, judged as an offline sale is, with no backdate of ADR-120 to check, since the person did not choose it (past 7
     * days {@link OfflineEntry} asks for the owner's backdate permission itself); otherwise
     * {@link #entryDate(LocalDate, String, String, UUID, Reading)}.
     */
    Dated entryDate(
            LocalDate requested, String field, String reason, UUID branch, OfflineEntry offline, Reading now) {
        if (offline == null) {
            return entryDate(requested, field, reason, branch, now);
        }
        return new Dated(offlineDay(offline, requested, field, branch, now), null, offline);
    }

    /**
     * The day of a cash book entry kept on the phone offline (ADR-067 decision 13): the day it was made, judged as an offline
     * sale is, and never a closed day for anyone but the owner (review of #839). Retail has no till-close record: "Can close
     * the till and do the banking" closes a day by banking it, so a day before today on which the branch's cash was banked
     * (an active banking record) is closed, and an entry landing on it needs {@code retail.entry.backdate} at the branch.
     */
    LocalDate offlineDay(OfflineEntry offline, LocalDate requested, String field, UUID branch, Reading now) {
        LocalDate day = businessDate(
                OfflineEntry.day(offline, requested, now.at(), zone(), List.of(branch)), field, now.today());
        requireOpen(offline, day, now.today(), List.of(branch));
        return day;
    }

    /** The branch's cash of that day was banked: an active banking record on the day. */
    @Override
    public boolean closed(UUID branch, LocalDate day) {
        return jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM retail_cash_bankings
                                        WHERE branch_id = ? AND business_date = ? AND voided_at IS NULL)
                        """).params(branch, day).query(Boolean.class).single();
    }

    /**
     * When a record happened: for one kept offline, the time it was made, judged (a time sent with it is not used: the phone
     * dated it, review of #839); otherwise {@code at} as sent, or now.
     */
    Instant entryTime(Instant at, OfflineEntry offline, UUID branch, Reading now) {
        if (offline != null) {
            return offline.judged(now.at(), List.of(branch));
        }
        return at == null ? now.at() : at;
    }

    /** The business date of a record: today when absent, never in the future (422 field problem). */
    LocalDate businessDate(LocalDate requested, String field) {
        return businessDate(requested, field, today());
    }

    /** As above for a save that has read the clock already (issue #1637). */
    LocalDate businessDate(LocalDate requested, String field, LocalDate today) {
        LocalDate date = requested == null ? today : requested;
        if (date.isAfter(today)) {
            throw ApiException.validation(
                    List.of(new FieldProblem(field, "future_date", "A date cannot be in the future.")));
        }
        return date;
    }

    /**
     * The date of an entry and, when it is before today, the owner's checked backdate (ADR-120); else none. {@code offline}:
     * the entry was kept on the phone and dated by it (ADR-067 decision 13), audited as such.
     */
    record Dated(LocalDate date, EntryDates.Backdate backdate, OfflineEntry offline) {
        Dated(LocalDate date, EntryDates.Backdate backdate) {
            this(date, backdate, null);
        }
    }

    /**
     * The business date of a new entry (ADR-120): today when absent, never in the future, and before today only from a
     * holder of {@code retail.entry.backdate} at the branch, with a reason.
     */
    Dated entryDate(LocalDate requested, String field, String reason, UUID branch, Reading now) {
        LocalDate date = businessDate(requested, field, now.today());
        return new Dated(date, entryDates.check(date, field, reason, branch, now.today()));
    }

    /** How many days back anyone who records expenses or savings may date an entry (ADR-137), the same 7 days as an entry kept offline. */
    static final int RECENT_DAYS = 7;

    /** The reason kept in the audit row of a recent day entered without one. */
    static final String RECENT_DAY_REASON = "Recent day, no reason asked";

    /**
     * The date of an expense or of savings (ADR-137, issue #1007): today, or a recent day by anyone who records them, so the
     * previous day can be entered the next morning. A holder of {@code retail.entry.backdate} keeps ADR-120's rule for every
     * earlier day (a reason is asked, no limit). Anyone else may choose a day up to {@link #RECENT_DAYS} back, with no reason
     * asked, and is refused (nothing written) for a day older than that (403 {@code date_not_today}), a day before the branch's
     * first live day (422 {@code before_first_live_day}) and a day whose cash was banked (422 {@code day_closed}).
     * {@code firstLive} is read only when needed.
     *
     * <p>Kept on the phone offline (ADR-067 decision 13), the entry is dated the day it was made, unless the person chose an
     * earlier day in the form (issue #1041): then that day is judged by the same rules, counted back from the day the entry
     * was made (the form's today when it was saved), and audited both as a recent day and as kept offline.
     */
    Dated recentEntryDate(
            LocalDate requested,
            String field,
            String reason,
            UUID branch,
            OfflineEntry offline,
            java.util.function.Supplier<LocalDate> firstLive,
            Reading now) {
        if (offline == null) {
            return recentDay(
                    businessDate(requested, field, now.today()), now.today(), field, reason, branch, firstLive, now);
        }
        LocalDate made = chosenBefore(offline, requested, branch, now);
        if (made == null) {
            return entryDate(requested, field, reason, branch, offline, now);
        }
        return chosenOffline(requested, made, field, reason, branch, offline, firstLive, now);
    }

    /**
     * Issue #1041: an entry kept offline dated by the earlier day its maker chose, {@code made} being the day it was made (from
     * {@link #chosenBefore}), judged by ADR-137's rule with that day as the form's today.
     */
    Dated chosenOffline(
            LocalDate requested,
            LocalDate made,
            String field,
            String reason,
            UUID branch,
            OfflineEntry offline,
            java.util.function.Supplier<LocalDate> firstLive,
            Reading now) {
        Dated chosen = recentDay(
                businessDate(requested, field, now.today()), made, field, reason, branch, firstLive, now);
        return new Dated(chosen.date(), chosen.backdate(), offline);
    }

    /**
     * Issue #1041: the day an entry kept offline was made when the person chose an earlier day in its form, else null (no day
     * chosen, or none before the day it was made, which the phone's day then dates). The phone clock and the age of the entry
     * are judged first, as for any entry kept offline.
     */
    LocalDate chosenBefore(OfflineEntry offline, LocalDate requested, UUID branch, Reading now) {
        LocalDate made = dayOf(offline.judged(now.at(), List.of(branch)));
        return requested != null && requested.isBefore(made) ? made : null;
    }

    /**
     * ADR-137's rule for {@code date}, the form's today being {@code formToday}: today online, the day made offline. The caller
     * holds the day's lock (the one banking, expenses and savings share), so every read below sees a banking saved at the same
     * moment and a banking waits for this entry's transaction.
     */
    private Dated recentDay(
            LocalDate date,
            LocalDate formToday,
            String field,
            String reason,
            UUID branch,
            java.util.function.Supplier<LocalDate> firstLive,
            Reading now) {
        LocalDate today = now.today();
        if (!date.isBefore(formToday) || CurrentPrincipal.require().may(EntryDates.BACKDATE, branch)) {
            return new Dated(date, entryDates.check(date, field, reason, branch, today));
        }
        String older = "You can enter the last " + RECENT_DAYS + " days. An older day is the owner's to enter.";
        if (date.isBefore(formToday.minusDays(RECENT_DAYS))) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "date_not_today",
                    "Date not allowed",
                    older,
                    List.of(new FieldProblem(field, "date_not_today", older)));
        }
        String typed = reason == null ? "" : reason.trim();
        if (typed.length() > EntryDates.MAX_REASON) {
            throw ApiException.validation(List.of(new FieldProblem(
                    EntryDates.REASON_FIELD, "reason_too_long", "A reason is at most 300 characters.")));
        }
        LocalDate live = firstLive.get();
        if (live != null && date.isBefore(live)) {
            throw ApiException.validation(List.of(new FieldProblem(
                    field, "before_first_live_day", "That day is before this shop's first day in the app.")));
        }
        if (closed(branch, date)) {
            throw ApiException.validation(List.of(
                    new FieldProblem(field, "day_closed", "That day's till is closed. Ask the owner to enter it.")));
        }
        return new Dated(date, new EntryDates.Backdate(date, today, typed.isEmpty() ? RECENT_DAY_REASON : typed));
    }

    /**
     * ADR-120: the time of a banking or a withdrawal is part of its date. A time on an earlier day is gated like the date,
     * and audited when the business date itself is today (review of #831), so either earlier day leaves its audit row.
     */
    Dated withTime(Dated dated, Instant at, String field, String reason, UUID branch, Reading now) {
        EntryDates.Backdate time = entryDates.check(dayOf(at), field, reason, branch, now.today());
        return dated.backdate() != null || time == null ? dated : new Dated(dated.date(), time);
    }

    /** The {@code retail.entry.backdated} audit row of an entry dated before today; nothing otherwise. */
    void auditBackdate(Dated dated, String entityType, UUID id, UUID branch, Reading now) {
        entryDates.audit(dated.backdate(), entityType, id, branch);
        entryDates.auditOffline(dated.offline(), dated.date(), entityType, id, branch, now.today());
    }

    EntryDates entryDates() {
        return entryDates;
    }

    /** The first and last day of a report: the last 30 days by default, at most 366. */
    LocalDate[] range(LocalDate from, LocalDate to) {
        LocalDate end = to == null ? today() : to;
        LocalDate start = from == null ? end.minusDays(DEFAULT_REPORT_DAYS - 1L) : from;
        if (start.isAfter(end)) {
            throw ApiException.validation(List.of(new FieldProblem("from", "invalid", "from is after to.")));
        }
        if (start.plusDays(MAX_REPORT_DAYS).isBefore(end)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("from", "range_too_long", "Ask for at most 366 days at a time.")));
        }
        return new LocalDate[] {start, end};
    }

    int limit(Integer requested) {
        return requested == null ? DEFAULT_LIMIT : Math.clamp(requested, 1, MAX_LIMIT);
    }

    /** True when the caller holds {@code retail.profit.read} in the branch (ADR-017). */
    static boolean mayProfit(UUID branchId) {
        return CurrentPrincipal.require().may(PROFIT_READ, branchId);
    }

    static Principal principal() {
        return CurrentPrincipal.require();
    }

    /**
     * ADR-055: the till's figures (the daily cash summary, the expected banking, the savings suggestion) and closing the till
     * (savings and banking recorded) are for the people the owner gave "Can close the till and do the banking" (the role
     * {@code retail_till}) and the administrators; a seller is refused with 403. The branch is checked by the route's own
     * permission, which the same role carries for the same branches.
     */
    static void requireTill() {
        if (!CurrentPrincipal.require().hasPermission(TILL)) {
            throw new ApiException(
                    org.springframework.http.HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "Closing the till and the banking are for the people the owner chose.");
        }
    }

    static ApiException notFound() {
        return ApiException.notFound();
    }

    static ApiException alreadyVoided() {
        return new ApiException(
                HttpStatus.CONFLICT, "cash_record_voided", "Record voided", "This record has been voided already.");
    }

    static ApiException historicalRecord() {
        return new ApiException(
                HttpStatus.CONFLICT,
                "historical_record",
                "Imported record",
                "Imported records cannot be voided; correct them with a new record.");
    }

    /** The reason a void keeps (ADR-148): as typed, or "Voided" when the Owner does not ask for one. */
    String reason(VoidRequest r) {
        return reasons.need(r.reason(), 1, ChangeReasons.Fixed.VOIDED, "reason");
    }

    /** Whether reasons are asked for, and the fixed reason when they are not (ADR-148). */
    ChangeReasons reasons() {
        return reasons;
    }

    static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }

    // ---------------------------------------------------------------------------------- settings

    /**
     * The Owner's savings rule (issue #1065, ADR-080 decision 7), read in one SELECT so the share and the basis come from the
     * same settings row: {@code retail.cashbook.savings_rate_bp}, 5000 (half) when unset or not a whole number of at least 0,
     * and {@code retail.cashbook.savings_basis}, before expenses only when it is {@code before}; unset or anything else keeps
     * the rule of ADR-080, profit after expenses.
     */
    SavingsRule savingsRule() {
        return jdbc.sql("""
                        SELECT settings ->> 'retail.cashbook.savings_rate_bp' AS rate,
                               settings ->> 'retail.cashbook.savings_basis' AS basis
                          FROM tenant_settings
                        """)
                .query((rs, n) -> SavingsRule.of(rs.getString("rate"), rs.getString("basis")))
                .optional()
                .orElse(SavingsRule.of(null, null));
    }

    /** The share to save in basis points and whether it is taken from the day's profit before expenses. */
    record SavingsRule(long rateBp, boolean beforeExpenses) {

        static SavingsRule of(String rate, String basis) {
            return new SavingsRule(nonNegative(rate, 5000), "before".equals(basis));
        }
    }

    /** {@code retail.cashbook.tolerance_minor}; 0 when unset. */
    long toleranceMinor() {
        return setting("retail.cashbook.tolerance_minor", 0);
    }

    /**
     * Issue #768, ADR-115: {@code salespeople_see_savings_amount}, set by the Owner in Business set-up, and since when it is on.
     * When on, a caller without {@code retail.profit.read} sees the suggested savings amount and may change it, never the
     * profit, the expenses or the cap; since issue #827 every record of any month shows its amount to such a caller who may record
     * savings or sell at its branch ({@code SavingsService.amountShown}); {@code since} only records when it was turned on.
     */
    record SalespeopleSavings(boolean on, Instant since) {
        static final SalespeopleSavings OFF = new SalespeopleSavings(false, null);

        /**
         * Issue #799: the sales staff routes answer only while the setting is on; off, they are refused as if the caller held
         * nothing more than the right to sell, which is what the till's routes already say to a seller.
         */
        void requireOnForSalesStaff() {
            if (!on) {
                throw new ApiException(
                        HttpStatus.FORBIDDEN,
                        "permission_denied",
                        "Permission denied",
                        "You do not have permission to perform this action.");
            }
        }
    }

    /** Read once per request, so one answer never mixes two states of the setting. */
    SalespeopleSavings salespeopleSavings() {
        return jdbc.sql(
                        "SELECT settings ->> 'salespeople_see_savings_amount', settings ->> 'salespeople_see_savings_amount_since'"
                                + " FROM tenant_settings")
                .query((rs, n) -> "true".equals(rs.getString(1))
                        ? new SalespeopleSavings(true, rs.getString(2) == null ? null : Instant.parse(rs.getString(2)))
                        : SalespeopleSavings.OFF)
                .optional()
                .orElse(SalespeopleSavings.OFF);
    }

    private long setting(String key, long fallback) {
        String value = jdbc.sql("SELECT settings ->> ? FROM tenant_settings")
                .param(key)
                .query(String.class)
                .optional()
                .orElse(null);
        return nonNegative(value, fallback);
    }

    private static long nonNegative(String value, long fallback) {
        if (value == null) {
            return fallback;
        }
        try {
            long parsed = Long.parseLong(value.trim());
            return parsed < 0 ? fallback : parsed;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    // ------------------------------------------------------------------------------- the token

    /**
     * An opaque keyed hash of the tenant, branch, date and suggested amount (ADR-022 decision 11):
     * it reveals nothing about the amount, so every caller may hold it.
     */
    String suggestionToken(UUID branchId, LocalDate date, long suggestedMinor) {
        return keyedHash(tenant.profile().id() + "|" + branchId + "|" + date + "|" + suggestedMinor);
    }

    /** A form's day proved by its token's mark, and the minute the form was read (issue #957, ADR-130). */
    record Shown(LocalDate day, Instant readAt) {}

    /**
     * The token a form is shown (issue #957, ADR-130): the suggestion's hash and, when {@code readAt} is given (the form was
     * read while its day was the business day, the tenant's zone), the minute it was read and a keyed mark of the hash and
     * that minute, after dots, so a save just after midnight can be dated by the form's day and not by the clock.
     */
    String issuedToken(UUID branchId, LocalDate date, long suggestedMinor, Instant readAt) {
        String token = suggestionToken(branchId, date, suggestedMinor);
        if (readAt == null) {
            return token;
        }
        long minute = readAt.getEpochSecond() / 60;
        return token + "." + minute + "." + shownMark(branchId, date, token, minute);
    }

    /**
     * The form's day the presented token proves, or null: its mark is valid for its hash and minute, the minute fell on one
     * of {@code days}, and both that minute and {@code at} are within the grace ({@code bms.retail.savings.shown-grace}, 30 minutes by default,
     * ADR-130) of the midnight between that day and {@code dated}.
     */
    Shown shownOn(UUID branchId, String presented, LocalDate dated, Instant at, List<LocalDate> days) {
        String[] parts = presented == null ? new String[0] : presented.split("\\.", -1);
        if (parts.length != 3 || !parts[1].matches("\\d{1,12}")) {
            return null;
        }
        long minute = Long.parseLong(parts[1]);
        Instant readAt = Instant.ofEpochSecond(minute * 60);
        LocalDate day = dayOf(readAt);
        if (!days.contains(day)
                || !MessageDigest.isEqual(
                        shownMark(branchId, day, parts[0], minute).getBytes(StandardCharsets.UTF_8),
                        parts[2].getBytes(StandardCharsets.UTF_8))) {
            return null;
        }
        Instant midnight =
                (day.isAfter(dated) ? day : dated).atStartOfDay(zone()).toInstant();
        // Both the read and the save are within the grace of that midnight: a form read in the afternoon proves
        // nothing.
        boolean near = Duration.between(midnight, at).abs().compareTo(shownGrace) <= 0
                && Duration.between(readAt, midnight).abs().compareTo(shownGrace) <= 0;
        return near ? new Shown(day, readAt) : null;
    }

    private String shownMark(UUID branchId, LocalDate date, String hash, long minute) {
        return keyedHash(tenant.profile().id() + "|" + branchId + "|" + date + "|" + hash + "|" + minute + "|shown");
    }

    private String keyedHash(String input) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(tokenKey, "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(input.getBytes(StandardCharsets.UTF_8)), 0, 16);
        } catch (NoSuchAlgorithmException | InvalidKeyException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * Constant-time comparison of a presented token with the one for the current suggestion; a mark of the day the form was
     * shown (issue #957) is not part of the suggestion and is left out. Anything after the first dot is unauthenticated
     * here: a match proves the figures only, never the form's day, which only {@link #shownOn} may trust.
     */
    boolean tokenMatches(UUID branchId, LocalDate date, long suggestedMinor, String presented) {
        if (presented == null) {
            return false;
        }
        int dot = presented.indexOf('.');
        String hash = dot < 0 ? presented : presented.substring(0, dot);
        return MessageDigest.isEqual(
                suggestionToken(branchId, date, suggestedMinor).getBytes(StandardCharsets.UTF_8),
                hash.getBytes(StandardCharsets.UTF_8));
    }
}
