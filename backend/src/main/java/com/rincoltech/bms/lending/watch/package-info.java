/**
 * Lending: Loans to watch (issue #1154, ADR-193; FR-INS-10, FR-INS-11). A weekly early warning for the owner of a lending
 * business: deterministic checks over the loan book, each compared with the business's own history, that list the loans,
 * officers and patterns worth a look, every one with its kind, a plain sentence with its amounts and counts, a severity,
 * the money at risk and a link to the screen behind it, ranked by the money at risk. Five families of checks: borrowers
 * starting to slip, missed-payment trends by product, branch and month of disbursement, loan officer facts (never blame, and never about the platform's own staff who set the business up),
 * cash discipline, and risky patterns (repeated reschedules, several active loans, above the product's limit, no
 * guarantor where the product asks for one).
 *
 * <p>It reads the loan tables with plain SQL, read only, under row-level security, as {@code lending.insights} does
 * (ADR-030 decision 1); it never writes them. Every sentence and next step is written by our code: until ADR-212 the
 * assistant wrote a weekly note over the top three findings, whose rows stay in {@code lending_watch_notes} (V180) and are no
 * longer read or written.
 */
@ApplicationModule(
        id = "lending.watch",
        displayName = "Lending: Loans to watch",
        allowedDependencies = {"kernel", "core.tenancy", "core.identity"})
package com.rincoltech.bms.lending.watch;

import org.springframework.modulith.ApplicationModule;
