package com.rincoltech.bms.lending.watch.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** The body of {@code GET /api/v1/lending/watch} (chapter 7 section 7.11.22a). */
final class WatchApi {

    private WatchApi() {}

    /**
     * Loans to watch for the caller's branches, ranked by the money at risk.
     *
     * @param more findings found beyond those listed
     * @param note this week's note in plain words, for a caller who sees every branch; null otherwise or when there is none
     */
    @Schema(name = "LoanWatch")
    record LoanWatch(LocalDate asOf, String currency, List<WatchFinding> findings, int more, WatchNote note) {

        LoanWatch {
            findings = List.copyOf(findings);
        }
    }

    /**
     * One finding.
     *
     * @param kind {@code first_miss}, {@code paying_later}, {@code ending_with_balance}, {@code vintage_arrears},
     *     {@code officer_facts}, {@code receipts_reversed}, {@code back_dated_receipts}, {@code repeat_reschedules},
     *     {@code several_loans}, {@code above_limit} or {@code no_guarantor}
     * @param check {@code slipping}, {@code trend}, {@code officer}, {@code cash} or {@code risk}
     * @param severity {@code high}, {@code medium} or {@code low}
     * @param linkKind {@code loan}, {@code member} or {@code insights}
     * @param linkId the loan or member; null for the insights page
     */
    @Schema(name = "LoanWatchFinding")
    record WatchFinding(
            String kind,
            String check,
            String severity,
            String sentence,
            long atRiskMinor,
            int count,
            String linkKind,
            UUID linkId) {}

    /** The week's note: the top findings in plain words, written by the AI assistant and checked by our code. */
    @Schema(name = "LoanWatchNote")
    record WatchNote(LocalDate weekOf, Instant writtenAt, List<WatchLine> lines) {

        WatchNote {
            lines = List.copyOf(lines);
        }
    }

    @Schema(name = "LoanWatchLine")
    record WatchLine(String text, String linkKind, UUID linkId) {}
}
