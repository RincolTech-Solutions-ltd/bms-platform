package com.rincoltech.bms.retail.reports;

import java.time.LocalDate;
import java.util.UUID;

// JUSTIFICATION-A3: issue #1272 needs the cash book's own figure in a report; no port gave the cash in hand by day.
/**
 * The cash in hand of a shop at the end of a day, from the ledger, the same figure the cash summary closes a day with
 * (issue #1272, ADR-202). The cash book answers it; it sits here, beside {@link CashGapCauses}, because a report may not
 * depend on the cash book (ADR-022 decision 1). It applies no permission: the figure is for holders of {@code
 * retail.profit.read} only (ADR-022 decision 13), so a caller shows it only to them.
 */
public interface CashOnHand {

    /** The cash in hand in minor units at the end of {@code day}, for the bound tenant. */
    long at(UUID branchId, LocalDate day);
}
