package com.rincoltech.bms.lending.requests.internal;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.PublicEndpoint;
import com.rincoltech.bms.kernel.RateBuckets;
import com.rincoltech.bms.kernel.RequestContext;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Accepted;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.Form;
import com.rincoltech.bms.lending.requests.internal.LoanRequestApi.PublicPage;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/v1/lending/public/loan-requests}: a customer asks for a loan from the business's link, with no sign-in (issue #1823). The
 * tenant is the one of the address. Every well-formed request gets the same 202 after at least the same time, so the page cannot be used
 * to find out whose number the business knows.
 */
@RestController
@RequestMapping(path = "/api/v1/lending/public/loan-requests", produces = MediaType.APPLICATION_JSON_VALUE)
@Tag(name = "lending-loan-requests")
class PublicLoanRequestController {

    /** Requests from one internet address: 30 an hour, since a mobile network puts many phones behind one address. */
    static final RateBuckets.Limit PER_ADDRESS = new RateBuckets.Limit("loan-request-address", 30, Duration.ofHours(1));

    static final String ANSWER = "Your request was sent. The business will call you.";

    private final PublicLoanRequestService service;
    private final RateBuckets addresses;
    private final long minResponseMillis;

    PublicLoanRequestController(
            PublicLoanRequestService service,
            BusinessClock clock,
            @Value("${bms.auth.reset-min-response-ms:400}") long minResponseMillis) {
        this.service = service;
        this.addresses = new RateBuckets(clock);
        this.minResponseMillis = minResponseMillis;
    }

    @GetMapping
    @PublicEndpoint
    @Operation(
            summary = "Whether the business takes loan requests from its link, and its name and currency (issue #1823)",
            operationId = "getPublicLoanRequestPage")
    PublicPage page() {
        return service.page();
    }

    @PostMapping
    @PublicEndpoint
    @Operation(
            summary = "Ask for a loan without signing in; the answer never says what the business knows of the number"
                    + " (issue #1823)",
            operationId = "sendPublicLoanRequest")
    @ResponseStatus(HttpStatus.ACCEPTED)
    Accepted send(@Valid @RequestBody Form form) {
        String address = RequestContext.clientIp();
        addresses.acquire(PER_ADDRESS, address);
        long started = System.nanoTime();
        try {
            service.send(form, address);
        } finally {
            pad(started);
        }
        return new Accepted(ANSWER);
    }

    private void pad(long startedNanos) {
        long remaining = minResponseMillis - (System.nanoTime() - startedNanos) / 1_000_000;
        if (remaining > 0) {
            try {
                Thread.sleep(remaining);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
