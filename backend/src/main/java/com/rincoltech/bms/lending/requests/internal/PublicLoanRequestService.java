package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.PhoneNumbers;
import com.rincoltech.bms.kernel.PushNotice;
import com.rincoltech.bms.kernel.RateBuckets;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Form;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.PublicPage;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * What anyone may do from the public page (ADR-256): see whether it is open, and send a request. Nothing here asks the members module about
 * the number, and whatever is done with a well-formed request the caller is told the same: a number that is blocked or sends too often is
 * dropped without a word. The questions whose answer the caller does learn (is the page open, is the day full) come before the number is
 * looked at.
 */
@Service
class PublicLoanRequestService {

    /** Requests kept from one phone number, for one business: five an hour. */
    static final RateBuckets.Limit PER_PHONE = new RateBuckets.Limit("loan-request-phone", 5, Duration.ofHours(1));

    /** New requests a business takes in a day, however many addresses they come from. */
    static final int PER_DAY = 200;

    static final String RECEIVED = "lending.loan_request_received";
    static final String ANSWERERS = "lending.loans.create";

    private final LoanRequestRepository repo;
    private final CurrentTenant tenant;
    private final Branches branches;
    private final AuditLog audit;
    private final ApplicationEventPublisher events;
    private final BusinessClock clock;
    private final RateBuckets phones;

    PublicLoanRequestService(
            LoanRequestRepository repo,
            CurrentTenant tenant,
            Branches branches,
            AuditLog audit,
            ApplicationEventPublisher events,
            BusinessClock clock) {
        this.repo = repo;
        this.tenant = tenant;
        this.branches = branches;
        this.audit = audit;
        this.events = events;
        this.clock = clock;
        this.phones = new RateBuckets(clock);
    }

    @Transactional(readOnly = true)
    PublicPage page() {
        CurrentTenant.Profile business = tenant.profile();
        return new PublicPage(takesRequests(business), business.name(), business.currency());
    }

    @Transactional
    void send(Form form) {
        String phone = PhoneNumbers.normaliseUganda(form.phone())
                .orElseThrow(() -> ApiException.validation(
                        List.of(new FieldProblem("phone", "invalid_phone", "Enter a Uganda mobile number."))));
        String purposeText = null;
        if (form.purposeCategory().equals("other")) {
            if (form.purposeText() == null || form.purposeText().isBlank()) {
                throw ApiException.validation(
                        List.of(new FieldProblem("purpose_text", "required", "Say what the loan is for.")));
            }
            purposeText = form.purposeText().strip();
        }
        CurrentTenant.Profile business = tenant.profile();
        if (!takesRequests(business)) {
            throw new ApiException(HttpStatus.NOT_FOUND, "not_open", "Not open", "This page is not open.");
        }
        Instant now = clock.now();
        if (repo.firstSentSince(now.minus(Duration.ofDays(1))) >= PER_DAY) {
            throw new ApiException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "too_many_today",
                    "Too many requests",
                    "The business cannot take more requests today. Try again tomorrow, or call them.");
        }
        if (!phones.tryAcquire(PER_PHONE, business.id() + " " + phone)
                || repo.blocked(phone)
                || repo.cameBefore(phone, form.requestKey())) {
            return;
        }
        repo.store(form, phone, purposeText, business.currency(), now).ifPresent(this::announce);
    }

    /** The module gate has already answered 404 when lending is off. */
    private boolean takesRequests(CurrentTenant.Profile business) {
        return repo.open() && repo.businessActive(business.slug());
    }

    /** Tells whoever may take an application, wherever their role is given: a request belongs to no branch. */
    private void announce(UUID id) {
        audit.record(
                AuditLog.Entry.created("lending.loan_request.received", LoanRequestService.SUBJECT, id, null, Map.of()),
                null,
                "system");
        List<PushNotice.Audience> audience = new ArrayList<>();
        audience.add(new PushNotice.Holders(ANSWERERS, null, null));
        branches.withoutClosed(null).forEach(b -> audience.add(new PushNotice.BranchStaff(ANSWERERS, b, null)));
        events.publishEvent(new PushNotice(
                RECEIVED,
                id.toString(),
                new PushNotice.AnyOf(audience),
                Map.of("path", "/staff/lending/requests/" + id)));
    }
}
