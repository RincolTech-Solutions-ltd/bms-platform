package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.core.tenancy.TenantSequences;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.Advance;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.AdvancePage;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.AdvanceRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.Repayment;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.RepaymentListed;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.RepaymentPage;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.RepaymentRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.VoidRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.AdvanceRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.PartyRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.RepaymentRow;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Advances to the owner or a related party and their repayments (FR-RET-26; ADR-022 decisions 2
 * and 6). Not lending: no schedule, interest or member. An advance is a receivable; its balance is
 * the principal less {@code repaid_minor}, a stored running total that moves only with a repayment
 * insert or void, in the same transaction and under the advance's row lock.
 */
@Service
class AdvanceService {

    static final String PATH = "/api/v1/retail/advances";
    static final Set<String> ADVANCE_PARTY_KINDS = Set.of("owner", "staff", "related_entity");
    static final Set<String> METHODS = Set.of("cash", "mobile_money", "bank");

    private final CashbookRepository repo;
    private final CashbookSupport support;
    private final RetailBooks books;
    private final Idempotency idempotency;
    private final RetailBranchContext branchContext;
    private final TenantSequences sequences;
    private final AuditLog audit;
    private final NewRecordRefs refs;
    private final CashFigures figures;

    AdvanceService(
            CashbookRepository repo,
            CashbookSupport support,
            RetailBooks books,
            Idempotency idempotency,
            RetailBranchContext branchContext,
            TenantSequences sequences,
            AuditLog audit,
            NewRecordRefs refs,
            CashFigures figures) {
        this.refs = refs;
        this.figures = figures;
        this.repo = repo;
        this.support = support;
        this.books = books;
        this.idempotency = idempotency;
        this.branchContext = branchContext;
        this.sequences = sequences;
        this.audit = audit;
    }

    @Transactional
    Outcome<Advance> create(String key, AdvanceRequest sent) {
        // Issue #1055 (ADR-153): a party added on the phone with no network is named by its temporary id, resolved
        // before
        // anything else.
        AdvanceRequest r = new AdvanceRequest(
                sent.branchId(),
                sent.businessDate(),
                refs.resolved(NewRecordRefs.Kind.CASH_PARTY, sent.partyId()),
                refs.resolved(NewRecordRefs.Kind.CASH_PARTY, sent.takenByPartyId()),
                sent.principalMinor(),
                sent.purpose(),
                sent.dateReason(),
                sent.offline(),
                sent.clientRef());
        // The key covers the request without its offline block (ADR-067 decision 13, issue #1055).
        Kept<Advance> kept =
                Kept.record(Advance::id, id -> view(repo.advance(id, false).orElseThrow(), null));
        return idempotency.onceForGood(key, "POST", PATH, r.forKey(), Advance.class, kept, () -> {
            // Issue #1055 (ADR-154): an advance kept on the phone under a temporary id is made once under it; the same
            // id
            // under another key answers the advance already made, so a repayment kept after it never names two.
            if (r.clientRef() != null) {
                Optional<UUID> made = refs.lock(NewRecordRefs.Kind.ADVANCE, r.clientRef());
                if (made.isPresent()) {
                    // Review of #1059: answered only within the caller's branches; otherwise refused as a taken id.
                    AdvanceRow row = repo.advance(made.get(), false).orElseThrow();
                    // Round 3: the same temporary id for another advance (a different amount or person) is refused,
                    // never
                    // answered with the first one silently.
                    if (!CurrentPrincipal.require().canSeeBranch(row.branchId())
                            // `long` on the row, so the request's Long is unboxed: compared by value (round 4).
                            || row.principalMinor() != r.principalMinor().longValue()
                            || !row.partyId().equals(r.partyId())
                            || !java.util.Objects.equals(row.takenByPartyId(), r.takenByPartyId())
                            || (r.branchId() != null && !row.branchId().equals(r.branchId()))) {
                        throw ApiException.validation(List.of(new FieldProblem(
                                "client_ref",
                                NewRecordRefs.CLIENT_REF_TAKEN,
                                "This temporary id is already used by another record. Send a new one.")));
                    }
                    return view(row, null);
                }
            }
            Advance a = record(r);
            if (r.clientRef() != null) {
                refs.keep(NewRecordRefs.Kind.ADVANCE, r.clientRef(), a.id());
            }
            return a;
        });
    }

    private Advance record(AdvanceRequest r) {
        UUID branch = branchContext.resolve(CashbookSupport.ADVANCE_CREATE, r.branchId());
        // Kept on the phone offline (issue #1055, ADR-152): dated the day it was made, as every cash book entry kept
        // offline.
        CashbookSupport.Dated dated = support.entryDate(
                r.businessDate(), "business_date", r.dateReason(), branch, r.offline(), support.read());
        LocalDate date = dated.date();
        PartyRow party = repo.party(r.partyId())
                .filter(PartyRow::active)
                .orElseThrow(() -> ApiException.validation(
                        List.of(new FieldProblem("party_id", "unknown_party", "No such active party."))));
        if (!ADVANCE_PARTY_KINDS.contains(party.kind())) {
            throw ApiException.rule(
                    "party_kind_not_allowed", "An advance goes to the owner, a staff member or a related entity.");
        }
        if (r.takenByPartyId() != null) {
            PartyRow taker = repo.party(r.takenByPartyId())
                    .filter(PartyRow::active)
                    .orElseThrow(() -> ApiException.validation(
                            List.of(new FieldProblem("taken_by_party_id", "unknown_party", "No such active party."))));
            if (!ADVANCE_PARTY_KINDS.contains(taker.kind())) {
                throw ApiException.rule(
                        "party_kind_not_allowed", "Money is taken by the owner, a staff member or a related entity.");
            }
        }
        UUID id = UUID.randomUUID();
        UUID by = CurrentPrincipal.require().userId();
        long principal = r.principalMinor();
        String no = "RA%08d".formatted(sequences.next("retail_advance_no"));
        UUID entry = books.post(CashPostings.advance(branch, date, id, principal))
                .map(PostedEntry::entryId)
                .orElseThrow();
        repo.insertAdvance(
                id,
                no,
                branch,
                date,
                party.id(),
                r.takenByPartyId(),
                principal,
                support.currency(),
                CashbookSupport.blankToNull(r.purpose()),
                support.now(),
                by,
                entry);
        audit.record(AuditLog.Entry.created(
                "retail.advance.created",
                "retail.advance",
                id,
                branch,
                Map.of("advance_no", no, "business_date", date.toString(), "principal_minor", principal)));
        support.auditBackdate(dated, "retail.advance", id, branch, support.read());
        return view(repo.advance(id, false).orElseThrow(), null);
    }

    @Transactional(readOnly = true)
    AdvancePage list(
            List<UUID> branchIds,
            UUID partyId,
            boolean openOnly,
            LocalDate from,
            LocalDate to,
            Integer limit,
            String cursor) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        int size = support.limit(limit);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<AdvanceRow> rows = repo.advancePage(
                filter,
                partyId,
                openOnly,
                from,
                to,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<AdvanceRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        items.getLast().createdAt() + "|" + items.getLast().id())
                : null;
        return new AdvancePage(items.stream().map(a -> view(a, null)).toList(), next);
    }

    // JUSTIFICATION-A3: issue #1277 lists every repayment across advances, paged as the advances are; no list held
    // them.
    /** Issue #1277: every repayment of the branches in scope, dated by the day it was paid, newest entered first. */
    @Transactional(readOnly = true)
    RepaymentPage listRepayments(
            List<UUID> branchIds,
            UUID partyId,
            LocalDate from,
            LocalDate to,
            boolean cashOnly,
            Integer limit,
            String cursor) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        int size = support.limit(limit);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<CashbookRepository.ListedRepaymentRow> rows = repo.repaymentPage(
                filter,
                partyId,
                from,
                to,
                cashOnly,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<CashbookRepository.ListedRepaymentRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(items.getLast().repayment().createdAt() + "|"
                        + items.getLast().repayment().id())
                : null;
        return new RepaymentPage(
                items.stream()
                        .map(r -> {
                            Repayment p = view(r.repayment(), null);
                            return new RepaymentListed(
                                    p.id(),
                                    p.advanceId(),
                                    r.advanceNo(),
                                    r.partyId(),
                                    r.partyName(),
                                    p.branchId(),
                                    p.currency(),
                                    p.amountMinor(),
                                    p.method(),
                                    p.paidOn(),
                                    p.by(),
                                    p.byName(),
                                    p.at(),
                                    p.voided(),
                                    p.voidedAt(),
                                    p.voidReason(),
                                    p.historical(),
                                    p.voidLandsOn());
                        })
                        .toList(),
                next);
    }

    @Transactional(readOnly = true)
    Advance get(UUID id) {
        Principal principal = CurrentPrincipal.require();
        AdvanceRow row = repo.advance(id, false)
                .filter(a -> principal.may(CashbookSupport.READ, a.branchId()))
                .orElseThrow(ApiException::notFound);
        return view(
                row,
                repo.repayments(id).stream()
                        .filter(x -> principal.may(CashbookSupport.READ, x.branchId()))
                        .map(x -> view(x, null))
                        .toList());
    }

    Advance view(AdvanceRow a, List<Repayment> repayments) {
        return new Advance(
                a.id(),
                a.advanceNo(),
                a.branchId(),
                a.businessDate(),
                a.partyId(),
                a.partyName(),
                a.takenByPartyId(),
                a.takenByName(),
                a.currency(),
                a.principalMinor(),
                a.repaidMinor(),
                a.principalMinor() - a.repaidMinor(),
                a.purpose(),
                a.note(),
                repayments,
                a.by(),
                a.byName(),
                a.createdAt(),
                a.voided().voided(),
                a.voided().at(),
                a.voided().reason(),
                a.historical(),
                support.voidLandsOn(
                        a.branchId(), a.businessDate(), true, a.voided().voided(), a.historical()));
    }

    Repayment view(RepaymentRow p, Long balance) {
        return new Repayment(
                p.id(),
                p.advanceId(),
                p.branchId(),
                p.currency(),
                p.amountMinor(),
                p.method(),
                p.paidOn(),
                balance,
                p.by(),
                p.byName(),
                p.createdAt(),
                p.voided().voided(),
                p.voided().at(),
                p.voided().reason(),
                p.historical(),
                support.voidLandsOn(
                        p.branchId(),
                        p.paidOn(),
                        "cash".equals(p.method()),
                        p.voided().voided(),
                        p.historical()));
    }

    // ----------------------------------------------------------------------------- repayments

    @Transactional
    Outcome<Repayment> repay(String key, UUID sentId, RepaymentRequest r) {
        // Issue #1055 (ADR-154): a repayment kept on the phone of an advance kept there too names the advance by its
        // temporary id, resolved before anything else; the phone sends it after the advance.
        UUID advanceId = refs.resolved(NewRecordRefs.Kind.ADVANCE, sentId);
        return idempotency.onceForGood(
                key,
                "POST",
                PATH + "/" + advanceId + "/repayments",
                // The key covers the request without its offline block (ADR-067 decision 13, issue #1055).
                r.forKey(),
                Repayment.class,
                Kept.record(Repayment::id, id -> view(repo.repayment(id, false).orElseThrow(), null)),
                () -> doRepay(advanceId, r));
    }

    private Repayment doRepay(UUID advanceId, RepaymentRequest r) {
        Principal principal = CurrentPrincipal.require();
        if (!METHODS.contains(r.method())) {
            throw ApiException.validation(
                    List.of(new FieldProblem("method", "invalid", "Method is cash, mobile_money or bank.")));
        }
        // The advance's row lock serialises concurrent repayments: the balance is read after it.
        AdvanceRow advance = repo.advance(advanceId, true)
                .filter(a -> principal.canSeeBranch(a.branchId())
                        && (principal.may(CashbookSupport.READ, a.branchId())
                                || principal.may(CashbookSupport.ADVANCE_REPAY, a.branchId())))
                .orElseThrow(ApiException::notFound);
        UUID branch = branchContext.resolve(
                CashbookSupport.ADVANCE_REPAY, r.branchId() == null ? advance.branchId() : r.branchId());
        // A store keeps no cash takings (ADR-048): a repayment is money in, so it is taken at a shop.
        branchContext.requireSells(branch, "branch_id");
        if (advance.voided().voided()) {
            throw CashbookSupport.alreadyVoided();
        }
        CashbookSupport.Dated dated =
                support.entryDate(r.paidOn(), "paid_on", r.dateReason(), branch, r.offline(), support.read());
        LocalDate paidOn = dated.date();
        if (paidOn.isBefore(advance.businessDate())) {
            throw ApiException.validation(
                    List.of(new FieldProblem("paid_on", "invalid", "A repayment cannot be dated before the advance.")));
        }
        long balance = advance.principalMinor() - advance.repaidMinor();
        if (balance <= 0) {
            throw ApiException.rule("advance_settled", "This advance has been repaid in full.");
        }
        long amount = r.amountMinor();
        if (amount > balance) {
            throw ApiException.rule(
                    "repayment_exceeds_balance", "The repayment is more than the balance still owed on this advance.");
        }
        UUID id = UUID.randomUUID();
        UUID entry = books.post(CashPostings.repayment(branch, paidOn, id, advanceId, r.method(), amount))
                .map(PostedEntry::entryId)
                .orElseThrow();
        repo.insertRepayment(
                id, advanceId, branch, amount, support.currency(), r.method(), paidOn, principal.userId(), entry);
        repo.addRepaid(advanceId, amount);
        audit.record(AuditLog.Entry.created(
                "retail.advance_repayment.created",
                "retail.advance_repayment",
                id,
                branch,
                Map.of(
                        "advance_no", advance.advanceNo(),
                        "method", r.method(),
                        "paid_on", paidOn.toString(),
                        "amount_minor", amount)));
        support.auditBackdate(dated, "retail.advance_repayment", id, branch, support.read());
        return view(repo.repayment(id, false).orElseThrow(), balance - amount);
    }

    @Transactional
    Outcome<Advance> voidAdvance(String key, UUID id, VoidRequest r) {
        return idempotency.once(key, "POST", PATH + "/" + id + "/void", r, Advance.class, () -> {
            Principal principal = CurrentPrincipal.require();
            AdvanceRow row = repo.advance(id, true)
                    .filter(x -> principal.may(CashbookSupport.VOID, x.branchId()))
                    .orElseThrow(ApiException::notFound);
            if (row.voided().voided()) {
                throw CashbookSupport.alreadyVoided();
            }
            if (row.historical()) {
                throw CashbookSupport.historicalRecord();
            }
            if (repo.nonVoidedRepayments(id) > 0) {
                throw new ApiException(
                        HttpStatus.CONFLICT,
                        "advance_has_repayments",
                        "Advance has repayments",
                        "Void its repayments first, then this advance.");
            }
            String reason = support.reason(r);
            Instant at = support.now();
            repo.lockBranchDay(row.branchId(), row.businessDate());
            LocalDate reversedOn = support.reverseVoid(
                    row.journalEntryId(),
                    row.branchId(),
                    row.businessDate(),
                    true,
                    at,
                    CashPostings.ref("Void advance", id),
                    CashPostings.voidKey(CashPostings.ADVANCE, id));
            repo.markVoided("retail_advances", id, principal.userId(), reason, at);
            audit.record(new AuditLog.Entry(
                    "retail.advance.voided",
                    "retail.advance",
                    id,
                    row.branchId(),
                    Map.of("advance_no", row.advanceNo()),
                    CashbookSupport.voidAudit(reason, reversedOn)));
            return view(repo.advance(id, false).orElseThrow(), null);
        });
    }

    @Transactional
    Outcome<Repayment> voidRepayment(String key, UUID advanceId, UUID repaymentId, VoidRequest r) {
        return idempotency.once(
                key,
                "POST",
                PATH + "/" + advanceId + "/repayments/" + repaymentId + "/void",
                r,
                Repayment.class,
                () -> {
                    Principal principal = CurrentPrincipal.require();
                    // Lock order is always the advance, then its repayment.
                    repo.advance(advanceId, true).orElseThrow(ApiException::notFound);
                    RepaymentRow row = repo.repayment(repaymentId, true)
                            .filter(x -> x.advanceId().equals(advanceId)
                                    && principal.may(CashbookSupport.VOID, x.branchId()))
                            .orElseThrow(ApiException::notFound);
                    if (row.voided().voided()) {
                        throw CashbookSupport.alreadyVoided();
                    }
                    if (row.historical()) {
                        throw CashbookSupport.historicalRecord();
                    }
                    String reason = support.reason(r);
                    Instant at = support.now();
                    repo.lockBranchDay(row.branchId(), row.paidOn());
                    if (CashPostings.PaidFrom.BANK.value().equals(row.method())) {
                        // A repayment by bank put money in the bank; its void takes it back out. As for a banking void
                        // (ADR-167 decision 10, ADR-166 decision 4): the day lock first, then the bank's, and refused
                        // when the bank would go below zero on any day from the reversal's date to today.
                        repo.lockSource(CashPostings.PaidFrom.BANK.value(), null);
                        if (figures.voidWouldOverdraw(
                                CashPostings.PaidFrom.BANK,
                                row.branchId(),
                                support.voidDate(row.branchId(), row.paidOn(), at, false),
                                support.dayOf(at),
                                row.amountMinor())) {
                            throw ApiException.rule(
                                    "bank_spent",
                                    "The bank no longer holds this money: it was withdrawn or spent from the bank."
                                            + " Void that withdrawal or expense first, then void this repayment.");
                        }
                    }
                    LocalDate reversedOn = support.reverseVoid(
                            row.journalEntryId(),
                            row.branchId(),
                            row.paidOn(),
                            "cash".equals(row.method()),
                            at,
                            CashPostings.ref("Void repayment", repaymentId),
                            CashPostings.voidKey(CashPostings.REPAYMENT, repaymentId));
                    repo.markVoided("retail_advance_repayments", repaymentId, principal.userId(), reason, at);
                    repo.addRepaid(advanceId, -row.amountMinor());
                    audit.record(new AuditLog.Entry(
                            "retail.advance_repayment.voided",
                            "retail.advance_repayment",
                            repaymentId,
                            row.branchId(),
                            Map.of("advance_id", advanceId.toString()),
                            CashbookSupport.voidAudit(reason, reversedOn)));
                    return view(repo.repayment(repaymentId, false).orElseThrow(), null);
                });
    }
}
