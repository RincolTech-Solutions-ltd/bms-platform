package com.rincoltech.bms.lending.requests;

import java.util.UUID;

/** What the loans module tells about a request a customer sent from the public link (ADR-256). */
public interface LoanRequests {

    /**
     * Marks an open request taken by this application, in the caller's transaction. 422 on {@code loan_request_id} when there is no such
     * request, 409 {@code loan_request_answered} when it was taken or refused before.
     */
    void taken(UUID requestId, UUID loanId);
}
