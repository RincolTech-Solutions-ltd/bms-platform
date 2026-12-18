/**
 * Lending: Loans to watch (issue #1154, ADR-193; FR-INS-10, FR-INS-11). A weekly early warning for the owner of a lending
 * business: deterministic checks over the loan book, each compared with the business's own history, that list the loans,
 * officers and patterns worth a look, every one with its kind, a plain sentence with its amounts and counts, a severity,
 * the money at risk and a link to the screen behind it, ranked by the money at risk. Five families of checks: borrowers
 * starting to slip, missed-payment trends by product, branch and month of disbursement, loan officer facts (never blame),
 * cash discipline, and risky patterns (repeated reschedules, several active loans, above the product's limit, no
 * guarantor where the product asks for one).
 *
 * <p>It reads the loan tables with plain SQL, read only, under row-level security, as {@code lending.insights} does
 * (ADR-030 decision 1); it never writes them. Its one table is the stored weekly note ({@code lending_watch_notes},
 * V180): once a week the cheap AI of the assistant rewrites the top three findings in plain words through
 * {@code core.ai}'s gate (purpose {@code loan_watch}), with officers, loans, products and branches sent only as codes such
 * as Officer A, and our code checks every number and code in its answer before it is kept. With the assistant off, or an
 * answer refused, the card shows the deterministic sentences only.
 */
@ApplicationModule(
        id = "lending.watch",
        displayName = "Lending: Loans to watch",
        allowedDependencies = {"kernel", "core.ai", "core.jobs", "core.tenancy"})
package com.rincoltech.bms.lending.watch;

import org.springframework.modulith.ApplicationModule;
