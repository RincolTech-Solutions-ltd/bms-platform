package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.approvals.ApprovalWaiting;
import com.rincoltech.bms.core.approvals.Approvals;
import com.rincoltech.bms.core.approvals.Approvals.ActionRequest;
import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.documents.Documents;
import com.rincoltech.bms.core.ledger.LedgerPosting.PostedEntry;
import com.rincoltech.bms.core.operations.Idempotency;
import com.rincoltech.bms.core.operations.Idempotency.Kept;
import com.rincoltech.bms.core.operations.Idempotency.Outcome;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Cursor;
import com.rincoltech.bms.kernel.DayWords;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.cashbook.CashBookHistory;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.Expense;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.ExpensePage;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.ExpenseRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookApi.VoidRequest;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.CategoryRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.ExpenseRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.ItemRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.PartyRow;
import com.rincoltech.bms.retail.catalogue.NewRecordRefs;
import com.rincoltech.bms.retail.stock.EntryDates;
import com.rincoltech.bms.retail.stock.RetailBooks;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.Instant;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.SortedSet;
import java.util.UUID;
import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JsonParser;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.ValueDeserializer;
import tools.jackson.databind.annotation.JsonDeserialize;

/**
 * Company expenses (FR-RET-24; ADR-022 decision 5): a debit to the category's expense account
 * (operating expenses when unmapped) and a credit to the account the money came from (issue #1134, ADR-167): cash on
 * hand by default, else the shop's savings reserve or the bank. The category and item names are
 * snapshots, so a rename never changes an old record.
 */
@Service
class ExpenseService {

    /** The subject type of a document uploaded as an expense receipt; member and collateral files never fit. */
    static final String RECEIPT_SUBJECT = "retail.expense_receipt";

    static final String PATH = "/api/v1/retail/expenses";
    static final int MIN_EXPLANATION = CashBookHistory.MIN_EXPLANATION;

    private final CashbookRepository repo;
    private final CashbookSupport support;
    private final RetailBooks books;
    private final Idempotency idempotency;
    private final RetailBranchContext branchContext;
    private final Documents documents;
    private final AuditLog audit;
    // Lazy: the approvals module holds the expense action, which calls back into this service on approval.
    private final Approvals approvals;
    private final ObjectMapper mapper;
    private final NewRecordRefs refs;
    private final CashFigures figures;
    private static final TypeReference<Map<String, Object>> MAP = new TypeReference<>() {};

    ExpenseService(
            CashbookRepository repo,
            CashbookSupport support,
            RetailBooks books,
            Idempotency idempotency,
            RetailBranchContext branchContext,
            Documents documents,
            AuditLog audit,
            @Lazy Approvals approvals,
            ObjectMapper mapper,
            NewRecordRefs refs,
            CashFigures figures) {
        this.refs = refs;
        this.figures = figures;
        this.approvals = approvals;
        this.mapper = mapper;
        this.repo = repo;
        this.support = support;
        this.books = books;
        this.idempotency = idempotency;
        this.branchContext = branchContext;
        this.documents = documents;
        this.audit = audit;
    }

    /**
     * An expense recorded at once, or the request that now waits for an administrator (ADR-091). Stored as the idempotent answer;
     * an answer stored before ADR-091 was the bare expense, which still replays as this.
     */
    @JsonDeserialize(using = ExpenseOutcome.Reader.class)
    record ExpenseOutcome(Expense expense, ApprovalWaiting waiting) {

        /** Reads both shapes: {@code {expense, waiting}}, or the old flat expense (an object with {@code id}). */
        static final class Reader extends ValueDeserializer<ExpenseOutcome> {
            @Override
            public ExpenseOutcome deserialize(JsonParser p, DeserializationContext ctxt) {
                JsonNode n = ctxt.readTree(p);
                if (n.has("id")) {
                    return new ExpenseOutcome(ctxt.readTreeAsValue(n, Expense.class), null);
                }
                JsonNode expense = n.get("expense");
                JsonNode waiting = n.get("waiting");
                return new ExpenseOutcome(
                        expense == null || expense.isNull() ? null : ctxt.readTreeAsValue(expense, Expense.class),
                        waiting == null || waiting.isNull()
                                ? null
                                : ctxt.readTreeAsValue(waiting, ApprovalWaiting.class));
            }
        }
    }

    /** An expense checked and ready to write, under the branch-day lock. */
    private record Checked(
            UUID branch,
            LocalDate date,
            EntryDates.Backdate backdate,
            CategoryRow category,
            ItemRow item,
            PartyRow party,
            String explanation,
            /* Issue #819: the receipt photo the expense names, null when none or when its file is gone. */
            UUID receipt,
            /* Issue #1134: where the money came from, its balance checked under its lock. */
            CashPostings.PaidFrom paidFrom) {

        /** The same expense with another explanation (issue #838: the edit's link is added after the check). */
        Checked withExplanation(String words) {
            return new Checked(branch, date, backdate, category, item, party, words, receipt, paidFrom);
        }
    }

    @Transactional
    Outcome<ExpenseOutcome> create(String key, ExpenseRequest sent) {
        // Issue #1055 (ADR-153): a beneficiary added on the phone with no network is named by its temporary id,
        // resolved
        // before anything else, so the key, the checks and the audit are all of the party it became.
        ExpenseRequest r = withParty(sent, refs.resolved(NewRecordRefs.Kind.CASH_PARTY, sent.partyId()));
        // The key covers the request without its offline block (ADR-067 decision 13).
        return idempotency.onceForGood(
                key,
                "POST",
                PATH,
                r.forKey(),
                ExpenseOutcome.class,
                Kept.record(
                        o -> o.expense() != null
                                ? o.expense().id()
                                : o.waiting().approvalId(),
                        this::asItIsNow),
                () -> recordOrAsk(r));
    }

    /**
     * Issue #1740 (ADR-249): the answer of an expense sent again after its first answer was purged: the expense, or the one
     * its approval made; while it was not approved, the request, which says how it ended.
     */
    private ExpenseOutcome asItIsNow(UUID expenseOrApproval) {
        Approvals.Asked asked = approvals.asked(expenseOrApproval).orElse(null);
        return repo.expense(asked == null ? expenseOrApproval : asked.subjectId(), false)
                .map(e -> new ExpenseOutcome(viewWithPhoto(e), null))
                .orElseGet(() -> new ExpenseOutcome(null, asked.waiting()));
    }

    /** The request naming {@code partyId} (the party a temporary id became, issue #1055). */
    private static ExpenseRequest withParty(ExpenseRequest r, UUID partyId) {
        if (java.util.Objects.equals(partyId, r.partyId())) {
            return r;
        }
        return new ExpenseRequest(
                r.branchId(),
                r.businessDate(),
                r.categoryId(),
                r.itemId(),
                partyId,
                r.amountMinor(),
                r.explanation(),
                r.receiptDocumentId(),
                r.dateReason(),
                r.offline(),
                r.paidFrom());
    }

    /**
     * While expenses ask for approval (ADR-091) and the amount reaches the business's amount, the expense waits for an
     * administrator with the branch and the business date fixed, and is not in the cash book until it is approved.
     */
    private ExpenseOutcome recordOrAsk(ExpenseRequest r) {
        UUID branch = branchContext.resolve(CashbookSupport.EXPENSE_RECORD, r.branchId());
        BusinessClock.Reading now =
                lockAndRead(branch, support.possibleDays(r.businessDate(), r.offline(), false), r.paidFrom());
        Checked c = check(branch, r, false, null, null, now);
        Approvals.Rule rule = approvals.rule(ExpenseAction.TYPE);
        if (rule.asks(r.amountMinor())) {
            ExpenseRequest fixed = new ExpenseRequest(
                    branch,
                    c.date(),
                    r.categoryId(),
                    r.itemId(),
                    r.partyId(),
                    r.amountMinor(),
                    r.explanation(),
                    r.receiptDocumentId(),
                    c.backdate() == null ? null : c.backdate().reason(),
                    // The approval keeps the resolved date c.date() above (for an entry kept offline, the day it was
                    // made, issue #812) and the offline block, so the approval checks the closed till again and the
                    // expense is audited as dated by the phone when it is written.
                    r.offline(),
                    c.paidFrom().value());
            UUID id = UUID.randomUUID();
            Approvals.Outcome o = approvals.request(
                    new ActionRequest(
                            ExpenseAction.TYPE,
                            branch,
                            id,
                            null,
                            r.amountMinor(),
                            support.currency(),
                            mapper.convertValue(fixed, MAP)),
                    rule);
            // Run at once when the switch went off between the module's read and the request: answer with the expense
            // made.
            if (o.executed()) {
                return new ExpenseOutcome(view(repo.expense(id, false).orElseThrow()), null);
            }
            return new ExpenseOutcome(
                    null, new ApprovalWaiting(o.approvalId(), ExpenseAction.TYPE, r.amountMinor(), support.currency()));
        }
        return new ExpenseOutcome(
                write(UUID.randomUUID(), c, r, CurrentPrincipal.require().userId(), now), null);
    }

    /** On approval (ADR-091): checked again as it stands now, recorded under the request's id in the maker's name. */
    void recordApproved(UUID id, Map<String, Object> payload, UUID makerId) {
        ExpenseRequest r = mapper.convertValue(payload, ExpenseRequest.class);
        // A refusal here makes the request stale with its reason: the approvals module's one stale policy (ADR-091).
        BusinessClock.Reading now =
                lockAndRead(r.branchId(), support.possibleDays(r.businessDate(), null, false), r.paidFrom());
        write(id, check(r.branchId(), r, true, null, null, now), r, makerId, now);
    }

    /**
     * Every lock an expense takes, the days' first and then the savings' or the bank's (issue #1134), and only then the clock,
     * once for the whole save (issue #1637): an expense that waited past midnight is one of the new day, and sees what was
     * paid from the same money meanwhile. An unknown source is refused by {@link #paidFrom}.
     */
    private BusinessClock.Reading lockAndRead(UUID branch, SortedSet<LocalDate> days, String paidFrom) {
        // The savings cap reads the day's expenses under the same lock (ADR-080 decision 3).
        days.forEach(day -> repo.lockBranchDay(branch, day));
        CashPostings.PaidFrom from = CashPostings.PaidFrom.of(paidFrom);
        if (from != null && from != CashPostings.PaidFrom.CASH) {
            repo.lockSource(from.value(), from == CashPostings.PaidFrom.SAVINGS ? branch : null);
        }
        return support.read();
    }

    /**
     * ADR-120: the maker's date is gated when they ask; on approval the date fixed then is kept (it may be before the day
     * of the approval) and its reason, if any, is audited with the expense. An edit may keep the receipt of the expense it
     * replaces ({@code replacing}) and the source it was paid from ({@code kept}, issue #1134); both are null otherwise.
     * {@code now} is from {@link #lockAndRead}.
     */
    private Checked check(
            UUID branch,
            ExpenseRequest r,
            boolean approved,
            UUID replacing,
            CashPostings.PaidFrom kept,
            BusinessClock.Reading now) {
        LocalDate date;
        EntryDates.Backdate backdate;
        if (approved) {
            date = support.businessDate(r.businessDate(), "business_date", now.today());
            // Kept offline: a till closed since it was asked is the owner's, judged with the approver's permissions
            // (the lead's decision on the third review of #839).
            support.requireOpen(r.offline(), date, now.today(), List.of(branch));
            backdate = support.entryDates().approved(date, r.dateReason(), now.today());
        } else {
            CashbookSupport.Dated dated = support.recentEntryDate(
                    r.businessDate(),
                    "business_date",
                    r.dateReason(),
                    branch,
                    r.offline(),
                    () -> repo.firstLiveDay(branch),
                    now);
            date = dated.date();
            backdate = dated.backdate();
        }
        CategoryRow category = repo.category(r.categoryId(), false)
                .orElseThrow(() -> ApiException.validation(
                        List.of(new FieldProblem("category_id", "unknown_category", "No such expense category."))));
        ItemRow item = repo.item(r.itemId(), false)
                .orElseThrow(() -> ApiException.validation(
                        List.of(new FieldProblem("item_id", "unknown_item", "No such expense item."))));
        if (!item.categoryId().equals(category.id())) {
            throw ApiException.rule("item_not_in_category", "This item belongs to another category.")
                    .withFact("This item is not in that category.");
        }
        if (!category.active() || !item.active()) {
            throw ApiException.rule("category_inactive", "This category or item is switched off. Pick another one.")
                    .withFact("This category or item is switched off.");
        }
        String explanation = CashbookSupport.blankToNull(r.explanation());
        if (item.requiresExplanation() && (explanation == null || explanation.length() < MIN_EXPLANATION)) {
            throw ApiException.rule("explanation_required", "Say what this expense was for (at least 3 characters).")
                    .withFact("This item needs a few words on what the money was for, and the request has none.");
        }
        PartyRow party = null;
        if (r.partyId() != null) {
            party = repo.party(r.partyId())
                    .filter(PartyRow::active)
                    .orElseThrow(() -> ApiException.validation(
                            List.of(new FieldProblem("party_id", "unknown_party", "No such active beneficiary."))));
        }
        UUID receipt = checkReceipt(r.receiptDocumentId(), approved, replacing);
        CashPostings.PaidFrom from = paidFrom(r, branch, date, approved, kept, now.today());
        return new Checked(branch, date, backdate, category, item, party, explanation, receipt, from);
    }

    /**
     * Issue #1134 (ADR-167): where the money came from. Shop cash is the default and is never checked against the drawer, as
     * before. Shop savings needs {@code retail.profit.read} at the shop (the savings figures are the owner's, ADR-022 decision
     * 13) and the bank {@code retail.withdrawal.record} (the bank is the owner's, as withdrawals are); the maker's permission
     * is judged when they ask, not again on approval. Savings or bank is refused above its balance, both on the expense's day
     * and today, under the lock on that source ({@link #lockAndRead}) so two expenses sent together never spend the same money.
     *
     * <p>An edit ({@code kept} is the source of the expense it replaces) keeps that source when none is sent, and keeping it
     * needs no permission. Moving an expense off savings or the bank needs that source's permission too, so a person who may
     * not choose it cannot change it (the lead's decision on the review of #1135).
     */
    private CashPostings.PaidFrom paidFrom(
            ExpenseRequest r,
            UUID branch,
            LocalDate date,
            boolean approved,
            CashPostings.PaidFrom kept,
            LocalDate today) {
        CashPostings.PaidFrom from = CashPostings.PaidFrom.of(r.paidFrom());
        if (from == null) {
            throw ApiException.validation(
                    List.of(new FieldProblem("paid_from", "invalid", "Paid from is cash, savings or bank.")));
        }
        Principal principal = CurrentPrincipal.require();
        if (!approved
                && kept != null
                && kept != from
                && kept != CashPostings.PaidFrom.CASH
                && !mayChoose(principal, kept, branch)) {
            throw notAllowed(
                    kept == CashPostings.PaidFrom.SAVINGS
                            ? "This expense was paid from the shop's savings. Only the owner can change where it was paid from."
                            : "This expense was paid from the bank. Only the owner can change where it was paid from.");
        }
        if (from == CashPostings.PaidFrom.CASH) {
            return from;
        }
        boolean savings = from == CashPostings.PaidFrom.SAVINGS;
        if (!approved && from != kept && !mayChoose(principal, from, branch)) {
            throw notAllowed(
                    savings
                            ? "Only the owner can pay an expense from the shop's savings. Choose Shop cash."
                            : "Only the owner can pay an expense from the bank. Choose Shop cash.");
        }
        long balance = savings
                ? Math.min(figures.savingsBalance(branch, date), figures.savingsBalance(branch, today))
                : Math.min(figures.bankBalance(branch, date), figures.bankBalance(branch, today));
        if (r.amountMinor() > balance) {
            // The figure only to someone who may choose this source (review of #1135): a person keeping the source of
            // an
            // edited expense, or an approver, without that permission is told it is too small, never what it holds.
            String held = mayChoose(principal, from, branch) ? " " + support.money(Math.max(0, balance)) + "," : null;
            throw savings
                    ? ApiException.rule(
                                    "savings_too_small",
                                    (held == null
                                                    ? "The shop's savings hold less than this expense."
                                                    : "The shop's savings hold" + held + " less than this expense.")
                                            + " Enter a smaller amount or choose Shop cash.")
                            .withFact("The shop's savings hold less than this expense.")
                    : ApiException.rule(
                                    "bank_too_small",
                                    (held == null
                                                    ? "The bank holds less than this expense."
                                                    : "The bank holds" + held + " less than this expense.")
                                            + " Enter a smaller amount or choose Shop cash.")
                            .withFact("The bank holds less than this expense.");
        }
        return from;
    }

    /** Savings needs profit read at the shop, the bank the withdrawal permission (ADR-167 decision 5). */
    private static boolean mayChoose(Principal principal, CashPostings.PaidFrom source, UUID branch) {
        return switch (source) {
            case CASH -> true;
            case SAVINGS -> principal.may(CashbookSupport.PROFIT_READ, branch);
            case BANK -> principal.may(CashbookSupport.WITHDRAWAL_RECORD, branch);
        };
    }

    private static ApiException notAllowed(String words) {
        return new ApiException(
                org.springframework.http.HttpStatus.FORBIDDEN, "paid_from_not_allowed", "Not allowed", words);
    }

    /**
     * Issue #819 (ADR-124, the lead's decision on the review of #846): a receipt photo is named by one expense only, and only
     * by the person who sent it, so a photo id never makes a receipt readable anywhere else: 409 {@code receipt_taken}
     * otherwise. An edit keeps the receipt of the expense it replaces; an approval names the receipt its maker sent.
     */
    private UUID checkReceipt(UUID documentId, boolean approved, UUID replacing) {
        if (documentId == null) {
            return null;
        }
        Documents.StoredDocument d = documents
                .find(documentId)
                .filter(x -> RECEIPT_SUBJECT.equals(x.subjectType()))
                .orElseThrow(() -> ApiException.validation(List.of(
                        new FieldProblem("receipt_document_id", "unknown_document", "No such uploaded receipt."))));
        if (replacing != null && (replacing.equals(d.subjectId()) || repo.namesReceipt(replacing, documentId))) {
            return documentId;
        }
        UUID caller = CurrentPrincipal.require().userId();
        boolean sender = approved || java.util.Objects.equals(d.createdBy(), caller);
        // An expense waiting for an administrator names its photo in its request (review of #846); on approval, it.
        boolean waiting = !approved
                && approvals
                        .pendingWith(ExpenseAction.TYPE, "receipt_document_id", documentId.toString())
                        .isPresent();
        if (!sender || waiting || repo.receiptTaken(documentId, d.subjectId())) {
            throw new ApiException(
                            org.springframework.http.HttpStatus.CONFLICT,
                            "receipt_taken",
                            "Receipt photo taken",
                            "This receipt photo belongs to another expense or was sent by someone else. Add the photo again.")
                    .withFact("This receipt photo is on a different expense.");
        }
        if (!documents.stored(documentId)) {
            // The lead's decision on the second review of #846: an expense is never recorded naming a photo whose
            // file is gone (a photo no expense named for a day loses it to the nightly sweep); 422 in words.
            throw ApiException.validation(List.of(new FieldProblem(
                            "receipt_document_id",
                            "receipt_gone",
                            "This receipt photo is no longer kept. Add the photo again.")))
                    .withFact("This receipt photo is no longer kept.");
        }
        return documentId;
    }

    private Expense write(UUID id, Checked c, ExpenseRequest r, UUID by, BusinessClock.Reading now) {
        UUID branch = c.branch();
        LocalDate date = c.date();
        CategoryRow category = c.category();
        ItemRow item = c.item();
        PartyRow party = c.party();
        String explanation = c.explanation();
        long amount = r.amountMinor();
        UUID entry = books.post(
                        CashPostings.expense(branch, date, id, amount, category.expenseAccountId(), c.paidFrom()))
                .map(PostedEntry::entryId)
                .orElseThrow();
        repo.insertExpense(
                id,
                branch,
                date,
                category.id(),
                item.id(),
                category.name(),
                item.name(),
                party == null ? null : party.id(),
                amount,
                support.currency(),
                explanation,
                c.receipt(),
                now.at(),
                by,
                entry,
                c.paidFrom().value());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("business_date", date.toString());
        after.put("category", category.name());
        after.put("item", item.name());
        after.put("amount_minor", amount);
        after.put("paid_from", c.paidFrom().value());
        audit.record(AuditLog.Entry.created("retail.expense.created", "retail.expense", id, branch, after));
        support.entryDates().audit(c.backdate(), "retail.expense", id, branch);
        // Dated by the phone (issue #812), audited once the expense exists, on approval for one that waited.
        support.entryDates().auditOffline(r.offline(), date, "retail.expense", id, branch, now.today());
        return view(repo.expense(id, false).orElseThrow());
    }

    @Transactional(readOnly = true)
    ExpensePage list(
            List<UUID> branchIds,
            LocalDate from,
            LocalDate to,
            UUID categoryId,
            UUID itemId,
            boolean includeVoided,
            boolean cashOnly,
            Integer limit,
            String cursor) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(CashbookSupport.READ, branchIds);
        int size = support.limit(limit);
        Cursor.Key after = Cursor.decodeKey(cursor).orElse(null);
        List<ExpenseRow> rows = repo.expensePage(
                filter,
                from,
                to,
                categoryId,
                itemId,
                includeVoided,
                cashOnly,
                after == null ? null : after.at(),
                after == null ? null : after.id(),
                size + 1);
        boolean more = rows.size() > size;
        List<ExpenseRow> items = more ? rows.subList(0, size) : rows;
        String next = more
                ? Cursor.encode(
                        items.getLast().createdAt() + "|" + items.getLast().id())
                : null;
        // ADR-124: the receipt sent with an expense, else the newest photo added to it later, through core.documents.
        Map<UUID, UUID> later = documents.newestOf(
                RECEIPT_SUBJECT,
                items.stream()
                        .filter(e -> e.receiptDocumentId() == null)
                        .map(ExpenseRow::id)
                        .toList());
        return new ExpensePage(
                items.stream().map(e -> view(e, later.get(e.id()))).toList(), next);
    }

    Expense view(ExpenseRow e) {
        return view(e, null);
    }

    /** {@code addedLater}: the photo added to an expense recorded without a receipt (ADR-124), else null. */
    Expense view(ExpenseRow e, UUID addedLater) {
        return new Expense(
                e.id(),
                e.branchId(),
                e.businessDate(),
                e.categoryId(),
                e.categoryName(),
                e.itemId(),
                e.itemName(),
                e.partyId(),
                e.partyName(),
                e.currency(),
                e.amountMinor(),
                e.explanation(),
                e.receiptDocumentId() != null ? e.receiptDocumentId() : addedLater,
                e.by(),
                e.byName(),
                e.createdAt(),
                e.voided().voided(),
                e.voided().at(),
                e.voided().reason(),
                e.historical(),
                e.paidFrom(),
                support.voidLandsOn(
                        e.branchId(),
                        e.businessDate(),
                        CashPostings.PaidFrom.CASH.value().equals(e.paidFrom()),
                        e.voided().voided(),
                        e.historical()));
    }

    @Transactional
    Outcome<Expense> voidExpense(String key, UUID id, VoidRequest r) {
        return idempotency.once(key, "POST", PATH + "/" + id + "/void", r, Expense.class, () -> {
            String reason = support.reason(r);
            ExpenseRow row = voidable(id);
            // The same branch-day lock as the savings create and the expense create (ADR-080 decision 3).
            repo.lockBranchDay(row.branchId(), row.businessDate());
            return voidNow(row, reason, support.now());
        });
    }

    /** The reason an edited expense is voided with (issue #830). */
    static final String EDIT_REASON = "Edited: entered again with the changes";

    /**
     * Edit an expense, the owner's old app's word (issue #830): in one transaction the expense is voided (FR-RET-28) and the
     * request is recorded as a new expense at the same branch whose explanation names the one it replaces, so a refusal of
     * either leaves the old expense as it was. An edit whose new amount would wait for an administrator (ADR-091) is refused
     * with 422 {@code edit_needs_approval}: the old expense is never voided while its replacement waits.
     */
    @Transactional
    Outcome<Expense> replace(String key, UUID id, ExpenseRequest r) {
        return idempotency.once(key, "POST", PATH + "/" + id + "/replace", r, Expense.class, () -> {
            ExpenseRow row = voidable(id);
            String source = r.paidFrom() != null ? r.paidFrom() : row.paidFrom();
            // One day for the void and the new expense: every lock of both first (issue #1637).
            SortedSet<LocalDate> days = support.possibleDays(r.businessDate(), null, false);
            days.add(row.businessDate());
            BusinessClock.Reading now = lockAndRead(row.branchId(), days, source);
            Expense old = voidNow(row, EDIT_REASON, now.at());
            ExpenseRequest edited = new ExpenseRequest(
                    old.branchId(),
                    r.businessDate(),
                    r.categoryId(),
                    r.itemId(),
                    r.partyId(),
                    r.amountMinor(),
                    // Issue #838: the typed words are checked as typed (explanation_required), and only then
                    // is the link added; the link alone never meets an item's need for an explanation.
                    r.explanation(),
                    r.receiptDocumentId(),
                    r.dateReason(),
                    // Edits stay online only (issue #812).
                    null,
                    // Issue #1134: the edit keeps where the money came from unless it names another source.
                    source);
            UUID branch = branchContext.resolve(CashbookSupport.EXPENSE_RECORD, old.branchId());
            // ADR-120: the edited expense is a new entry; an earlier day is the owner's, with a reason, audited.
            Checked typed = check(branch, edited, false, id, CashPostings.PaidFrom.of(old.paidFrom()), now);
            Checked c = typed.withExplanation(linked(typed.explanation(), old.itemName(), old.businessDate()));
            if (approvals.rule(ExpenseAction.TYPE).asks(edited.amountMinor())) {
                throw ApiException.rule(
                        "edit_needs_approval",
                        "This amount needs an administrator's approval, so it cannot be edited in place. Delete the expense"
                                + " and record it again.");
            }
            return write(
                    UUID.randomUUID(), c, edited, CurrentPrincipal.require().userId(), now);
        });
    }

    /** The longest explanation an expense keeps (V34 {@code explanation varchar(500)}). */
    static final int MAX_EXPLANATION = 500;

    /**
     * The explanation of an edited expense: what was typed, then the words that name the one it replaces (issue #838). An
     * old expense with no item name is named "the expense entry", as the screen's mock does. Past 500 characters the typed
     * part is cut, never the link, so the screen still finds and strips the link on the next edit.
     */
    static String linked(String typed, String oldItemName, LocalDate oldDate) {
        String own = CashbookSupport.blankToNull(typed);
        String name = CashbookSupport.blankToNull(oldItemName);
        String link = "Replaces the " + (name == null ? "expense" : name.strip()) + " entry of " + DayWords.of(oldDate)
                + ", edited.";
        if (own == null) {
            return link;
        }
        int room = Math.max(0, MAX_EXPLANATION - link.length() - 1);
        // Cut at a whole character, never inside a pair of UTF-16 units (an emoji), which would store a lone half.
        int cut = own.length() <= room ? own.length() : room;
        if (cut > 0 && cut < own.length() && Character.isHighSurrogate(own.charAt(cut - 1))) {
            cut--;
        }
        String kept = own.substring(0, cut).stripTrailing();
        return kept.isEmpty() ? link : kept + " " + link;
    }

    /** The expense to void, its row locked: 404, already voided and imported are refused here. */
    private ExpenseRow voidable(UUID id) {
        Principal principal = CurrentPrincipal.require();
        ExpenseRow row = repo.expense(id, true)
                .filter(x -> principal.may(CashbookSupport.VOID, x.branchId()))
                .orElseThrow(ApiException::notFound);
        if (row.voided().voided()) {
            throw CashbookSupport.alreadyVoided();
        }
        if (row.historical()) {
            throw CashbookSupport.historicalRecord();
        }
        return row;
    }

    /** Voids it at {@code at}, read by the caller under the lock of its day (issue #1637). */
    private Expense voidNow(ExpenseRow row, String reason, Instant at) {
        UUID id = row.id();
        LocalDate reversedOn = support.reverseVoid(
                row.journalEntryId(),
                row.branchId(),
                row.businessDate(),
                CashPostings.PaidFrom.CASH.value().equals(row.paidFrom()),
                at,
                CashPostings.ref("Void expense", id),
                CashPostings.voidKey(CashPostings.EXPENSE, id));
        repo.markVoided("retail_expenses", id, CurrentPrincipal.require().userId(), reason, at);
        audit.record(new AuditLog.Entry(
                "retail.expense.voided",
                "retail.expense",
                id,
                row.branchId(),
                Map.of("business_date", row.businessDate().toString()),
                CashbookSupport.voidAudit(reason, reversedOn)));
        return viewWithPhoto(repo.expense(id, false).orElseThrow());
    }

    /** One expense as the list shows it, with a photo added later (review of #846), so no answer reads differently. */
    private Expense viewWithPhoto(ExpenseRow e) {
        UUID later = e.receiptDocumentId() != null
                ? null
                : documents.newestOf(RECEIPT_SUBJECT, List.of(e.id())).get(e.id());
        return view(e, later);
    }
}
