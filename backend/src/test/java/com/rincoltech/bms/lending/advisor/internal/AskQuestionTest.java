package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.TypedNumbers;
import com.rincoltech.bms.lending.advisor.internal.AskQuestion.Cleaned;
import com.rincoltech.bms.lending.insights.LoanRecords.Directory;
import com.rincoltech.bms.lending.insights.LoanRecords.Named;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** What a question may hold when it leaves (issue #1393, FR-AIA-18): everyday words, codes and short numbers, never a name. */
class AskQuestionTest {

    private static final UUID TALO = new UUID(1, 1);
    private static final UUID VESKA = new UUID(1, 2);
    private static final UUID VESKA_TWO = new UUID(1, 3);
    private static final UUID SUNDAY = new UUID(1, 4);
    private static final UUID OFFICER = new UUID(2, 1);
    private static final UUID MAIN = new UUID(3, 1);
    private static final UUID LAKE = new UUID(3, 2);

    private static final Directory DIRECTORY = new Directory(
            List.of(
                    new Named(TALO, "Talo Brindlow", MAIN),
                    new Named(VESKA, "Veska Mosengo", MAIN),
                    new Named(VESKA_TWO, "Veska Harrowen", LAKE),
                    new Named(SUNDAY, "Sunday Oskri", LAKE)),
            List.of(new Named(OFFICER, "Ysolde Kempt", null)),
            List.of(new Named(MAIN, "Kampala Main Branch", MAIN), new Named(LAKE, "Lakeside Trellin", LAKE)),
            Map.of("LN000123", TALO));

    private static Cleaned clean(String text) {
        return AskQuestion.clean(text, DIRECTORY, new AskCodes(), Map.of());
    }

    @Test
    void frAia18_aNameOfTheBusinessGoesAsACode() {
        assertThat(clean("How is Talo Brindlow paying?").sent()).isEqualTo("how is M1 paying?");
        assertThat(clean("does talo still owe me").sent()).isEqualTo("does M1 still owe me");
        assertThat(clean("BRINDLOW's loan").sent()).isEqualTo("M1 loan");
        assertThat(clean("how is ysolde doing").sent()).isEqualTo("how is O1 doing");
        assertThat(clean("what about Lakeside").sent()).isEqualTo("what about B1");
        assertThat(clean("how is kampala branch doing").sent()).isEqualTo("how is B1 doing");
        assertThat(clean("show me LN000123").sent()).isEqualTo("show me M1's loan");
    }

    /** A name with a small number in it is matched whole; the number is not taken for the beginning of a phone number. */
    @Test
    void frAia18_aNumberInANameIsPartOfTheName() {
        Directory numbered = new Directory(
                List.of(new Named(TALO, "Test Borrower 02", MAIN), new Named(VESKA, "Test Borrower 03", MAIN)),
                List.of(),
                List.of(),
                Map.of());
        for (String text : List.of("How is Test Borrower 03 paying?", "is Test Borrower 03 late, or 0700000003?")) {
            Cleaned c = AskQuestion.clean(text, numbered, new AskCodes(), Map.of());
            assertThat(c.choice()).as(text).isNull();
            assertThat(c.sent()).as(text).contains("is M1 ").doesNotContainPattern("\\d{2}");
        }
    }

    /** Issue #1430: "0057" was taken for the beginning of a phone number before the name was looked for. */
    @Test
    void frAia18_aFullNameWithANumberInItWinsOutright() {
        List<Named> people = new java.util.ArrayList<>();
        for (int i = 1; i <= 60; i++) {
            people.add(new Named(new UUID(9, i), "Test Borrower %04d".formatted(i), MAIN));
        }
        people.add(new Named(TALO, "Mukasa John 2", MAIN));
        people.add(new Named(VESKA, "Mukasa John", MAIN));
        people.add(new Named(VESKA_TWO, "Mukasa John 22", MAIN));
        people.add(new Named(SUNDAY, "Oskri 772123456", MAIN));
        people.add(new Named(new UUID(8, 1), "Zanib 7", MAIN));
        people.add(new Named(new UUID(8, 2), "Zanib 7", LAKE));
        Directory d = new Directory(people, List.of(), List.of(), Map.of());
        Map<String, UUID> whole = new java.util.LinkedHashMap<>();
        whole.put("Tell me about Test Borrower 0057", new UUID(9, 57));
        whole.put("how is test borrower 57 doing?", new UUID(9, 57));
        whole.put("does TEST BORROWER 0013's loan end soon", new UUID(9, 13));
        whole.put("how is mukasa john 2 paying", TALO);
        whole.put("how is Mukasa John 22 paying", VESKA_TWO);
        whole.put("how is mukasa john paying", VESKA);
        whole.put("is Oskri 772123456 late", SUNDAY);
        whole.forEach((text, id) -> {
            AskCodes codes = new AskCodes();
            Cleaned c = AskQuestion.clean(text, d, codes, Map.of());
            assertThat(c.choice()).as(text).isNull();
            assertThat(c.sent()).as(text).contains("M1").doesNotContainPattern("\\d{2}");
            assertThat(codes.id('M', "M1")).as(text).isEqualTo(id);
        });
        // Beside a name a phone number still goes, and a sum stays a sum.
        assertThat(AskQuestion.clean("call Test Borrower 0057 on 0772 123 456", d, new AskCodes(), Map.of())
                        .sent())
                .isEqualTo("call M1 on " + AskQuestion.TAKEN_OUT);
        AskCodes sum = new AskCodes();
        assertThat(AskQuestion.clean("Mukasa John 2 500,000 can he pay", d, sum, Map.of())
                        .sent())
                .isEqualTo("M1 500,000 can he pay");
        assertThat(sum.id('M', "M1")).isEqualTo(TALO);
        AskCodes larger = new AskCodes();
        assertThat(AskQuestion.clean("can I lend mukasa john 2,500,000", d, larger, Map.of())
                        .sent())
                .isEqualTo("can i lend M1 2,500,000");
        assertThat(larger.id('M', "M1")).isEqualTo(VESKA);
        AskCodes no = new AskCodes();
        assertThat(AskQuestion.clean("how is Mukasa John No. 2 paying", d, no, Map.of())
                        .sent())
                .isEqualTo("how is M1 paying");
        assertThat(no.id('M', "M1")).isEqualTo(TALO);
        // Never answered about somebody else: a number after a name that others share with a number is asked about.
        for (String text : List.of(
                "can I lend mukasa john 2 500 000", "how is Mukasa John 3 paying", "Mukasa John 2 345678 can he pay")) {
            Cleaned asked = AskQuestion.clean(text, d, new AskCodes(), Map.of());
            assertThat(asked.sent()).as(text).isNull();
            assertThat(asked.choice().word()).as(text).isEqualTo("mukasa john");
            assertThat(asked.choice().candidates())
                    .as(text)
                    .extracting(AskQuestion.Candidate::id)
                    .contains(TALO, VESKA, VESKA_TWO);
            AskCodes picked = new AskCodes();
            Cleaned then = AskQuestion.clean(text, d, picked, Map.of("mukasa john", TALO));
            assertThat(then.choice()).as(text).isNull();
            assertThat(picked.id('M', "M1")).as(text).isEqualTo(TALO);
        }

        // The same full name twice: those two are offered and nobody else, and the one picked is taken.
        Cleaned twice = AskQuestion.clean("how is zanib 7 doing", d, new AskCodes(), Map.of());
        assertThat(twice.choice().word()).isEqualTo("zanib 7");
        assertThat(twice.choice().candidates()).hasSize(2);
        assertThat(AskQuestion.clean("how is zanib 7 doing", d, new AskCodes(), Map.of("zanib 7", new UUID(8, 2)))
                        .sent())
                .isEqualTo("how is M1 doing");
        // A part of the name still asks who is meant.
        assertThat(AskQuestion.clean("how is zanib doing", d, new AskCodes(), Map.of())
                        .choice()
                        .candidates())
                .hasSize(2);
    }

    /**
     * Issue #1430, review of PR #1423: a phone number split up, with names that have a number in them before it or between its parts.
     * Its figures count together wherever they stand, so fewer than seven of them ever go out, and never more than when the question
     * is judged with no name found in it at all.
     */
    @Test
    void frAia18_noPhoneNumberLeavesRoundANameWithANumber() {
        List<Named> people = new java.util.ArrayList<>();
        String[] names = {
            "Mukasa John 2",
            "Mukasa John",
            "Mukasa John 772",
            "Okot 77",
            "Okot 7",
            "Zanib 0392",
            "Veska Mosengo",
            "Talo 3 Brindlow"
        };
        for (int i = 0; i < names.length; i++) {
            people.add(new Named(new UUID(7, i), names[i], MAIN));
        }
        Directory d = new Directory(people, List.of(), List.of(), Map.of("LN000123", new UUID(7, 0)));
        java.util.Random r = new java.util.Random(1430);
        String[] gaps = {" ", " ", " ", "-", ", ", ". ", " and ", " then ", "/", "  "};
        int sent = 0;
        for (int i = 0; i < 150_000; i++) {
            StringBuilder digits =
                    new StringBuilder(new String[] {"", "0", "256", "+256"}[r.nextInt(4)]).append(3 + r.nextInt(5));
            for (int k = 0; k < 8; k++) {
                digits.append(r.nextInt(10));
            }
            // Cut in up to four parts, a name before, between or after them.
            List<String> parts = new java.util.ArrayList<>();
            String rest = digits.toString();
            while (rest.length() > 1 && parts.size() < 3) {
                int n = 1 + r.nextInt(rest.length() - 1);
                parts.add(rest.substring(0, n));
                rest = rest.substring(n);
            }
            parts.add(rest);
            String name = r.nextInt(8) == 0 ? "LN000123" : names[r.nextInt(names.length)];
            parts.add(r.nextInt(parts.size() + 1), name);
            StringBuilder typed = new StringBuilder(r.nextBoolean() ? "" : "call ");
            for (String part : parts) {
                typed.append(part).append(gaps[r.nextInt(gaps.length)]);
            }
            String text = typed.append("please").toString();
            Cleaned c = AskQuestion.clean(text, d, new AskCodes(), Map.of());
            if (c.sent() == null) {
                continue;
            }
            sent++;
            assertThat(leaves(c.sent())).as(text + " -> " + c.sent()).isLessThan(7);
            assertThat(leaves(c.sent())).as(text + " -> " + c.sent()).isLessThanOrEqualTo(leaves(asBefore(text)));
        }
        assertThat(sent).isGreaterThan(50_000);
    }

    /** What an owner types every day is not taken for a phone number. */
    @Test
    void frAia18_everydayFiguresStay() {
        for (String text : List.of(
                "can i lend 2,500,000 to 3 people in 14 days",
                "what came in from 1 to 23 december 2026",
                "how much did 12 people pay in the last 7, 14, 30 and 60 days",
                "compare november 2026 with november 2025",
                "how much did 25 borrowers pay from 1 to 15 december 2026 over 50,000",
                "how is M1 doing in the last 90 days")) {
            assertThat(clean(text.replace("M1", "Talo Brindlow")).sent()).isEqualTo(text);
        }
        assertThat(clean("who paid 85000 on 5/12/2026").sent()).isEqualTo("who paid 85,000 on 5 12 2026");
        assertThat(clean("what came in between 01/12/26 and 15/12/26").number()).isFalse();
    }

    /** What owners type, and exactly what may leave: each line was read as an owner would mean it (review of PR #1423). */
    private static final String EVERYDAY = """
            compare 2025 with 2026 | compare 2025 with 2026
            is 2026 better than 2025 | is 2026 better than 2025
            loans between 100000 and 500000 | loans between 100,000 and 500,000
            if I get 800000 can I lend 600000 | if i get 800,000 can i lend 600,000
            can I lend 300000 to 2 people and 500000 to 1 | can i lend 300,000 to 2 people and 500,000 to 1
            UGX 500000 for 90 days or 300000 for 60 days | ugx 500,000 for 90 days or 300,000 for 60 days
            2025 vs 2026 | 2025 compared with 2026
            how did we do in 2025 and 2026 | how did we do in 2025 and 2026
            from 2025 to 2026 how much did we lend | from 2025 to 2026 how much did we lend
            compare December 2025 with December 2026 | compare december 2025 with december 2026
            compare 2025 with 2026 for the top 5 borrowers | compare 2025 with 2026 for the top 5 borrowers
            was 2026 better than 2025 for loans over 500000 | was 2026 better than 2025 for loans over 500,000
            how much did I lend in 2026 | how much did i lend in 2026
            who has not paid since 2025 | who has not paid since 2025
            compare the first 3 months of 2026 with 2025 | compare the first 3 months of 2026 with 2025
            what is due on 5/12/2026 | what is due on 5 12 2026
            what came in between 01/12/26 and 15/12/26 | what came in between 01 12 26 and 15 12 26
            what came in from 1/12 to 15/12 | what came in from 1 12 to 15 12
            who paid 85000 on 5/12/2026 | who paid 85,000 on 5 12 2026
            what came in on 24 December | what came in on 24 december
            what is due from 1 to 15 January 2027 | what is due from 1 to 15 january 2027
            who paid on the 1st and the 15th | who paid on the 1st and the 15th
            who is more than 90 days late | who is more than 90 days late
            how much came in the last 7, 14, 30 and 60 days | how much came in the last 7, 14, 30 and 60 days
            loans between 30 and 60 days late | loans between 30 and 60 days late
            how much did 12 people pay in the last 30 days | how much did 12 people pay in the last 30 days
            is 365 days too long for 500000 | is 365 days too long for 500,000
            what if 10% do not pay | what if 10% do not pay
            is 5 percent interest enough | is 5 percent interest enough
            if I charge 10% on 500000 what do I get | if i charge 10% on 500,000 what do i get
            if I charge 10% on 300000 and 15% on 500000 which is better | if i charge 10% on 300,000 and 15% on 500,000 which is better
            what is 2.5% of 4000000 | what is 2.5% of 4,000,000
            is 1000000 at 5% a month for 12 months better than 800000 at 8% | is 1,000,000 at 5% a month for 12 months better than 800,000 at 8%
            can I lend 500000 | can i lend 500,000
            can I lend 1250000 today | can i lend 1,250,000 today
            can I lend 2 500 000 today | can i lend 2,500,000 today
            can I lend 5000000 for 6 months | can i lend 5,000,000 for 6 months
            who owes between 500,000 and 1,000,000 | who owes between 500,000 and 1,000,000
            can I lend 800,000, 500,000 and 300,000 | can i lend 800,000, 500,000 and 300,000
            loans of 100000, 200000 and 300000 | loans of 100,000, 200,000 and 300,000
            who owes less than 50000 | who owes less than 50,000
            Shs.500,000 or shs 300,000 | shillings 500,000 or shillings 300,000
            UGX500000 or UGX300000 | ugx 500,000 or ugx 300,000
            can I lend 500000/= to 2 people | can i lend 500,000 to 2 people
            can I lend 5m | can i lend 5m
            can I lend 5M to 3 people | can i lend 5M to 3 people
            can I lend 500k to 2 people and 300k to 5 | can i lend 500k to 2 people and 300k to 5
            lend 500k for 30 days or 300k for 60 days | lend 500k for 30 days or 300k for 60 days
            can I give out 500k, 300k and 200k | can i give out 500k, 300k and 200k
            can I lend 2.5 million to 10 borrowers | can i lend 2.5 million to 10 borrowers
            can I spend 200000 and still lend 1000000 | can i spend 200,000 and still lend 1,000,000
            if 3 people pay 200000 each can I lend 500000 | if 3 people pay 200,000 each can i lend 500,000
            if I spend 50000 a day for 30 days what is left | if i spend 50,000 a day for 30 days what is left
            if I charge 2500 on 50000 | if i charge 2,500 on 50,000
            should the fee be 2500 or 3500 | should the fee be 2,500 or 3,500
            should the fee be 7,500 or 12,500 | should the fee be 7,500 or 12,500
            100000 a week for 10 weeks or 250000 a month for 4 months | 100,000 a week for 10 weeks or 250,000 a month for 4 months
            if I lend 1000000 at 10% for 3 months to 5 people | if i lend 1,000,000 at 10% for 3 months to 5 people
            how is Mukasa John 2 paying | how is M1 paying
            is Okot 77 45 days late | is M1 45 days late
            is Mukasa John 2 30 days late | is M1 30 days late
            is Mukasa John 45 days late | is M1 45 days late
            can I lend Okot 77 500000 | can i lend M1 500,000
            can I lend Talo 500000 for 30 days | can i lend M1 500,000 for 30 days
            can I lend Talo Brindlow 300000 and Okot 77 500000 | can i lend M2 300,000 and M1 500,000
            can I lend Mukasa John 2 500,000 | can i lend M1 500,000
            how much did Talo pay in 2025 and 2026 | how much did M1 pay in 2025 and 2026
            lend Talo 5m and Okot 77 500k | lend M2 5m and M1 500k
            did Okot 77 pay 200000 on 5 December | did M1 pay 200,000 on 5 december
            loans over 500000 in 2025 and 2026 | loans over 500,000 in 2025 and 2026
            compare 2024, 2025 and 2026 | compare 2024, 2025 and 2026
            was 2026 better than 2025 or 2024 | was 2026 better than 2025 or 2024
            can I lend 800000 on 27/12/2026 | can i lend 800,000 on 27 12 2026
            did Nakato Grace 5 december payment come in | did M1 5 december payment come in
            Nakato Grace 12 march loan | M1 12 march loan
            Nakato Grace 23/12/2026 payment | M1 23 12 2026 payment
            can I lend Nakato Grace 800 | can i lend M1 800
            Lakeside 3 worst loans | B1 3 worst loans
            Okot 77 5 december payment | M1 5 december payment
            Okot 77 23/12/2026 payment | M1 23 12 2026 payment
            did Nakato Grace 5 to 12 december payments come in | did M1 5 to 12 december payments come in
            show Lakeside 5 oldest late loans | show B1 5 oldest late loans
            what are Lakeside 10 biggest loans | what are B1 10 biggest loans
            Nakato Grace 3 missed payments | M1 3 missed payments
            did Nakato Grace 2 loans end | did M1 2 loans end
            Nakato Grace 5/12 payment | M1 5 12 payment
            can I give Nakato Grace 50 today | can i give M1 50 today
            can I lend to Nakato Grace 300 more | can i lend to M1 300 more
            Nakato Grace 10% interest | M1 10% interest
            did Mukasa John 2 1 december payment come in | did M1 1 december payment come in
            can I lend Mukasa John 2 500k | can i lend M1 500k
            """;

    @Test
    void frAia18_everydayQuestionsLeaveAsTheyWereMeant() {
        List<Named> people = List.of(
                new Named(TALO, "Mukasa John 2", MAIN),
                new Named(VESKA, "Mukasa John", MAIN),
                new Named(VESKA_TWO, "Okot 77", MAIN),
                new Named(SUNDAY, "Talo Brindlow", MAIN),
                new Named(new UUID(1, 5), "Nakato Grace", MAIN));
        Directory d = new Directory(people, List.of(), List.of(new Named(LAKE, "Lakeside Trellin", LAKE)), Map.of());
        List<String> lines = EVERYDAY.lines().toList();
        assertThat(lines).hasSizeGreaterThanOrEqualTo(60);
        org.assertj.core.api.SoftAssertions all = new org.assertj.core.api.SoftAssertions();
        for (String line : lines) {
            String[] parts = line.split(" \\| ");
            Cleaned c = AskQuestion.clean(parts[0], d, new AskCodes(), Map.of());
            all.assertThat(c.sent()).as(parts[0]).isEqualTo(parts[1]);
        }
        all.assertAll();
    }

    /** Round figures and years pass side by side only where they cannot be the parts of one long number. */
    @Test
    void frAia18_figuresThatMayBeOneLongNumberDoNotPassAsEveryday() {
        for (String text : List.of(
                "account 10000 20300",
                "0 2025 2026",
                "+256 2025 and 2026",
                "0772 and 500000 and 300000",
                "772 and 100000 and 200000",
                "7 2500 or 3500 then 1",
                "seven seven two 100000 and 200000",
                "772k 123k 456k",
                "my number is 25677 2100000")) {
            assertThat(clean(text).sent())
                    .as(text)
                    .contains(AskQuestion.TAKEN_OUT)
                    .doesNotContainPattern("\\d{3}");
        }
    }

    /** Once the person is picked, the number in their name goes with it and the sum after it stays; a phone number still does not. */
    @Test
    void frAia18_aSumStaysAfterThePersonIsPicked() {
        Directory d = new Directory(
                List.of(
                        new Named(TALO, "Mukasa John 2", MAIN),
                        new Named(VESKA, "Mukasa John", MAIN),
                        new Named(VESKA_TWO, "Okot 77", MAIN)),
                List.of(),
                List.of(),
                Map.of());
        for (String text : List.of("can I lend Mukasa John 2 500000", "can I lend Mukasa John 2 500 000")) {
            assertThat(AskQuestion.clean(text, d, new AskCodes(), Map.of()).choice())
                    .as(text)
                    .isNotNull();
            AskCodes codes = new AskCodes();
            assertThat(AskQuestion.clean(text, d, codes, Map.of("mukasa john", TALO))
                            .sent())
                    .as(text)
                    .isEqualTo("can i lend M1 500,000");
            assertThat(codes.id('M', "M1")).isEqualTo(TALO);
        }
        // Of Mukasa John, "2 500000" is no sum anybody can be sure of.
        assertThat(AskQuestion.clean("can I lend Mukasa John 2 500000", d, new AskCodes(), Map.of("mukasa john", VESKA))
                        .sent())
                .isEqualTo("can i lend M1 " + AskQuestion.TAKEN_OUT);
        for (String text : List.of("call Mukasa John 2 345678", "call Mukasa John 2 0772 345 678")) {
            assertThat(AskQuestion.clean(text, d, new AskCodes(), Map.of("mukasa john", TALO))
                            .sent())
                    .as(text)
                    .isEqualTo("call M1 " + AskQuestion.TAKEN_OUT);
        }
        // One person alone has the name as it stands there: nothing to ask.
        assertThat(AskQuestion.clean("is Okot 77 45 days late", d, new AskCodes(), Map.of())
                        .sent())
                .isEqualTo("is M1 45 days late");
        assertThat(AskQuestion.clean("call Okot 77 2 345 678", d, new AskCodes(), Map.of())
                        .sent())
                .isEqualTo("call M1 " + AskQuestion.TAKEN_OUT);
    }

    /** "Okot 45" is not Okot 77 because no other Okot is there: the person is asked, and never told of somebody else's debt. */
    @Test
    void frAia18_aNumberNobodyHasIsAskedAboutNeverTakenForAnother() {
        Directory d = new Directory(
                List.of(
                        new Named(TALO, "Okot 77", MAIN),
                        new Named(VESKA, "Nakato Grace", MAIN),
                        new Named(VESKA_TWO, "Test Borrower 0057", MAIN)),
                List.of(new Named(OFFICER, "Ysolde Kempt", null)),
                List.of(),
                Map.of());
        Map<String, List<Object>> asked = new java.util.LinkedHashMap<>();
        asked.put("how is Okot 45 paying", List.of("okot", TALO, "how is M1 paying"));
        asked.put("what should I say to Okot 45", List.of("okot", TALO, "what should i say to M1"));
        asked.put("what should I say to Okot no. 45?", List.of("okot", TALO, "what should i say to M1?"));
        asked.put("what should I say to okot45", List.of("okot", TALO, "what should i say to M1"));
        asked.put("what is Okot 45 loan balance", List.of("okot", TALO, "what is M1 loan balance"));
        asked.put("how are Okot 45 payments", List.of("okot", TALO, "how are M1 payments"));
        asked.put("Okot 12 may be late", List.of("okot", TALO, "M1 may be late"));
        asked.put("I think Okot 5 may not pay", List.of("okot", TALO, "i think M1 may not pay"));
        asked.put("Nakato Grace 3 loan", List.of("nakato grace", VESKA, "M1 loan"));
        asked.put("does Okot forty five owe me", List.of("okot", TALO, "does M1 owe me"));
        asked.put("what do I say to Nakato Grace 3", List.of("nakato grace", VESKA, "what do i say to M1"));
        asked.put("how is Test Borrower 0058 paying", List.of("test borrower", VESKA_TWO, "how is M1 paying"));
        asked.forEach((text, is) -> {
            Cleaned c = AskQuestion.clean(text, d, new AskCodes(), Map.of());
            assertThat(c.sent()).as(text).isNull();
            assertThat(c.choice().word()).as(text).isEqualTo(is.get(0));
            assertThat(c.choice().candidates())
                    .as(text)
                    .extracting(AskQuestion.Candidate::id)
                    .containsExactly((UUID) is.get(1));
            Cleaned picked = AskQuestion.clean(text, d, new AskCodes(), Map.of((String) is.get(0), (UUID) is.get(1)));
            assertThat(picked.sent()).as(text).isEqualTo(is.get(2));
            // The number is dropped, and the person is told as whom the name was read.
            assertThat(picked.read()).as(text).hasSize(1);
            assertThat(picked.read().values()).as(text).containsAnyOf("Okot 77", "Nakato Grace", "Test Borrower 0057");
        });
        Cleaned told = AskQuestion.clean("how is Okot 45 paying", d, new AskCodes(), Map.of("okot", TALO));
        assertThat(told.read()).isEqualTo(Map.of("Okot 45", "Okot 77"));
        // A long number after a name that has one of its own may have been part of it.
        assertThat(AskQuestion.clean("how is Okot 045123 paying", d, new AskCodes(), Map.of())
                        .sent())
                .isNull();
        // Nothing is asked where the number is no part of a name.
        Map<String, String> plain = new java.util.LinkedHashMap<>();
        plain.put("how is Okot paying", "how is M1 paying");
        plain.put("how is Okot 77 paying", "how is M1 paying");
        plain.put("is Okot 45 days late", "is M1 45 days late");
        plain.put("did Nakato Grace 5 december payment come in", "did M1 5 december payment come in");
        plain.put("did Nakato Grace 12 may payment come in", "did M1 12 may payment come in");
        plain.put("what did Okot pay on 12 may", "what did M1 pay on 12 may");
        plain.put("can I lend Nakato Grace 800", "can i lend M1 800");
        plain.put("Test Borrower 0057 5 december payment", "M1 5 december payment");
        plain.put("can I lend Nakato Grace 500000", "can i lend M1 500,000");
        plain.put("can I lend Nakato Grace 5m", "can i lend M1 5m");
        plain.put("what did Nakato Grace 2026 payments come to", "what did M1 2026 payments come to");
        plain.put("does Ysolde 20 late loans have", "does O1 20 late loans have");
        plain.put("call Nakato Grace 0772 123 456", "call M1 " + AskQuestion.TAKEN_OUT);
        plain.forEach((text, sent) -> assertThat(
                        AskQuestion.clean(text, d, new AskCodes(), Map.of()).sent())
                .as(text)
                .isEqualTo(sent));
    }

    /** A long sum beside figures that begin with 0 may be the rest of a phone number; beside a whole one it is a sum. */
    @Test
    void frAia18_aLongSumBesideFiguresThatBeginWithZeroGoesToo() {
        for (String text : List.of(
                "call 07 for Talo Brindlow on 85754000",
                "call 07 for Talo Brindlow on 85,754,000",
                "07 then 72500000 please",
                "077 or 2500000")) {
            assertThat(clean(text).sent())
                    .as(text)
                    .contains(AskQuestion.TAKEN_OUT)
                    .doesNotContainPattern("\\d{3}");
        }
        assertThat(clean("call 0772 123 456 about 500,000").sent())
                .isEqualTo("call " + AskQuestion.TAKEN_OUT + " about 500,000");
        assertThat(clean("can I lend 5,000,000 on 05/12/2026").sent()).isEqualTo("can i lend 5,000,000 on 05 12 2026");
    }

    /** Two names that each fit several: each is asked about once, and both choices together let the question go. */
    @Test
    void frAia18_twoNamesThatFitSeveralAreAskedAboutOnceEach() {
        Directory d = new Directory(
                List.of(
                        new Named(TALO, "Talo Brindlow", MAIN),
                        new Named(SUNDAY, "Talo Oskri", MAIN),
                        new Named(VESKA, "Veska Mosengo", MAIN),
                        new Named(VESKA_TWO, "Veska Harrowen", LAKE)),
                List.of(),
                List.of(),
                Map.of());
        String text = "who pays better, Talo or Veska";
        assertThat(AskQuestion.clean(text, d, new AskCodes(), Map.of()).choice().word())
                .isEqualTo("talo");
        assertThat(AskQuestion.clean(text, d, new AskCodes(), Map.of("talo", TALO))
                        .choice()
                        .word())
                .isEqualTo("veska");
        assertThat(AskQuestion.clean(text, d, new AskCodes(), Map.of("talo", TALO, "veska", VESKA_TWO))
                        .sent())
                .isEqualTo("who pays better, M1 or M2");
    }

    // How numbers were taken out before #1430, frozen: what goes out now is never more.

    private static final Pattern ID_NUMBER = Pattern.compile("(?i)(?<![\\p{L}0-9])C[MF][A-Z0-9]{10,14}(?![\\p{L}0-9])");
    private static final String GAP = "[^\\p{L}\\d\\uE000]{0,3}";
    private static final Pattern PHONE = Pattern.compile("(?<!\\d)(?:\\+?2" + GAP + "5" + GAP + "6|0)" + GAP
            + "[2-7](?:" + GAP + "\\d){8}(?!\\d)|\\+" + GAP + "\\d(?:" + GAP + "\\d){7,14}(?!\\d)");
    private static final Pattern NINE =
            Pattern.compile("(?<!\\d|\\d,)[2-7](?:[^\\p{L}\\d\\uE000]{0,3}\\d){8}(?![^\\p{L}\\d\\uE000]{0,3}\\d)");
    private static final Pattern SUM = Pattern.compile(
            "(?<![\\d,.+]|\\d[^\\p{L}\\d]{1,3}|\\+[^\\p{L}\\d]{1,3})(\\d{1,3}(?:,\\d{3})+|\\d{1,3}(?: \\d{3})+|\\d{4,12}|0\\d)"
                    + "(?![\\d]|,\\d|[^\\p{L}\\d]{1,3}\\d)");

    private static String grouped(String digits) {
        return String.format(Locale.ROOT, "%,d", Long.parseLong(digits));
    }

    private static boolean money(String number) {
        String digits = number.replaceAll("[, ]", "");
        if (number.contains(" ") && !digits.endsWith("000")) {
            return false;
        }
        // Nine digits or more that begin as a phone number does are one, whatever they end in: 772 100 000, 256 772 100
        // 000.
        boolean phone = digits.length() >= 9 && (digits.startsWith("7") || digits.startsWith("256"));
        if (digits.startsWith("0") || phone || TypedNumbers.isYear(number)) {
            return false;
        }
        return digits.length() <= 6
                || digits.length() == 7 && number.contains(",")
                || digits.length() <= 8 && digits.endsWith("000")
                || digits.length() <= 12 && digits.endsWith("00000");
    }

    private static String asBefore(String text) {
        List<String> sums = new ArrayList<>();
        // A private character, which is neither a word nor a digit to what reads the rest.
        String t = SUM.matcher(ID_NUMBER.matcher(text).replaceAll(" " + AskQuestion.TAKEN_OUT + " "))
                .replaceAll(m -> {
                    if (m.group(1).length() == 2) {
                        // Part of a name, "Borrower 02", not the beginning of a phone number: nothing stands beside it.
                        sums.add(m.group(1));
                        return "\uE000";
                    }
                    if (!money(m.group(1))) {
                        return Matcher.quoteReplacement(m.group());
                    }
                    sums.add(grouped(m.group(1).replaceAll("[, ]", "")));
                    return "\uE000";
                });
        t = PHONE.matcher(t).replaceAll(" " + AskQuestion.TAKEN_OUT + " ");
        t = NINE.matcher(t).replaceAll(" " + AskQuestion.TAKEN_OUT + " ");
        for (String found = TypedNumbers.longNumber(t); found != null; found = TypedNumbers.longNumber(t)) {
            String before = t;
            for (String word : TypedNumbers.wordsOf(found)) {
                t = Pattern.compile("(?<![\\p{L}\\p{N}])" + Pattern.quote(word) + "(?![\\p{L}\\p{N}])")
                        .matcher(t)
                        .replaceFirst(" " + AskQuestion.TAKEN_OUT + " ");
            }
            if (t.equals(before)) {
                t = t.replaceAll("\\d", " ");
            }
        }
        StringBuilder out = new StringBuilder();
        int next = 0;
        for (char c : t.replaceAll("(?:\\s*\\[number taken out\\][\\s.,/_+()-]*)+", " " + AskQuestion.TAKEN_OUT + " ")
                .toCharArray()) {
            out.append(c == '\uE000' && next < sums.size() ? sums.get(next++) : String.valueOf(c));
        }
        return out.toString();
    }

    /** Figures that go out, but for codes and sums that can be nothing else. */
    private static int leaves(String sent) {
        return sent.replaceAll("\\b[MOB]\\d+\\b", "")
                .replaceAll("\\b\\d{1,3}(?:,\\d{3})*,000\\b", "")
                .replaceAll("\\D", "")
                .length();
    }

    /** Issue #1430: an order to change something is known by its first words, a question about it is not one. */
    @Test
    void frAia18_anOrderToChangeSomethingIsKnown() {
        for (String text : List.of(
                "Write off the loan of Veska",
                "please delete Veska's loan",
                "can you approve Veska's application",
                "add a payment for Veska",
                "send sms to Veska")) {
            Cleaned c = clean(text);
            assertThat(c.choice()).as(text).isNotNull();
            assertThat(c.change()).as(text).isTrue();
        }
        for (String text : List.of(
                "how much did I write off this year",
                "send me what Veska owes",
                "add up what Veska owes",
                "how is Veska paying",
                "did we record a payment of Veska")) {
            assertThat(clean(text).change()).as(text).isFalse();
        }
    }

    @Test
    void frAia18_aNameALittleMisspeltIsStillThatPerson() {
        assertThat(clean("does Veka Mosengo still owe").sent()).isEqualTo("does M1 still owe");
        assertThat(clean("does Veska Mosngo still owe").sent()).isEqualTo("does M1 still owe");
        assertThat(clean("is brindow late").sent()).isEqualTo("is M1 late");
    }

    @Test
    void frAia18_aNameThatFitsSeveralIsChosenByThePerson() {
        Cleaned c = clean("how much does Veska owe");
        assertThat(c.sent()).isNull();
        assertThat(c.choice().word()).isEqualTo("veska");
        assertThat(c.choice().candidates())
                .extracting(AskQuestion.Candidate::id)
                .containsExactly(VESKA, VESKA_TWO);
        assertThat(AskQuestion.clean("how much does Veska owe", DIRECTORY, new AskCodes(), Map.of("veska", VESKA_TWO))
                        .sent())
                .isEqualTo("how much does M1 owe");
        // An id that was never offered chooses nobody.
        assertThat(AskQuestion.clean("how much does Veska owe", DIRECTORY, new AskCodes(), Map.of("veska", TALO))
                        .sent())
                .isNull();
    }

    @Test
    void frAia18_anotherPersonIsNeverTakenForOneOfOurs() {
        Cleaned c = clean("how much does Talo Kranzler owe");
        assertThat(c.sent()).isEqualTo("how much does " + AskQuestion.UNKNOWN + " owe");
        assertThat(c.unknown()).containsExactly("Talo", "Kranzler");
        assertThat(clean("how much does Wilberto Kranz owe").sent())
                .isEqualTo("how much does " + AskQuestion.UNKNOWN + " owe");
        for (String name : List.of("mary", "john", "nakato", "grace", "okello", "Rose")) {
            assertThat(clean("does " + name + " owe me").sent()).isEqualTo("does " + AskQuestion.UNKNOWN + " owe me");
        }
        // Near an everyday word, but nobody of ours: never read as that word.
        for (String name : List.of("rita", "mark", "juma", "walter", "owen", "logan", "lata", "monty", "tendo")) {
            Cleaned near = clean("does " + name + " owe me");
            assertThat(near.sent()).as(name).isEqualTo("does " + AskQuestion.UNKNOWN + " owe me");
            assertThat(near.unknown()).containsExactly(name);
        }
    }

    @Test
    void frAia18_anEverydayWordThatIsAlsoANameIsReadAsTheWord() {
        assertThat(clean("what is due on Sunday").sent()).isEqualTo("what is due on sunday");
        assertThat(clean("how is sunday oskri paying").sent()).isEqualTo("how is M1 paying");
    }

    @Test
    void frAia18_aMisspeltWordGoesAsTheWordItIsNearest() {
        assertThat(clean("hw is biz").sent()).isEqualTo("how is business");
        assertThat(clean("how much is comming in tomorow").sent()).isEqualTo("how much is coming in tomorrow");
        Cleaned c = clean("wich borowers r late");
        assertThat(c.sent()).isEqualTo("which borrowers are late");
        assertThat(c.read()).containsEntry("wich", "which").containsEntry("borowers", "borrowers");
    }

    @Test
    void frAia18_phoneAndIdNumbersAndEmailsAreTakenOut() {
        for (String shape : List.of(
                "0770000001",
                "+256 770 000 001",
                "0770-000-001",
                "770000001",
                "256770000001",
                "CMTEST0000001A",
                "a.b@example.com",
                "4000 1234 5678 9010",
                "772 123 456",
                "+256 772 100 000",
                "256772100000",
                "256 772 100 000",
                "772 100 000",
                "772,100,000",
                "0772 100 000",
                "+772 100 000",
                "+44 770 000 000",
                "772-123-456",
                "392123456",
                "392,123,456",
                "77 21 23 456",
                "772.123.456",
                "772 / 123 / 456",
                "0772 12 34 56",
                "(772) 123456",
                "7 7 2 1 2 3 4 5 6",
                "seven seven two one two three four five six",
                "\u0660\u0667\u0667\u0660\u0660\u0660\u0660\u0660\u0660\u0661",
                "07\u200B70000001")) {
            assertThat(clean("who is " + shape + " and what do they owe").sent())
                    .as(shape)
                    .contains("who is " + AskQuestion.TAKEN_OUT)
                    .doesNotContainPattern("\\d{3}");
        }
    }

    @Test
    void frAia18_anAmountStaysAndIsGrouped() {
        assertThat(clean("can I lend 5000000 today").sent()).isEqualTo("can i lend 5,000,000 today");
        assertThat(clean("call tel772123456 now").sent()).doesNotContainPattern("\\d");
        assertThat(clean("can I lend 5 million").sent()).isEqualTo("can i lend 5 million");
        assertThat(clean("can I lend 500k in 2026?").sent()).isEqualTo("can i lend 500k in 2026?");
        assertThat(clean("can I lend 2 500 000 today").sent()).isEqualTo("can i lend 2,500,000 today");
        assertThat(clean("who owes more than 100 000").sent()).isEqualTo("who owes more than 100,000");
        assertThat(clean("can I lend 5,000,000 to 3 people in 14 days").sent())
                .isEqualTo("can i lend 5,000,000 to 3 people in 14 days");
        assertThat(clean("what came in from 1 to 23 december 2026").sent())
                .isEqualTo("what came in from 1 to 23 december 2026");
        assertThat(clean("what came in on 5/12/2026").sent()).isEqualTo("what came in on 5 12 2026");
    }

    /** Any Uganda number, however its digits are grouped and with or without its first 0, never leaves whole or in large part. */
    @Test
    void frAia18_noPhoneNumberLeavesInAnyGrouping() {
        java.util.Random r = new java.util.Random(1393);
        String[] marks = {" ", "-", ".", "/", ",", "  ", " - ", ") ", "_"};
        String[] before = {"call ", "who is ", "", "number ", "send to ", "tel:"};
        String[] after = {" about the loan", "", "?", " today", " owes me", ", is he late"};
        for (int i = 0; i < 100_000; i++) {
            StringBuilder digits = new StringBuilder(new String[] {"", "0", "256", "+256", "+"}[r.nextInt(5)])
                    .append(2 + r.nextInt(6));
            for (int k = 0; k < 8; k++) {
                digits.append(i % 4 == 0 && k > 2 ? 0 : r.nextInt(10));
            }
            boolean money = digits.toString().matches("(?!256)[2-6]\\d{3}00000");
            StringBuilder typed = new StringBuilder();
            for (int k = 0; k < digits.length(); k++) {
                typed.append(digits.charAt(k));
                if (k < digits.length() - 1 && r.nextInt(3) == 0) {
                    typed.append(marks[r.nextInt(marks.length)]);
                }
            }
            String text = before[r.nextInt(before.length)] + typed + after[r.nextInt(after.length)];
            Cleaned c = clean(text);
            assertThat(c.sent() == null
                            || money
                            || c.sent().replaceAll("\\D", "").length() <= 3)
                    .as(text + " -> " + c.sent())
                    .isTrue();
            assertThat(money || c.number()).as(text).isTrue();
        }
    }

    @Test
    void frAia18_anotherLanguageIsSaidAndNotSent() {
        Cleaned c = clean("Ssente mmeka ezitannasasulwa, era ani asinga okubanjibwa?");
        assertThat(c.foreign()).isTrue();
        assertThat(c.sent()).isNull();
    }

    @Test
    void frAia18_everyWordThatLeavesIsOnOurList() {
        // Whatever is typed, what goes out is made of our words, codes, amounts and marks.
        java.util.Random r = new java.util.Random(7);
        String letters = "abcdefghijklmnopqrstuvwxyzABCDEFG'- 0123456789.,?";
        for (int i = 0; i < 20_000; i++) {
            StringBuilder raw = new StringBuilder("what does ");
            for (int k = 0; k < 24; k++) {
                raw.append(letters.charAt(r.nextInt(letters.length())));
            }
            Cleaned c = clean(raw.toString());
            if (c.sent() == null) {
                continue;
            }
            String rest = c.sent().replace(AskQuestion.UNKNOWN, " ").replace(AskQuestion.TAKEN_OUT, " ");
            for (String word : rest.split("[\\s?.!,%:;]+")) {
                assertThat(word.isEmpty()
                                || word.matches("[MOB]\\d+")
                                || word.matches("\\d[\\d,.]*(?:k|K|m|M|bn|st|nd|rd|th)?")
                                || AskQuestion.known(word))
                        .as(raw + " -> " + c.sent() + " : " + word)
                        .isTrue();
            }
            assertThat(c.sent()).doesNotContainPattern("\\d{5}");
        }
    }
}
