package com.rincoltech.bms.lending.watch;

import java.util.List;
import java.util.UUID;

/**
 * Loans to watch for the assistant (issue #1393, ADR-220): the same findings, in the same order and the same words as {@code GET
 * /api/v1/lending/watch}, for the signed-in person's branches of {@link #PERMISSION}. In a sentence every officer, loan, member,
 * product and branch is still a token, <code>{o:&lt;uuid&gt;}</code> and so on, so that a name is put in for the screen alone and a
 * code for a model.
 */
public interface LoanWatchFindings {

    String PERMISSION = "lending.reports.portfolio";

    /** The first {@code most} findings, the most money at risk first; empty for a caller without {@link #PERMISSION}. */
    List<Told> forCaller(int most);

    /**
     * @param kind the closed word of what was found, for example {@code first_miss}
     * @param sentence one whole sentence with tokens
     * @param nextStep what to do about it, or null
     * @param linkKind {@code loan}, {@code member} or {@code insights}
     * @param linkId the loan or member, else null
     */
    record Told(String kind, String sentence, String nextStep, String linkKind, UUID linkId) {}
}
