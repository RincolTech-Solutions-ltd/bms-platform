package com.rincoltech.bms.retail.sales.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.sales.internal.CollectorRules.Facts;
import com.rincoltech.bms.retail.sales.internal.CollectorRules.PromiseFacts;
import com.rincoltech.bms.retail.sales.internal.CollectorRules.Ranked;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The credit collector's fixed rules (issue #1151, ADR-179, FR-RET-126): who first, when a reminder may go, a promise kept or
 * broken, and the reminder's words. Fabricated names, numbers and amounts.
 */
class CollectorRulesTest {

    static final LocalDate TODAY = LocalDate.of(2026, 12, 17);
    static final LocalTime NOON = LocalTime.of(12, 0);
    static final String PHONE = "0700 000 031";

    @Test
    void frRet126_theSameNumberWrittenThreeWaysIsOneNumber() {
        assertThat(CollectorRules.digits("0700 000 031")).isEqualTo("256700000031");
        assertThat(CollectorRules.digits("+256 700-000-031")).isEqualTo("256700000031");
        assertThat(CollectorRules.digits("00256700000031")).isEqualTo("256700000031");
        assertThat(CollectorRules.contactHash("0700000031")).isEqualTo(CollectorRules.contactHash("+256700000031"));
        assertThat(CollectorRules.contactHash("0700000031")).isNotEqualTo(CollectorRules.contactHash("0700000032"));
        assertThat(CollectorRules.contactHash(PHONE)).matches("[0-9a-f]{64}");
    }

    @Test
    void frRet126_aYesHoldsOnlyForTheNumberItWasGivenFor() {
        String hash = CollectorRules.contactHash(PHONE);
        assertThat(CollectorRules.consent(null, null, PHONE)).isEqualTo("not_asked");
        assertThat(CollectorRules.consent("agreed", hash, "+256700000031")).isEqualTo("agreed");
        assertThat(CollectorRules.consent("agreed", hash, "0700000099")).isEqualTo("number_changed");
        assertThat(CollectorRules.consent("stopped", null, PHONE)).isEqualTo("stopped");
    }

    @Test
    void frRet126_aReminderGoesOnlyWithAYesOnceInThreeDaysAndInTheDay() {
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", null, TODAY, NOON))
                .isEqualTo("ok");
        assertThat(CollectorRules.remind(0, PHONE, "agreed", null, TODAY, NOON)).isEqualTo("nothing_owed");
        assertThat(CollectorRules.remind(50_000, null, "agreed", null, TODAY, NOON))
                .isEqualTo("no_phone");
        assertThat(CollectorRules.remind(50_000, "ask at the shop", "agreed", null, TODAY, NOON))
                .isEqualTo("no_phone");
        assertThat(CollectorRules.remind(50_000, PHONE, "stopped", null, TODAY, NOON))
                .isEqualTo("stopped");
        assertThat(CollectorRules.remind(50_000, PHONE, "number_changed", null, TODAY, NOON))
                .isEqualTo("number_changed");
        assertThat(CollectorRules.remind(50_000, PHONE, "not_asked", null, TODAY, NOON))
                .isEqualTo("not_agreed");
        // Reminded two days ago: not yet; three days ago: again.
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", TODAY.minusDays(2), TODAY, NOON))
                .isEqualTo("too_soon");
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", TODAY.minusDays(3), TODAY, NOON))
                .isEqualTo("ok");
        assertThat(CollectorRules.nextRemindOn(TODAY)).isEqualTo(TODAY.plusDays(3));
        // 08:00 to 20:00 only.
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", null, TODAY, LocalTime.of(7, 59)))
                .isEqualTo("quiet_hours");
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", null, TODAY, LocalTime.of(8, 0)))
                .isEqualTo("ok");
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", null, TODAY, LocalTime.of(19, 59)))
                .isEqualTo("ok");
        assertThat(CollectorRules.remind(50_000, PHONE, "agreed", null, TODAY, LocalTime.of(20, 0)))
                .isEqualTo("quiet_hours");
        // A stop wins over the gap and the hour.
        assertThat(CollectorRules.remind(50_000, PHONE, "stopped", TODAY, TODAY, LocalTime.of(22, 0)))
                .isEqualTo("stopped");
    }

    @Test
    void frRet126_aPromiseIsKeptByPaymentsOrBrokenAfterItsDay() {
        LocalDate friday = LocalDate.of(2026, 12, 18);
        assertThat(CollectorRules.promiseState(friday, 30_000, 0, TODAY)).isEqualTo("waiting");
        assertThat(CollectorRules.promiseState(friday, 30_000, 10_000, friday)).isEqualTo("due_today");
        assertThat(CollectorRules.promiseState(friday, 30_000, 10_000, friday.plusDays(1)))
                .isEqualTo("broken");
        assertThat(CollectorRules.promiseState(friday, 30_000, 30_000, TODAY)).isEqualTo("kept");
        assertThat(CollectorRules.promiseState(friday, 30_000, 45_000, friday.plusDays(5)))
                .isEqualTo("kept");
    }

    @Test
    void frRet126_whoOwesMostAndLongestComesFirst() {
        UUID a = UUID.fromString("00000000-0000-4000-8000-000000000001");
        UUID b = UUID.fromString("00000000-0000-4000-8000-000000000002");
        UUID c = UUID.fromString("00000000-0000-4000-8000-000000000003");
        UUID d = UUID.fromString("00000000-0000-4000-8000-000000000004");
        List<Ranked> rows = new ArrayList<>(List.of(
                new Ranked(a, "Test Buyer New", 200_000, 2),
                new Ranked(b, "Test Buyer Old", 200_000, 60),
                new Ranked(c, "Test Buyer Small", 5_000, 90),
                new Ranked(d, "Test Buyer Today", 300_000, 0)));
        rows.sort(CollectorRules.FIRST_TO_CHASE);
        // 12,000,000 then 450,000 then 400,000 then 300,000 (a sale of today counts as one day).
        assertThat(rows).extracting(Ranked::customerId).containsExactly(b, c, a, d);
        assertThat(CollectorRules.weight(Long.MAX_VALUE / 2, 3)).isEqualTo(Long.MAX_VALUE);
    }

    @Test
    void frRet126_theReminderNamesOnlyTheRecordsFiguresPolitelyWithAWayToStop() {
        String text = CollectorRules.draft(
                new Facts("Test Buyer 01", "Test Shop", 150_000, "UGX", LocalDate.of(2026, 12, 3), null, null));
        assertThat(text)
                .isEqualTo("Hello Test Buyer 01, this is Test Shop. Your balance with us is UGX 150,000, from your last"
                        + " purchase on 3 Dec 2026. Please pay when you can, or reply with a day that suits you. Thank"
                        + " you. Reply STOP if you would rather not get these reminders.");
    }

    @Test
    void frRet126_theReminderSaysWhenItWasDueAndThanksForAPromise() {
        String text = CollectorRules.draft(new Facts(
                "Test Buyer 02",
                "Test Shop",
                80_000,
                "UGX",
                LocalDate.of(2026, 11, 20),
                LocalDate.of(2026, 12, 1),
                new PromiseFacts(LocalDate.of(2026, 12, 18), 50_000, "waiting")));
        assertThat(text)
                .isEqualTo("Hello Test Buyer 02, this is Test Shop. Your balance with us is UGX 80,000, from your last"
                        + " purchase on 20 Nov 2026. It was due on 1 Dec 2026. Thank you for saying you will pay UGX"
                        + " 50,000 on Fri 18 Dec 2026. Thank you. Reply STOP if you would rather not get these"
                        + " reminders.");
    }

    @Test
    void frRet126_aBrokenPromiseAsksForANewDayWithoutBlame() {
        String text = CollectorRules.draft(new Facts(
                "Test Buyer 03",
                "",
                40_000,
                "UGX",
                LocalDate.of(2026, 11, 2),
                null,
                new PromiseFacts(LocalDate.of(2026, 12, 15), 40_000, "broken")));
        assertThat(text)
                .isEqualTo("Hello Test Buyer 03. Your balance with us is UGX 40,000, from your last purchase on 2 Nov"
                        + " 2026. You planned to pay UGX 40,000 on Tue 15 Dec 2026. Please tell us a new day that"
                        + " suits you. Thank you. Reply STOP if you would rather not get these reminders.");
        for (String word : List.of("must", "immediately", "legal", "court", "police", "fail")) {
            assertThat(text.toLowerCase()).doesNotContain(word);
        }
    }
}
