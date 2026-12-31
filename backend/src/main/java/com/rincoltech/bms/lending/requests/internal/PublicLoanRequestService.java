package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.ClientAddresses;
import com.rincoltech.bms.kernel.PhoneNumbers;
import com.rincoltech.bms.kernel.PushNotice;
import com.rincoltech.bms.kernel.RateBuckets;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Form;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.PublicPage;
import com.rincoltech.bms.lending.requests.internal.LoanRequestRepository.Details;
import com.rincoltech.bms.lending.requests.internal.LoanRequestRepository.Stored;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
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

    /** Of those, what one internet address can send a business in 24 hours: many phones of a mobile network share one address. */
    static final int PER_ADDRESS_A_DAY = 40;

    /** Requests a day staff get a notice for. The next one brings one last notice, that more are waiting; the list shows all. */
    static final int NOTICES_A_DAY = 20;

    /**
     * Control characters and halves of a surrogate pair. PostgreSQL refuses the first of them (NUL) when a row is stored, which a blocked
     * number never reaches, so all are refused before the number is looked at.
     */
    private static final Pattern NOT_TEXT = Pattern.compile("[\\p{Cc}\\p{Cs}]");

    static final String RECEIVED = "lending.loan_request_received";
    static final String WAITING = "lending.loan_requests_waiting";
    static final String ANSWERERS = "lending.loans.create";

    private final LoanRequestRepository repo;
    private final CurrentTenant tenant;
    private final Branches branches;
    private final AuditLog audit;
    private final ApplicationEventPublisher events;
    private final BusinessClock clock;
    private final RateBuckets phones;
    private final AddressDays addresses;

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
        this.addresses = new AddressDays(PER_ADDRESS_A_DAY);
    }

    @Transactional(readOnly = true)
    PublicPage page() {
        CurrentTenant.Profile business = tenant.profile();
        return new PublicPage(takesRequests(business), business.name(), business.currency());
    }

    @Transactional
    void send(Form form, String address) {
        String fullName = text("full_name", form.fullName());
        String said = text("purpose_text", form.purposeText());
        if (fullName.isEmpty()) {
            throw invalid("full_name", "required", "Say your name.");
        }
        String phone = PhoneNumbers.normaliseUganda(form.phone())
                .orElseThrow(() -> invalid("phone", "invalid_phone", "Enter a Uganda mobile number."));
        String purposeText = null;
        if (form.purposeCategory().equals("other")) {
            if (said.isEmpty()) {
                throw invalid("purpose_text", "required", "Say what the loan is for.");
            }
            purposeText = said;
        }
        CurrentTenant.Profile business = tenant.profile();
        if (!takesRequests(business)) {
            throw new ApiException(HttpStatus.NOT_FOUND, "not_open", "Not open", "This page is not open.");
        }
        Instant now = clock.now();
        // Every sending of an address counts, whatever becomes of it, so that the count tells nothing of the numbers it
        // tried.
        if (repo.firstSentSince(now.minus(Duration.ofDays(1))) >= PER_DAY
                || !addresses.take(business.id() + " " + ClientAddresses.key(address), now)) {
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
        Details details = new Details(
                fullName,
                form.amountMinor(),
                business.currency(),
                form.purposeCategory(),
                purposeText,
                form.termCount(),
                form.termUnit());
        LocalDate day = clock.today(business.timezone());
        long today = repo.firstSentSince(day.atStartOfDay(business.timezone()).toInstant());
        Stored stored = repo.store(details, phone, form.requestKey(), now);
        switch (stored.outcome()) {
            case NEW -> {
                audit("lending.loan_request.received", stored.id());
                if (today < NOTICES_A_DAY) {
                    announce(RECEIVED, stored.id().toString(), "/staff/lending/requests/" + stored.id());
                } else {
                    // The day is the event, so everyone is told once however many more come.
                    announce(WAITING, day.toString(), "/staff/lending/requests");
                }
            }
            case CHANGED -> audit("lending.loan_request.changed", stored.id());
            case SAME -> {}
        }
    }

    /** The text without the space around it, empty when there is none; 422 when it holds what is not text. */
    private static String text(String field, String typed) {
        String text = typed == null ? "" : typed;
        if (NOT_TEXT.matcher(text).find()) {
            throw invalid(field, "invalid_text", "Use letters, numbers and ordinary signs only.");
        }
        // Also the spaces strip() leaves, such as the one that does not break.
        return text.codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c))
                ? ""
                : text.strip();
    }

    private static ApiException invalid(String field, String code, String message) {
        return ApiException.validation(List.of(new FieldProblem(field, code, message)));
    }

    private void audit(String action, UUID id) {
        audit.recordWithoutAddress(AuditLog.Entry.created(action, LoanRequestService.SUBJECT, id, null, Map.of()));
    }

    /** The module gate has already answered 404 when lending is off. */
    private boolean takesRequests(CurrentTenant.Profile business) {
        return repo.open() && repo.businessActive(business.slug());
    }

    /** Tells whoever may take an application, wherever their role is given: a request belongs to no branch. */
    private void announce(String template, String eventRef, String path) {
        List<PushNotice.Audience> audience = new ArrayList<>();
        audience.add(new PushNotice.Holders(ANSWERERS, null, null));
        branches.withoutClosed(null).forEach(b -> audience.add(new PushNotice.BranchStaff(ANSWERERS, b, null)));
        events.publishEvent(new PushNotice(template, eventRef, new PushNotice.AnyOf(audience), Map.of("path", path)));
    }
}
