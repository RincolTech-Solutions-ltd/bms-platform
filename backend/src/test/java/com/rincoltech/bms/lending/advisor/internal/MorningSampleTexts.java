package com.rincoltech.bms.lending.advisor.internal;

import java.util.List;

/**
 * The briefs of the ten made-up businesses of {@link com.rincoltech.bms.lending.insights.internal.MorningSamples}, as the owner
 * reads them on 22 December 2026: each point with what is happening, why it matters today and, in brackets, what to do. The unit
 * test and the integration test over the real services both hold the code to these words.
 */
final class MorningSampleTexts {

    private MorningSampleTexts() {}

    static final List<String> ALL = List.of("""
            A usual morning
            UGX 500,000 is due today on 2 loans and is not paid yet. Any loan not paid today is late tomorrow. [See \
            who to remind today]
            UGX 910,000 is late on 2 loans. UGX 650,000 of it is with Test Borrower 01, 12 days late. [Start with Test \
            Borrower 01]
            2 loan applications, UGX 1,400,000 in all, are waiting for a decision. The first was sent in 6 days ago, \
            on 16 December. [Decide on the first one]\
            """, """
            A tiny lender with two loans
            UGX 110,000 is due today from Test Borrower 01 and is not paid yet. If it is not paid today, the loan is \
            late tomorrow. [Remind them today]\
            """, """
            A quiet day
            Nothing needs you today: no payment is late or due. Next is UGX 260,000 on Thursday 24 December.\
            """, """
            A bad day
            UGX 5,771,000 is late, on all 10 loans running. Borrowers paid UGX 150,000 from 1 to 21 December, down \
            from UGX 5,921,000 in the same days of November. [Call the borrowers, largest amount first]
            2 approved loans, UGX 6,500,000 in all, are not paid out yet. Nothing falls due from borrowers by 29 \
            December. [Check your cash before you pay out]\
            """, """
            More to pay out than is coming in
            An investment worth UGX 2,240,000 ended on 15 December and is not paid back yet. The investor has waited 7 \
            days. [Pay it back or renew it]
            Test Borrower 04's loan of UGX 3,000,000 is approved but not paid out. Investments worth UGX 5,600,000 \
            also end by 29 December, to pay back or renew. Only UGX 413,333 falls due from borrowers by 29 December. \
            [Check your cash before you pay out]
            Test Borrower 05's application for UGX 800,000 is waiting to be appraised. It was sent in yesterday. [Have \
            it appraised]\
            """, """
            Old debts, on a Tuesday
            Test Borrower 05 is 12 days late with UGX 216,666. The oldest unpaid payment was due on 10 December. [Call \
            them and agree a day to pay]
            Another UGX 3,960,000 is on 4 loans more than 90 days late.\
            """, """
            Weekly loans to market sellers
            UGX 290,000 is due today on 9 loans and is not paid yet. 2 of them are already late with an earlier \
            payment. [See who to remind today]
            UGX 76,000 is late on 3 loans. 1 of them fell behind yesterday. [Call that borrower today]\
            """, """
            A big loan about to end
            Test Borrower 01's loan ends on Tuesday 29 December with UGX 9,920,000 still to pay. That is 55% of \
            everything borrowers owe. [Ask now how they will pay it]\
            """, """
            A good month
            Nothing needs you today: no payment is late or due. Borrowers paid UGX 1,408,333 from 1 to 21 December, up \
            from UGX 433,333 in the same days of November.\
            """, """
            Just starting
            2 loan applications, UGX 800,000 in all, are waiting to be appraised. The first was sent in 3 days ago, on \
            19 December. [Have the first one appraised]\
            """, """
            Old debts, on a Monday
            UGX 4,176,666 is late on 5 loans. UGX 3,960,000 of it is on 4 loans that are more than 90 days late. \
            [Decide what to do with the oldest loans]\
            """);
}
