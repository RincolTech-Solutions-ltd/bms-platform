package com.rincoltech.bms.lending.reports.internal;

import com.rincoltech.bms.core.reporting.ReportOutput;

/** What a report of the loan book on a past date says of itself: the figures follow what is recorded later (ADR-222). */
final class PastDate {

    static final String NOTE =
            "Worked out from what is recorded now: a payment recorded or reversed later can change these figures.";

    private PastDate() {}

    static void note(ReportOutput out, boolean live) {
        if (!live) {
            out.note(NOTE);
        }
    }
}
