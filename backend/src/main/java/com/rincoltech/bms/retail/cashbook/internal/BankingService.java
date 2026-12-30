package com.rincoltech.bms.retail.cashbook.internal;

import static com.rincoltech.bms.retail.cashbook.internal.CashbookSupport.mayProfit;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Principal.BranchScope;
import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Day;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.Banking;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.BankingExpected;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.BankingPage;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.BankingRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.VoidRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.Withdrawal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.WithdrawalPage;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.WithdrawalRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.BankingRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.WithdrawalRow;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Cash banked and cash withdrawn from the bank (FR-RET-21, FR-RET-22, FR-RET-25; ADR-022 decisions
 * 4 and 10). The expected amount is always computed here from the day's cash takings; a client may
 * display it but never supplies it. Banking is never refused for exceeding the cash on hand: it is
 * flagged. Everything net of savings and cash purchases is profit-derived and shown only with
 * {@code retail.profit.read}, except that with the owner's savings switch on the day's savings and the cash expected
 * less them reach whoever may bank (issue #814, ADR-115 decision 11).
 */
@Service
class BankingService {

    static final String BANKING_PATH = "/api/v1/retail/bankings";
    static final String WITHDRAWAL_PATH = "/api/v1/retail/withdrawals";

    private final CashbookRepository repo;
    private final CashbookSupport support;
    private final CashFigures figures;
    private final RetailBooks books;
    private final Idempotency idempotency;
    private final RetailBranchContext branchContext;
    private final Branches branches;
    private final AuditLog audit;

    BankingService(
            CashbookRepository repo,
            CashbookSupport support,
            CashFigures figures,
            RetailBooks books,
            Idempotency idempotency,
            RetailBranchContext branchContext,
            Branches branches,
            AuditLog audit) {
        this.repo = repo;
        this.support = support;
        this.figures = figures;
        this.books = books;
        this.idempotency = idempotency;
        this.branchContext = branchContext;
        this.branches = branches;
        this.audit = audit;
    }

    /** The flag of a day: {@code not_banked}, {@code shortfall}, {@code surplus} or {@code ok} within the tolerance. */
    String flag(Day day) {
        return CashFlag.of(day.expectedToBank(), day.bankedNet(), support.toleranceMinor());
    }

    // ---------------------------------------------------------------------------------- expected

    @Transactional(readOnly = true)
    BankingExpected expected(UUID branchId, LocalDate date) {
        UUID branch = branchContext.resolve(CashbookSupport.BANKING_RECORD, branchId);
        LocalDate on = support.businessDate(date, "date");
        Day d = figures.day(branch, on);
        boolean profit = mayProfit(branch);
        // Issue #814, ADR-115 decision 11: with the owner's savings switch on, whoever may bank sees the day's savings
        // and the cash expected less them; the cash purchases and the net of them stay with retail.profit.read. The
        // savings voided that day are folded into the after-savings figure only: a voided record is not on the
        // seller's Savings view, so its amount is not sent on its own (issue #847).
        boolean savingsLine = !profit && support.salespeopleSavings().on();
        boolean savings = profit || savingsLine;
        return new BankingExpected(
                branch,
                on,
                d.cashTakings(),
                d.cashSaleVoids(),
                d.expenseVoids(),
                d.advanceVoids(),
                d.repaymentVoids(),
                profit ? d.cashPurchases() : null,
                savings ? d.savings() : null,
                profit ? d.savingsVoids() : null,
                d.expenses(),
                d.advancesOut(),
                d.repaymentsIn(),
                d.cashExpected(),
                profit ? d.expectedToBank() : null,
                savingsLine ? d.cashExpected() - d.savings() + d.savingsVoids() : null,
                repo.bankedSoFar(branch, on));
    }

    // ----------------------------------------------------------------------------------- banking

    @Transactional
    Outcome<Banking> createBanking(String key, BankingRequest r) {
        // The key covers the request without its offline block (ADR-067 decision 13).
        return idempotency.onceForGood(
                key,
                "POST",
                BANKING_PATH,
                r.forKey(),
                Banking.class,
                Kept.record(Banking::id, id -> {
                    BankingRow b = repo.banking(id, false).orElseThrow();
                    return view(b, mayProfit(b.branchId()), null, null, null);
                }),
                () -> recordBanking(r));
    }

    private Banking recordBanking(BankingRequest r) {
        UUID branch = branchContext.resolve(CashbookSupport.BANKING_RECORD, r.branchId());
        branchContext.requireSells(branch, "branch_id");
        // The day's lock, so an entry for this day by someone without the owner's permission sees this banking
        // (ADR-137), and only then the clock, once for the whole save (issue #1637).
        support.possibleDays(r.offline() == null ? r.businessDate() : null, r.offline(), false)
                .forEach(day -> repo.lockBranchDay(branch, day));
        BusinessClock.Reading now = support.read();
        CashbookSupport.Dated dated =
                support.entryDate(r.businessDate(), "business_date", r.dateReason(), branch, r.offline(), now);
        LocalDate date = dated.date();
        Instant bankedAt = support.entryTime(r.bankedAt(), r.offline(), branch, now);
        if (support.dayOf(bankedAt).isAfter(now.today())) {
            throw ApiException.validation(
                    List.of(new FieldProblem("banked_at", "future_date", "A date cannot be in the future.")));
        }
        // ADR-120: the time of the banking is the app's too; an earlier day is the owner's, with the same reason.
        // An entry kept offline was timed by the phone, judged in entryTime (ADR-067 decision 13), not chosen by the
        // person.
        if (r.offline() == null) {
            dated = support.withTime(dated, bankedAt, "banked_at", r.dateReason(), branch, now);
        }
        long amount = r.amountMinor();
        boolean profit = mayProfit(branch);
        // The snapshot: what the screen showed, computed here and never taken from the client.
        long expected = figures.day(branch, date).expectedToBank();
        List<String> warnings = new ArrayList<>();
        if (amount > figures.cashOnHand(branch, now.today())) {
            warnings.add("cash_below_banked");
        }
        UUID id = UUID.randomUUID();
        UUID by = CurrentPrincipal.require().userId();
        UUID entry = books.post(CashPostings.banking(branch, date, id, amount))
                .map(PostedEntry::entryId)
                .orElseThrow();
        repo.insertBanking(
                id,
                branch,
                date,
                amount,
                support.currency(),
                expected,
                bankedAt,
                CashbookSupport.blankToNull(r.reference()),
                by,
                entry);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("business_date", date.toString());
        after.put("amount_minor", amount);
        audit.record(AuditLog.Entry.created("retail.banking.created", "retail.banking", id, branch, after));
        support.auditBackdate(dated, "retail.banking", id, branch, now);
        Day d = figures.day(branch, date);
        BankingRow row = repo.banking(id, false).orElseThrow();
        return view(row, profit, d.bankedNet() - d.expectedToBank(), flag(d), warnings);
    }

    @Transactional(readOnly = true)
    BankingPage listBankings(
            List<UUID> branchIds, LocalDate from, LocalDate to, boolean includeVoided, Integer limit, String cursor) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        int size = support.limit(limit);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<BankingRow> rows = repo.bankingPage(
                filter,
                from,
                to,
                includeVoided,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<BankingRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        items.getLast().createdAt() + "|" + items.getLast().id())
                : null;
        return new BankingPage(
                items.stream()
                        .map(b -> view(b, mayProfit(b.branchId()), null, null, null))
                        .toList(),
                next);
    }

    Banking view(BankingRow b, boolean profit, Long difference, String flag, List<String> warnings) {
        return new Banking(
                b.id(),
                b.branchId(),
                b.businessDate(),
                b.currency(),
                b.amountMinor(),
                profit ? b.expectedMinor() : null,
                b.bankedAt(),
                b.reference(),
                profit ? difference : null,
                profit ? flag : null,
                profit ? warnings : null,
                b.by(),
                b.byName(),
                b.createdAt(),
                b.voided().voided(),
                b.voided().at(),
                b.voided().reason(),
                b.historical(),
                support.voidLandsOn(
                        b.branchId(), b.businessDate(), true, b.voided().voided(), b.historical()));
    }

    @Transactional
    Outcome<Banking> voidBanking(String key, UUID id, VoidRequest r) {
        return idempotency.once(key, "POST", BANKING_PATH + "/" + id + "/void", r, Banking.class, () -> {
            Principal principal = CurrentPrincipal.require();
            BankingRow row = repo.banking(id, true)
                    .filter(x -> principal.may(CashbookSupport.VOID, x.branchId()))
                    .orElseThrow(ApiException::notFound);
            if (row.voided().voided()) {
                throw CashbookSupport.alreadyVoided();
            }
            if (row.historical()) {
                throw CashbookSupport.historicalRecord();
            }
            String reason = support.reason(r);
            // The day lock first, then the bank's (the expense path's order). Issue #1134 (ADR-167 decision 10): money
            // banked and then withdrawn or spent from the bank cannot be taken back, so a void that would leave the
            // bank below zero on any day from the one its reversal is dated (ADR-166) to today is refused, under the
            // bank's lock (issue #1138).
            repo.lockBranchDay(row.branchId(), row.businessDate());
            repo.lockSource(CashPostings.PaidFrom.BANK.value(), null);
            // After the locks: a void that waited past midnight is one of the new day (issue #1637).
            Instant at = support.now();
            if (figures.voidWouldOverdraw(
                    CashPostings.PaidFrom.BANK,
                    row.branchId(),
                    support.voidDate(row.branchId(), row.businessDate(), at, true),
                    support.dayOf(at),
                    row.amountMinor())) {
                throw ApiException.rule(
                        "bank_spent",
                        "The bank no longer holds this money: it was withdrawn or spent from the bank. Void that"
                                + " withdrawal or expense first, then void this banking.");
            }
            LocalDate reversedOn = support.reverseVoid(
                    row.journalEntryId(),
                    row.branchId(),
                    row.businessDate(),
                    true,
                    at,
                    CashPostings.ref("Void banked", id),
                    CashPostings.voidKey(CashPostings.BANKING, id));
            repo.markVoided("retail_cash_bankings", id, principal.userId(), reason, at);
            audit.record(new AuditLog.Entry(
                    "retail.banking.voided",
                    "retail.banking",
                    id,
                    row.branchId(),
                    Map.of("business_date", row.businessDate().toString()),
                    CashbookSupport.voidAudit(reason, reversedOn)));
            return view(repo.banking(id, false).orElseThrow(), mayProfit(row.branchId()), null, null, null);
        });
    }

    // -------------------------------------------------------------------------------- withdrawals

    /**
     * The shop that receives withdrawn cash (ADR-022 decision 4): the one named, else the caller's one
     * branch, else the head office when it is in scope, else the request must name one.
     */
    private UUID withdrawalBranch(UUID requested) {
        if (requested != null) {
            return branchContext.resolve(CashbookSupport.WITHDRAWAL_RECORD, requested);
        }
        Principal principal = CurrentPrincipal.require();
        BranchScope scope = principal.scopeOf(CashbookSupport.WITHDRAWAL_RECORD).orElse(null);
        if (scope != null && !scope.all() && scope.branchIds().size() == 1) {
            return branchContext.resolve(CashbookSupport.WITHDRAWAL_RECORD, null);
        }
        UUID head = branches.all().stream()
                .filter(b -> b.headOffice() && b.active())
                .map(Branches.Branch::id)
                .findFirst()
                .orElse(null);
        if (head != null && principal.may(CashbookSupport.WITHDRAWAL_RECORD, head)) {
            return head;
        }
        return branchContext.resolve(CashbookSupport.WITHDRAWAL_RECORD, null);
    }

    @Transactional
    Outcome<Withdrawal> createWithdrawal(String key, WithdrawalRequest r) {
        // The key covers the request without its offline block (ADR-067 decision 13).
        return idempotency.onceForGood(
                key,
                "POST",
                WITHDRAWAL_PATH,
                r.forKey(),
                Withdrawal.class,
                Kept.record(
                        Withdrawal::id, id -> view(repo.withdrawal(id, false).orElseThrow(), List.of())),
                () -> recordWithdrawal(r));
    }

    private Withdrawal recordWithdrawal(WithdrawalRequest r) {
        UUID branch = withdrawalBranch(r.branchId());
        branchContext.requireSells(branch, "branch_id");
        // Issue #1134: the bank lock an expense from the bank and a banking void take, so the warning reads a settled
        // balance, and only then the clock, once for the whole save (issue #1637).
        repo.lockSource(CashPostings.PaidFrom.BANK.value(), null);
        BusinessClock.Reading now = support.read();
        CashbookSupport.Dated dated =
                support.entryDate(r.businessDate(), "business_date", r.dateReason(), branch, r.offline(), now);
        LocalDate date = dated.date();
        Instant at = support.entryTime(r.withdrawnAt(), r.offline(), branch, now);
        if (support.dayOf(at).isAfter(now.today())) {
            throw ApiException.validation(
                    List.of(new FieldProblem("withdrawn_at", "future_date", "A date cannot be in the future.")));
        }
        // An entry kept offline was timed by the phone, judged in entryTime (ADR-067 decision 13), not chosen by the
        // person.
        if (r.offline() == null) {
            dated = support.withTime(dated, at, "withdrawn_at", r.dateReason(), branch, now);
        }
        long amount = r.amountMinor();
        List<String> warnings = new ArrayList<>();
        if (figures.bankBalance(branch, now.today()) - amount < 0) {
            warnings.add("bank_balance_negative");
        }
        UUID id = UUID.randomUUID();
        UUID by = CurrentPrincipal.require().userId();
        UUID entry = books.post(CashPostings.withdrawal(branch, date, id, amount))
                .map(PostedEntry::entryId)
                .orElseThrow();
        repo.insertWithdrawal(
                id, branch, date, amount, support.currency(), at, CashbookSupport.blankToNull(r.purpose()), by, entry);
        audit.record(AuditLog.Entry.created(
                "retail.withdrawal.created",
                "retail.withdrawal",
                id,
                branch,
                Map.of("business_date", date.toString(), "amount_minor", amount)));
        support.auditBackdate(dated, "retail.withdrawal", id, branch, now);
        return view(repo.withdrawal(id, false).orElseThrow(), warnings);
    }

    @Transactional(readOnly = true)
    WithdrawalPage listWithdrawals(
            List<UUID> branchIds, LocalDate from, LocalDate to, boolean includeVoided, Integer limit, String cursor) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        int size = support.limit(limit);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<WithdrawalRow> rows = repo.withdrawalPage(
                filter,
                from,
                to,
                includeVoided,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<WithdrawalRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        items.getLast().createdAt() + "|" + items.getLast().id())
                : null;
        return new WithdrawalPage(items.stream().map(w -> view(w, List.of())).toList(), next);
    }

    Withdrawal view(WithdrawalRow w, List<String> warnings) {
        return new Withdrawal(
                w.id(),
                w.branchId(),
                w.businessDate(),
                w.currency(),
                w.amountMinor(),
                w.withdrawnAt(),
                w.purpose(),
                warnings,
                w.by(),
                w.byName(),
                w.createdAt(),
                w.voided().voided(),
                w.voided().at(),
                w.voided().reason(),
                w.historical(),
                support.voidLandsOn(
                        w.branchId(), w.businessDate(), true, w.voided().voided(), w.historical()));
    }

    @Transactional
    Outcome<Withdrawal> voidWithdrawal(String key, UUID id, VoidRequest r) {
        return idempotency.once(key, "POST", WITHDRAWAL_PATH + "/" + id + "/void", r, Withdrawal.class, () -> {
            Principal principal = CurrentPrincipal.require();
            WithdrawalRow row = repo.withdrawal(id, true)
                    .filter(x -> principal.may(CashbookSupport.VOID, x.branchId()))
                    .orElseThrow(ApiException::notFound);
            if (row.voided().voided()) {
                throw CashbookSupport.alreadyVoided();
            }
            if (row.historical()) {
                throw CashbookSupport.historicalRecord();
            }
            String reason = support.reason(r);
            // The day lock first, then the bank's (the expense path's order, so the two never wait on each other);
            // issue #1134: a withdrawal void puts money back into the bank, under the lock an expense from the bank
            // takes.
            repo.lockBranchDay(row.branchId(), row.businessDate());
            repo.lockSource(CashPostings.PaidFrom.BANK.value(), null);
            // After the locks: a void that waited past midnight is one of the new day (issue #1637).
            Instant at = support.now();
            LocalDate reversedOn = support.reverseVoid(
                    row.journalEntryId(),
                    row.branchId(),
                    row.businessDate(),
                    true,
                    at,
                    CashPostings.ref("Void withdrawal", id),
                    CashPostings.voidKey(CashPostings.WITHDRAWAL, id));
            repo.markVoided("retail_cash_withdrawals", id, principal.userId(), reason, at);
            audit.record(new AuditLog.Entry(
                    "retail.withdrawal.voided",
                    "retail.withdrawal",
                    id,
                    row.branchId(),
                    Map.of("business_date", row.businessDate().toString()),
                    CashbookSupport.voidAudit(reason, reversedOn)));
            return view(repo.withdrawal(id, false).orElseThrow(), List.of());
        });
    }
}
