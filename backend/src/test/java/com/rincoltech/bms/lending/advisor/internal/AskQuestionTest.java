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
        assertThat(clean("wich custmers r late").sent()).isEqualTo("which customers are late");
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
        assertThat(clean("can I lend 5 million").sent()).isEqualTo("can i lend 5 million");
        assertThat(clean("can I lend 500k in 2026?").sent()).isEqualTo("can i lend 500k in 2026?");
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
            assertThat(c.sent()).doesNotContainPattern("\\d{6}");
        }
    }
}
