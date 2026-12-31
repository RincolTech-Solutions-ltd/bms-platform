/**
 * Lending: loan requests from the public link (issue #1823, ADR-256; FR-ORG-10 to FR-ORG-13; chapter 7 section 7.11.13a). A request is what a
 * customer sent from the page without signing in: not a loan, so nothing that counts loans reads it.
 * {@link com.rincoltech.bms.lending.requests.LoanRequests} is the port with which {@code lending.loans} marks one taken.
 */
@ApplicationModule(
        id = "lending.requests",
        displayName = "Lending: Loan requests",
        allowedDependencies = {"kernel", "core.tenancy", "core.audit", "lending.members"})
package com.rincoltech.bms.lending.requests;

import org.springframework.modulith.ApplicationModule;
