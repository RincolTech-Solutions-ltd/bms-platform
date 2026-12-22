package com.rincoltech.bms.lending.watch.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.CheckedCall.Verdict;
import com.rincoltech.bms.core.ai.internal.RealAnswers;
import com.rincoltech.bms.core.ai.internal.RealAnswers.Judged;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/** Real answers for the weekly note on loans to watch (issue #1371); see {@link RealAnswers} for how to run it. */
@EnabledIfEnvironmentVariable(named = RealAnswers.KEY, matches = ".+")
class WatchRealAnswersTest {

    @Test
    void theWeeklyNote() throws Exception {
        assertThat(RealAnswers.run("loan_watch", notes(RealAnswers.cases())).goodEnough())
                .isTrue();
    }

    static List<RealAnswers.Case> notes(int n) {
        List<RealAnswers.Case> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Random r = new Random(3371L + i);
            // Some of the checks find something in any one week; the note is about the three with the most money at
            // risk.
            List<Finding> all = findings(r, new long[] {1, 10, 100}[i % 3]);
            Collections.shuffle(all, r);
            List<Finding> top = WatchService.rank(all.subList(0, 1 + i % 8));
            WatchWriter.Coded coded = WatchWriter.code(top.subList(0, Math.min(WatchWriter.TOP, top.size())));
            out.add(new RealAnswers.Case(
                    String.format("%02d-findings-%d", i + 1, coded.sentences().size()),
                    WatchWriter.request(coded),
                    answer -> {
                        Verdict<List<WatchWriter.Line>> v = WatchWriter.check(answer, coded);
                        return v.value() == null
                                ? new Judged(false, List.of(v.refusedBy()), List.of())
                                : new Judged(
                                        true,
                                        List.of(),
                                        v.value().stream()
                                                .map(WatchWriter.Line::text)
                                                .toList());
                    }));
        }
        return out;
    }

    private static UUID id(Random r) {
        return new UUID(r.nextLong(), r.nextLong());
    }

    private static String ugx(Random r, long scale) {
        return Words.money(scale * (30 + r.nextInt(900)) * 500, "UGX");
    }

    private static Finding of(String kind, long atRisk, String text) {
        return new Finding(kind, "risk", "high", text, atRisk, 1, "insights", null);
    }

    private static WatchQueries.Officer officer(Random r, long scale, long paidPercent) {
        WatchQueries.Officer o = new WatchQueries.Officer();
        o.due = scale * (900 + r.nextInt(4000)) * 1000;
        o.paid = o.due * paidPercent / 100;
        o.newArrears = r.nextInt(9);
        o.writeOffs = r.nextInt(3);
        o.writtenOffMinor = o.writeOffs * scale * 210_000;
        o.reschedules = r.nextInt(4);
        o.early = r.nextInt(6);
        o.earlyOwed = o.early * scale * 130_000;
        return o;
    }

    /** One of every sentence the checks write (WatchQueries), with made-up figures. */
    private static List<Finding> findings(Random r, long scale) {
        LocalDate day = LocalDate.of(2026, 11, 3).plusDays(r.nextInt(40));
        List<Finding> out = new ArrayList<>();
        out.add(of(
                "first_miss",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.loan(id(r)) + " paid its first " + (3 + r.nextInt(8)) + " instalments on time, then "
                        + (r.nextBoolean() ? "paid only part of the one" : "missed the one") + " due "
                        + Words.day(day) + ": " + ugx(r, scale) + " unpaid. " + ugx(r, scale * 5)
                        + " is still owed."));
        out.add(of(
                "paying_later",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.loan(id(r)) + " paid its last three instalments later each time ("
                        + Words.list(List.of(
                                Words.late(r.nextInt(3)), Words.late(3 + r.nextInt(4)), Words.late(8 + r.nextInt(9))))
                        + "). " + ugx(r, scale) + " is still owed."));
        out.add(of(
                "ending_with_balance",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.loan(id(r)) + " is due to finish on " + Words.day(day.plusDays(9)) + " with " + ugx(r, scale)
                        + " still owed, " + (50 + r.nextInt(50)) + "% of the " + ugx(r, scale * 2) + " lent."));
        LocalDate month = LocalDate.of(2026, 8, 1);
        out.addAll(WatchQueries.vintageFindings(
                List.of(
                        new WatchQueries.Vintage(
                                id(r), id(r), month, 8 + r.nextInt(9), 4 + r.nextInt(4), scale * 2_310_000),
                        new WatchQueries.Vintage(id(r), id(r), month, 90, 4, scale * 900_000)),
                "UGX"));
        Map<UUID, WatchQueries.Officer> officers = new LinkedHashMap<>();
        officers.put(id(r), officer(r, scale, 20 + r.nextInt(40)));
        officers.put(id(r), officer(r, scale, 45 + r.nextInt(40)));
        officers.put(id(r), officer(r, scale * 3, 92));
        out.addAll(WatchQueries.officerFindings(officers, "UGX"));
        out.addAll(WatchQueries.reversedFindings(
                List.of(
                        new WatchQueries.Cashier(id(r), 40 + r.nextInt(20), 12 + r.nextInt(9), scale * 412_000),
                        new WatchQueries.Cashier(id(r), 300, 3, scale * 9000)),
                "UGX"));
        out.add(of(
                "back_dated_receipts",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.officer(id(r)) + " entered " + (4 + r.nextInt(9)) + " cash payments (" + ugx(r, scale)
                        + ") in the last 4 weeks dated 3 or more days before the day they were entered, up to "
                        + (5 + r.nextInt(20)) + " days."));
        out.add(of(
                "repeat_reschedules",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.loan(id(r)) + " has been rescheduled " + (2 + r.nextInt(3)) + " times; " + ugx(r, scale)
                        + " is still owed."));
        out.add(of(
                "several_loans",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.member(id(r)) + " has " + (2 + r.nextInt(3)) + " active loans at once, owing " + ugx(r, scale)
                        + " in all."));
        out.add(of(
                "above_limit",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.loan(id(r)) + " was given out at " + ugx(r, scale * 4) + ", above the " + ugx(r, scale)
                        + " limit of " + Finding.product(id(r)) + ". " + ugx(r, scale * 3) + " is still owed."));
        out.add(of(
                "no_guarantor",
                scale * (100 + r.nextInt(900)) * 1000,
                Finding.loan(id(r)) + " has no guarantor recorded, although " + Finding.product(id(r))
                        + " asks for one. " + ugx(r, scale) + " is still owed."));
        return out;
    }
}
