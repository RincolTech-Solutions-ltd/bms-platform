package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.core.tenancy.Letterheads;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Buyer;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Collector;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Consent;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.ConsentRequest;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Draft;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Promise;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.PromiseRequest;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.Reminder;
import com.rincoltech.bms.retail.sales.internal.CollectorApi.ReminderRequest;
import com.rincoltech.bms.retail.sales.internal.CollectorRepository.ConsentRow;
import com.rincoltech.bms.retail.sales.internal.CollectorRepository.Customer;
import com.rincoltech.bms.retail.sales.internal.CollectorRepository.Owing;
import com.rincoltech.bms.retail.sales.internal.CollectorRepository.PromiseRow;
import com.rincoltech.bms.retail.sales.internal.CollectorRules.Facts;
import com.rincoltech.bms.retail.sales.internal.CollectorRules.PromiseFacts;
import com.rincoltech.bms.retail.sales.internal.CollectorRules.Ranked;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The credit collector (issue #1151, ADR-179, FR-RET-126): who to chase first, a reminder our code writes from the buyer's
 * records for the owner to edit and send from the owner's own phone, the buyer's yes or stop, at most one reminder in three
 * days and only between 08:00 and 20:00, and promises to pay worked out as kept or broken from the payments. Every route is
 * {@code retail.credit.manage}, the owner's, read over the branches that permission covers. The platform sends nothing.
 */
@Service
class CollectorService {

    static final String CUSTOMER = "retail.customer";
    static final String PROMISE = "retail.credit_promise";

    /** The most buyers the list returns; the count says how many owe in all. */
    static final int MAX_ROWS = 200;

    private static final String MANAGE = "retail.credit.manage";

    private final CollectorRepository repo;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final Letterheads letterheads;
    private final AuditLog audit;

    private final Branches places;

    CollectorService(
            CollectorRepository repo,
            CurrentTenant tenant,
            BusinessClock clock,
            Letterheads letterheads,
            AuditLog audit,
            Branches places) {
        this.places = places;
        this.repo = repo;
        this.tenant = tenant;
        this.clock = clock;
        this.letterheads = letterheads;
        this.audit = audit;
    }

    private ZoneId zone() {
        return tenant.profile().timezone();
    }

    private LocalDate today() {
        return clock.today(zone());
    }

    private LocalTime timeNow() {
        return clock.now().atZone(zone()).toLocalTime();
    }

    private LocalDate dayOf(Instant instant) {
        return instant == null ? null : instant.atZone(zone()).toLocalDate();
    }

    private static List<UUID> scope() {
        return CurrentPrincipal.require().branchFilter(MANAGE, null);
    }

    /** One buyer's row with every rule applied. */
    private record View(Owing owing, String consent, LocalDate lastSent, String remind, PromiseRow promise) {}

    private List<View> views(List<Owing> rows) {
        List<UUID> ids = rows.stream().map(Owing::customerId).toList();
        Map<UUID, ConsentRow> consents = repo.consents(ids);
        Map<UUID, Instant> reminded = repo.lastReminders(ids);
        Map<UUID, PromiseRow> promises = repo.openPromises(ids);
        LocalDate today = today();
        LocalTime now = timeNow();
        List<View> out = new ArrayList<>();
        for (Owing o : rows) {
            ConsentRow c = consents.get(o.customerId());
            String consent = CollectorRules.consent(
                    c == null ? null : c.status(), c == null ? null : c.contactHash(), o.contact());
            LocalDate lastSent = dayOf(reminded.get(o.customerId()));
            String remind = CollectorRules.remind(o.owed(), o.contact(), consent, lastSent, today, now);
            out.add(new View(o, consent, lastSent, remind, promises.get(o.customerId())));
        }
        return out;
    }

    private Promise promise(PromiseRow p, LocalDate today) {
        return p == null
                ? null
                : new Promise(
                        p.id(),
                        p.promisedOn(),
                        p.amount(),
                        p.paid(),
                        CollectorRules.promiseState(p.promisedOn(), p.amount(), p.paid(), today));
    }

    /** Who to chase first, with what each buyer said, when they were last reminded and their live promise. */
    @Transactional(readOnly = true)
    Collector list() {
        List<UUID> filter = scope();
        LocalDate today = today();
        List<View> views = new ArrayList<>(views(repo.owing(filter, today, null, MAX_ROWS)));
        views.sort((a, b) -> CollectorRules.FIRST_TO_CHASE.compare(ranked(a.owing()), ranked(b.owing())));
        int dueToday = 0;
        int broken = 0;
        List<Buyer> buyers = new ArrayList<>();
        for (View v : views) {
            Promise p = promise(v.promise(), today);
            if (p != null && CollectorRules.DUE_TODAY.equals(p.state())) {
                dueToday++;
            }
            if (p != null && CollectorRules.BROKEN.equals(p.state())) {
                broken++;
            }
            Owing o = v.owing();
            buyers.add(new Buyer(
                    o.customerId(),
                    o.name(),
                    o.contact() == null || o.contact().isBlank() ? null : o.contact(),
                    o.owed(),
                    o.daysOwing(),
                    o.oldestOverdueDays(),
                    o.lastPurchaseOn(),
                    v.consent(),
                    v.lastSent(),
                    v.remind(),
                    CollectorRules.nextRemindOn(v.lastSent()),
                    p));
        }
        CollectorRepository.OwedTotals owed = repo.owedTotals(filter, today);
        return new Collector(
                today,
                tenant.profile().currency(),
                CollectorRules.REMIND_GAP_DAYS,
                repo.owingCount(filter, today),
                owed.withRecord(),
                owed.withoutRecord(),
                dueToday,
                broken,
                buyers,
                places.cover(filter),
                repo.closedShops(filter, today));
    }

    private static Ranked ranked(Owing o) {
        return new Ranked(o.customerId(), o.name(), o.owed(), o.daysOwing());
    }

    /** The buyer's row, or 404 for a buyer of no record here; a buyer who owes nothing has an empty row. */
    private View view(UUID customerId) {
        Customer customer = repo.customer(customerId).orElseThrow(ApiException::notFound);
        List<Owing> rows = repo.owing(scope(), today(), customerId, 1);
        Owing owing = rows.isEmpty()
                ? new Owing(customerId, customer.name(), customer.contact(), 0, 0, null, null, null)
                : rows.getFirst();
        return views(List.of(owing)).getFirst();
    }

    private static ApiException blocked(String reason) {
        String words = switch (reason) {
            case CollectorRules.NOTHING_OWED -> "This buyer owes nothing, so there is nothing to remind them of.";
            case CollectorRules.NO_PHONE -> "This buyer has no phone number on their record. Add one first.";
            case CollectorRules.STOPPED -> "This buyer asked for no more reminders.";
            case CollectorRules.NUMBER_CHANGED ->
                "This buyer's number changed since they agreed to reminders. Ask them again on the new number.";
            case CollectorRules.NOT_AGREED ->
                "Ask this buyer first if they agree to get reminders, and record their yes.";
            case CollectorRules.TOO_SOON ->
                "This buyer was reminded less than " + CollectorRules.REMIND_GAP_DAYS + " days ago.";
            default -> "Reminders go between 8 in the morning and 8 in the evening.";
        };
        return new ApiException(
                HttpStatus.CONFLICT,
                "reminder_blocked",
                "Reminder not allowed now",
                words,
                List.of(),
                Map.<String, Object>of("reason", reason));
    }

    /** The reminder our code writes from the buyer's records (ADR-179 decision 1); only while a reminder may go now. */
    @Transactional(readOnly = true)
    Draft draft(UUID customerId) {
        View v = view(customerId);
        if (!CollectorRules.OK.equals(v.remind())) {
            throw blocked(v.remind());
        }
        Owing o = v.owing();
        LocalDate today = today();
        Promise p = promise(v.promise(), today);
        String currency = tenant.profile().currency();
        String text = CollectorRules.draft(new Facts(
                o.name(),
                letterheads.current().displayName(),
                o.owed(),
                currency,
                o.lastPurchaseOn(),
                o.oldestDueOn(),
                p == null || CollectorRules.KEPT.equals(p.state())
                        ? null
                        : new PromiseFacts(p.promisedOn(), p.amountMinor(), p.state())));
        return new Draft(customerId, text, o.owed(), currency, o.contact());
    }

    /** The buyer's yes or stop (ADR-179 decision 2); a yes is for the number on their record now. */
    @Transactional
    Consent consent(UUID customerId, ConsentRequest r) {
        Customer customer = repo.customer(customerId).orElseThrow(ApiException::notFound);
        boolean agreed = CollectorRules.AGREED.equals(r.status());
        if (agreed && r.how() == null) {
            throw ApiException.validation(List.of(new FieldProblem(
                    "how", "required", "Say how the buyer agreed: in person, on the phone or in writing.")));
        }
        if (!agreed && r.how() != null) {
            throw ApiException.validation(List.of(new FieldProblem("how", "not_allowed", "A stop needs no how.")));
        }
        if (agreed && CollectorRules.digits(customer.contact()).length() < 8) {
            throw ApiException.rule(
                    "no_phone", "This buyer has no phone number on their record. Add one before recording their yes.");
        }
        repo.lock(customerId);
        ConsentRow before = repo.consents(List.of(customerId)).get(customerId);
        UUID by = CurrentPrincipal.require().userId();
        repo.saveConsent(
                customerId,
                r.status(),
                agreed ? r.how() : null,
                agreed ? CollectorRules.contactHash(customer.contact()) : null,
                by);
        Map<String, Object> was = new LinkedHashMap<>();
        Map<String, Object> now = new LinkedHashMap<>();
        was.put("reminders", before == null ? CollectorRules.NOT_ASKED : before.status());
        now.put("reminders", r.status());
        if (agreed) {
            now.put("how", r.how());
        }
        audit.record(
                new AuditLog.Entry("retail.customer.reminder_consent_changed", CUSTOMER, customerId, null, was, now));
        ConsentRow after = repo.consents(List.of(customerId)).get(customerId);
        return new Consent(customerId, r.status(), after.how(), after.changedAt());
    }

    /**
     * Records a reminder the owner sends from their own phone (ADR-179 decisions 3 and 4): refused (409 {@code
     * reminder_blocked}) unless every rule lets it go now. Under the buyer's lock, so two taps cannot both pass the gap.
     */
    @Transactional
    Reminder remind(UUID customerId, ReminderRequest r) {
        repo.customer(customerId).orElseThrow(ApiException::notFound);
        repo.lock(customerId);
        View v = view(customerId);
        if (!CollectorRules.OK.equals(v.remind())) {
            throw blocked(v.remind());
        }
        UUID id = UUID.randomUUID();
        String currency = tenant.profile().currency();
        UUID by = CurrentPrincipal.require().userId();
        Instant sentAt =
                repo.insertReminder(id, customerId, r.channel(), v.owing().owed(), currency, by, clock.now());
        audit.record(AuditLog.Entry.created(
                "retail.customer.reminder_sent",
                CUSTOMER,
                customerId,
                null,
                Map.<String, Object>of(
                        "channel", r.channel(), "owed_minor", v.owing().owed())));
        return new Reminder(
                id,
                customerId,
                r.channel(),
                v.owing().owed(),
                currency,
                sentAt,
                CollectorRules.nextRemindOn(dayOf(sentAt)));
    }

    /**
     * Records "I'll pay on that day" (ADR-179 decision 5): today or up to 60 days ahead, more than zero and at most what the
     * buyer owes; a live promise of the buyer is replaced.
     */
    @Transactional
    Promise promise(UUID customerId, PromiseRequest r) {
        repo.customer(customerId).orElseThrow(ApiException::notFound);
        LocalDate today = today();
        List<FieldProblem> problems = new ArrayList<>();
        if (r.promisedOn().isBefore(today)) {
            problems.add(new FieldProblem("promised_on", "in_the_past", "A promise is for today or a day ahead."));
        } else if (r.promisedOn().isAfter(today.plusDays(CollectorRules.PROMISE_MAX_DAYS))) {
            problems.add(new FieldProblem(
                    "promised_on",
                    "too_far",
                    "A promise is for a day at most " + CollectorRules.PROMISE_MAX_DAYS + " days ahead."));
        }
        repo.lock(customerId);
        List<Owing> rows = repo.owing(scope(), today, customerId, 1);
        long owed = rows.isEmpty() ? 0 : rows.getFirst().owed();
        if (owed <= 0) {
            throw ApiException.rule("nothing_owed", "This buyer owes nothing, so there is nothing to promise.");
        }
        if (r.amountMinor() > owed) {
            problems.add(new FieldProblem("amount_minor", "above_owed", "A promise is at most what the buyer owes."));
        }
        if (!problems.isEmpty()) {
            throw ApiException.validation(problems);
        }
        UUID by = CurrentPrincipal.require().userId();
        repo.replaceOpenPromise(customerId, by);
        UUID id = UUID.randomUUID();
        repo.insertPromise(
                id,
                customerId,
                r.promisedOn(),
                r.amountMinor(),
                tenant.profile().currency(),
                by,
                today,
                repo.owedSaleIds(customerId),
                clock.now());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("customer_id", customerId);
        after.put("promised_on", r.promisedOn().toString());
        after.put("amount_minor", r.amountMinor());
        audit.record(AuditLog.Entry.created("retail.customer.promise_recorded", PROMISE, id, null, after));
        return promise(repo.openPromises(List.of(customerId)).get(customerId), today);
    }

    /** Cancels the buyer's live promise: 404 when it is not theirs, 409 {@code promise_closed} when no longer live. */
    @Transactional
    void cancel(UUID customerId, UUID promiseId) {
        repo.customer(customerId).orElseThrow(ApiException::notFound);
        repo.lock(customerId);
        String status = repo.promiseStatus(customerId, promiseId).orElseThrow(ApiException::notFound);
        UUID by = CurrentPrincipal.require().userId();
        if (!"open".equals(status) || repo.cancelPromise(customerId, promiseId, by) == 0) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "promise_closed",
                    "Promise already closed",
                    "This promise was already cancelled or replaced by a newer one.");
        }
        audit.record(new AuditLog.Entry(
                "retail.customer.promise_cancelled",
                PROMISE,
                promiseId,
                null,
                Map.<String, Object>of("status", "open"),
                Map.<String, Object>of("status", "cancelled")));
    }
}
