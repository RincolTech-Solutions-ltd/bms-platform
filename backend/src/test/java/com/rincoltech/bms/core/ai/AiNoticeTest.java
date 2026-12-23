package com.rincoltech.bms.core.ai;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The notice of what the AI assistant sends (FR-AIA-01, ADR-210, issue #1364): one text for the modules a business uses, under a
 * version of its own, and a wording that cannot change without a new edition.
 */
class AiNoticeTest {

    static final AiNotice LENDING = AiNotice.forModules(true, false);
    static final AiNotice SHOP = AiNotice.forModules(false, true);
    static final AiNotice BOTH = AiNotice.forModules(true, true);

    @Test
    void frAia01_eachBusinessReadsOnlyWhatItsOwnModulesSend() {
        assertThat(LENDING.version()).isEqualTo("assistant-3-lending");
        assertThat(SHOP.version()).isEqualTo("assistant-3-shop");
        assertThat(BOTH.version()).isEqualTo("assistant-3-both");
        assertThat(LENDING.text())
                .contains("Ask your business")
                .doesNotContain("Tidy my names")
                .doesNotContain("shop")
                .doesNotContain("item");
        assertThat(SHOP.text())
                .contains("Tidy my names")
                .doesNotContain("Ask your business")
                .doesNotContain("borrower")
                .doesNotContain("loan");
        assertThat(BOTH.text()).contains("Ask your business").contains("Tidy my names");
        // Neither module says everything rather than too little.
        assertThat(AiNotice.forModules(false, false)).isEqualTo(BOTH);
    }

    @Test
    void frAia01_everyNoticeSaysWhereItGoesAndThatItCanBeWrong() {
        for (AiNotice n : List.of(LENDING, SHOP, BOTH)) {
            assertThat(n.text())
                    .contains("outside companies")
                    .contains("outside Uganda")
                    .contains("It can choose badly")
                    .contains("You can switch the assistant off at any time")
                    .doesNotContain("%");
            // Uses that ask no AI any more are not named.
            assertThat(n.text() + n.shortText())
                    .doesNotContain("Weekly note")
                    .doesNotContain("leaking")
                    .doesNotContain("Evening report");
        }
    }

    @Test
    void frAia01_theShortPartHoldsWhatAnOwnerWouldBeSurprisedByAndPointsToTheFullList() {
        for (AiNotice n : List.of(LENDING, SHOP, BOTH)) {
            assertThat(n.shortText())
                    .contains("outside Uganda")
                    .contains("the words of your questions")
                    .contains("such as May or Sunday")
                    .contains("can choose badly")
                    .contains("switch it off")
                    .contains("See everything that is sent")
                    .contains("Accepting covers the full list")
                    .doesNotContain("%");
            assertThat(n.shortText().length()).isLessThan(n.text().length() * 3 / 5);
        }
        assertThat(LENDING.shortText()).contains("single borrowers").doesNotContain("shop");
        assertThat(SHOP.shortText()).contains("go as you typed them").doesNotContain("borrower");
        assertThat(BOTH.shortText()).contains("single borrowers").contains("go as you typed them");
    }

    /** Issue #1393: what the assistant that looks the records up sends of single people, and what is kept of a question. */
    @Test
    void frAia22_theNoticeOfALenderTellsOfSinglePeopleAndOfWhatIsKept() {
        for (AiNotice n : List.of(LENDING, BOTH)) {
            assertThat(n.text())
                    .contains("about one borrower or one loan officer")
                    .contains("keeps them for 30 minutes")
                    .contains("last four questions")
                    .contains("savings held, saved and withdrawn")
                    .contains("whether you said")
                    // The question box that a lender keeps while this is not offered to them.
                    .contains("Ask about your figures, in Help");
        }
    }

    /** Only this edition, word for word and with lending in it, lets a question go. */
    @Test
    void frAia22_onlyAnAcceptanceOfTheTextThatTellsOfAskingCounts() {
        assertThat(AiNotice.tellsOfAsking(LENDING.acceptedAs())).isTrue();
        assertThat(AiNotice.tellsOfAsking(BOTH.acceptedAs())).isTrue();
        for (String other : new String[] {
            null,
            "",
            "advisor-1+0123456789ab",
            "assistant-2-lending+ccae311771b6",
            "assistant-2-both+1644fd17c259",
            "assistant-3-lending",
            "assistant-3-lending+ccae311771b6",
            SHOP.acceptedAs()
        }) {
            assertThat(AiNotice.tellsOfAsking(other)).as(other).isFalse();
        }
    }

    @Test
    void frAia01_theDigestCoversBothParts() {
        AiNotice otherShort = new AiNotice(LENDING.version(), "Changed.", LENDING.text());
        assertThat(otherShort.acceptedAs()).isNotEqualTo(LENDING.acceptedAs());
    }

    @Test
    void frAia01_anAcceptanceNamesTheTextAndFitsItsSetting() {
        for (AiNotice n : List.of(LENDING, SHOP, BOTH)) {
            assertThat(n.acceptedAs()).startsWith(n.version() + "+").hasSizeLessThanOrEqualTo(40);
        }
    }

    /** A digest that moved means the wording changed: raise {@link AiNotice#EDITION}, then pin the new digests here. */
    @Test
    void frAia01_theWordingOfAnEditionNeverChanges() {
        assertThat(List.of(LENDING.acceptedAs(), SHOP.acceptedAs(), BOTH.acceptedAs()))
                .containsExactly(
                        "assistant-3-lending+1d38a95e2fef",
                        "assistant-3-shop+4a8876648597",
                        "assistant-3-both+bae859de4399");
    }
}
