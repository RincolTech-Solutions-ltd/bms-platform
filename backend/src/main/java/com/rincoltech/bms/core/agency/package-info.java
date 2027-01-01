/**
 * Core: agent banking and mobile money counted every morning and evening (issue #1878, ADR-260). A line is a bank or a mobile money
 * network the counter holds a float on; a day is one branch's counter on one business day: the morning count of cash and every
 * float, the money put in or taken out during the day, and the evening count. Counted less expected is short or over. In the core so
 * that a business with only lending, only retail, or both uses the same pages; it touches no ledger, cash book, savings or loan money.
 * Routes at {@code /api/v1/agency} (chapter 7 section 7.11.29), tables {@code agency_*} (migration V210).
 */
@ApplicationModule(
        id = "core.agency",
        displayName = "Core: Agent banking",
        allowedDependencies = {"kernel", "core.tenancy", "core.audit", "core.operations"})
package com.rincoltech.bms.core.agency;

import org.springframework.modulith.ApplicationModule;
