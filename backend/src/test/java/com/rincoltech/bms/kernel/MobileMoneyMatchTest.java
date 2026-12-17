package com.rincoltech.bms.kernel;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.MobileMoneyMatch.Candidate;
import com.rincoltech.bms.kernel.MobileMoneyMatch.Line;
import com.rincoltech.bms.kernel.MobileMoneyMatch.Result;
import com.rincoltech.bms.kernel.MobileMoneyStatement.Payment;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * Issue #1147 (ADR-175, FR-RET-124): {@link MobileMoneyMatch} pairs statement payments with records by the exact amount and
 * the day, prefers the sender's number, then a word of the name, then the time, matches mobile money records before cash
 * ones (a suspected wrong method, only when the number agrees too or the time is within 15 minutes, never on a shared word
 * of the name alone), uses each once and answers the
 * same whatever the order. Fabricated values.
 */
class MobileMoneyMatchTest {

    static final LocalDate DAY = LocalDate.of(2026, 12, 15);

    static Payment pay(int line, long amount, LocalDateTime at, String name, String phone, String provider) {
        return new Payment(line, provider, "T" + line, amount, at, name, phone);
    }

    static Candidate rec(
            String ref, String method, long amount, LocalDate day, LocalDateTime at, String phone, String name) {
        return new Candidate(
                "sale", UUID.nameUUIDFromBytes(ref.getBytes()), ref, method, null, amount, day, at, phone, name);
    }

    static LocalDateTime at(int hour, int minute) {
        return DAY.atTime(hour, minute);
    }

    @Test
    void frRet124_theSendersNumberBeatsANearerTimeAndTheNameAndTheOtherRecordIsNotOnTheStatement() {
        Payment p = pay(1, 15_000, at(9, 15), "TEST BUYER ONE", "+256700000101", null);
        Candidate byName = rec("S-1", "mobile_money", 15_000, DAY, at(9, 20), null, "Test Buyer One");
        Candidate byPhone = rec("S-2", "mobile_money", 15_000, DAY, at(14, 0), "+256700000101", null);

        Result r = MobileMoneyMatch.match(List.of(p), List.of(byName, byPhone), 0);

        Line line = r.lines().getFirst();
        assertThat(line.status()).isEqualTo(MobileMoneyMatch.MATCHED);
        assertThat(line.candidate().ref()).isEqualTo("S-2");
        assertThat(line.reasons()).containsExactly("amount", "phone", "day");
        assertThat(r.notOnStatement()).extracting(Candidate::ref).containsExactly("S-1");
    }

    @Test
    void frRet124_aCashRecordOfTheSameAmountAndDayIsASuspectedWrongMethodOnlyWhenNoMobileMoneyRecordFits() {
        Payment fits = pay(1, 3_000, at(10, 0), null, null, null);
        Payment wrong = pay(2, 1_500, at(10, 30), null, null, null);
        Payment none = pay(3, 9_000, at(11, 0), null, null, null);
        Candidate momo = rec("S-1", "mobile_money", 3_000, DAY, at(10, 1), null, null);
        Candidate cashSame = rec("S-2", "cash", 3_000, DAY, at(10, 2), null, null);
        Candidate cash = rec("S-3", "cash", 1_500, DAY, at(10, 29), null, null);

        Result r = MobileMoneyMatch.match(List.of(fits, wrong, none), List.of(momo, cashSame, cash), 0);

        assertThat(r.lines())
                .extracting(Line::status)
                .containsExactly(MobileMoneyMatch.MATCHED, MobileMoneyMatch.WRONG_METHOD, MobileMoneyMatch.UNMATCHED);
        assertThat(r.lines().get(0).candidate().ref()).isEqualTo("S-1");
        assertThat(r.lines().get(1).candidate().ref()).isEqualTo("S-3");
        assertThat(r.lines().get(2).candidate()).isNull();
        assertThat(r.notOnStatement()).isEmpty();
        assertThat(MobileMoneyMatch.counts(r))
                .containsEntry("matched", 1)
                .containsEntry("wrong_method", 1)
                .containsEntry("unmatched", 1);
    }

    @Test
    void frRet124_aCashRecordWithOnlyTheAmountAndTheDayIsNeverAWrongMethod() {
        Payment p = pay(1, 1_500, at(16, 0), "TEST BUYER ONE", "+256700000101", null);
        Candidate morning = rec("S-1", "cash", 1_500, DAY, at(9, 0), null, null);
        Candidate other = rec("S-2", "cash", 1_500, DAY, at(12, 0), "+256700000199", "Sample Customer Nine");

        Result r = MobileMoneyMatch.match(List.of(p), List.of(morning, other), 0);

        assertThat(r.lines()).extracting(Line::status).containsExactly(MobileMoneyMatch.UNMATCHED);
        assertThat(r.lines().getFirst().candidate()).isNull();

        Candidate byPhone = rec("S-3", "cash", 1_500, DAY, at(9, 30), "+256700000101", null);
        Line line = MobileMoneyMatch.match(List.of(p), List.of(morning, other, byPhone), 0)
                .lines()
                .getFirst();
        assertThat(line.status()).isEqualTo(MobileMoneyMatch.WRONG_METHOD);
        assertThat(line.candidate().ref()).isEqualTo("S-3");
        assertThat(line.reasons()).containsExactly("amount", "phone", "day");
    }

    // JUSTIFICATION-A3: the second PR 1175 review: a shared word of the name never flags a cash sale on its own.
    @Test
    void frRet124_aCommonNameAloneNeverMakesACashSaleAWrongMethodButTheTimeWithinFifteenMinutesDoes() {
        Payment p = pay(1, 1_500, at(16, 0), "TEST BUYER ONE", null, null);
        Candidate sameName = rec("S-1", "cash", 1_500, DAY, at(11, 0), null, "Test Buyer Two");
        Candidate twentyMinutes = rec("S-2", "cash", 1_500, DAY, at(15, 40), null, "Test Buyer One");

        Result r = MobileMoneyMatch.match(List.of(p), List.of(sameName, twentyMinutes), 0);

        assertThat(r.lines()).extracting(Line::status).containsExactly(MobileMoneyMatch.UNMATCHED);
        assertThat(r.lines().getFirst().candidate()).isNull();

        Candidate tenMinutes = rec("S-3", "cash", 1_500, DAY, at(16, 10), null, null);
        Line line = MobileMoneyMatch.match(List.of(p), List.of(sameName, twentyMinutes, tenMinutes), 0)
                .lines()
                .getFirst();
        assertThat(line.status()).isEqualTo(MobileMoneyMatch.WRONG_METHOD);
        assertThat(line.candidate().ref()).isEqualTo("S-3");
        assertThat(line.reasons()).containsExactly("amount", "day", "time");

        // A mobile money record still matches on the amount and the day alone: only a cash one needs the extra proof.
        Candidate momo = rec("S-4", "mobile_money", 1_500, DAY, at(9, 0), null, null);
        assertThat(MobileMoneyMatch.match(List.of(p), List.of(sameName, momo), 0)
                        .lines())
                .extracting(Line::status)
                .containsExactly(MobileMoneyMatch.MATCHED);
    }

    @Test
    void frRet124_theDayWindowAndTheNetworkDecideWhatMayPair() {
        Payment yesterday = pay(1, 5_000, DAY.minusDays(1).atTime(23, 50), null, null, "mtn");
        Payment airtel = pay(2, 6_000, at(8, 0), null, null, "airtel");
        Candidate today = new Candidate(
                "loan_repayment", UUID.randomUUID(), "RC-1", "mobile_money", "mtn", 5_000, DAY, at(8, 5), null, null);
        Candidate mtn = new Candidate(
                "loan_repayment", UUID.randomUUID(), "RC-2", "mobile_money", "mtn", 6_000, DAY, at(8, 1), null, null);

        assertThat(MobileMoneyMatch.match(List.of(yesterday, airtel), List.of(today, mtn), 0)
                        .lines())
                .extracting(Line::status)
                .containsExactly(MobileMoneyMatch.UNMATCHED, MobileMoneyMatch.UNMATCHED);
        Result oneDay = MobileMoneyMatch.match(List.of(yesterday, airtel), List.of(today, mtn), 1);
        assertThat(oneDay.lines())
                .extracting(Line::status)
                .containsExactly(MobileMoneyMatch.MATCHED, MobileMoneyMatch.UNMATCHED);
        assertThat(oneDay.notOnStatement()).extracting(Candidate::ref).containsExactly("RC-2");
    }

    @Test
    void frRet124_theSameInputInAnyOrderGivesTheSameAnswer() {
        List<Payment> payments = new ArrayList<>();
        List<Candidate> candidates = new ArrayList<>();
        for (int i = 0; i < 6; i++) {
            payments.add(pay(i + 1, 2_000, at(9, i * 7), null, null, null));
            candidates.add(
                    rec("S-" + i, i % 2 == 0 ? "mobile_money" : "cash", 2_000, DAY, at(9, i * 7 + 1), null, null));
        }
        Result first = MobileMoneyMatch.match(payments, candidates, 0);
        Collections.reverse(payments);
        Collections.reverse(candidates);
        Result again = MobileMoneyMatch.match(payments, candidates, 0);

        assertThat(again).isEqualTo(first);
        assertThat(first.lines())
                .extracting(Line::status)
                .filteredOn(MobileMoneyMatch.MATCHED::equals)
                .hasSize(3);
        assertThat(first.lines())
                .extracting(Line::status)
                .filteredOn(MobileMoneyMatch.WRONG_METHOD::equals)
                .hasSize(3);
    }

    // JUSTIFICATION-A3: the eighth PR 1175 review: records are indexed by amount, so a busy statement never costs P x
    // C.
    @Test
    void frRet124_aFullStatementAgainstTwoBusyMonthsMatchesByAmountInWellUnderASecond() {
        List<Payment> payments = new ArrayList<>();
        List<Candidate> candidates = new ArrayList<>();
        for (int i = 0; i < MobileMoneyStatement.MAX_LINES; i++) {
            payments.add(pay(i + 1, 1_000L + i, at(8 + i % 12, i % 60), null, null, null));
        }
        for (int i = 0; i < 60_000; i++) {
            String method = i % 3 == 0 ? "cash" : "mobile_money";
            candidates.add(rec("S-" + i, method, 1_000L + i, DAY, at(8 + i % 12, i % 60), null, null));
        }

        Result r = org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(3), () -> MobileMoneyMatch.match(payments, candidates, 0));

        // Each payment pairs with the one record of its own amount: a mobile money one matches, a cash one at the same
        // time is a suspected wrong method.
        assertThat(r.lines()).hasSize(MobileMoneyStatement.MAX_LINES);
        assertThat(r.lines())
                .allSatisfy(l -> assertThat(l.candidate().amountMinor())
                        .isEqualTo(l.payment().amountMinor()));
        assertThat(MobileMoneyMatch.counts(r))
                .containsEntry("matched", 1_333)
                .containsEntry("wrong_method", 667)
                .containsEntry("unmatched", 0);
        assertThat(r.notOnStatement()).hasSize(40_000 - 1_333);
    }
}
