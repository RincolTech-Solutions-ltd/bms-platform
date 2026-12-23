package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.lending.advisor.internal.AskQuestion.Cleaned;
import com.rincoltech.bms.lending.insights.LoanRecords.Directory;
import com.rincoltech.bms.lending.insights.LoanRecords.Named;
import java.util.List;
import java.util.Map;
import java.util.UUID;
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
        assertThat(AskQuestion.clean("can I lend mukasa john 2 500 000", d, new AskCodes(), Map.of())
                        .sent())
                .isEqualTo("can i lend M1 2,500,000");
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
