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
        assertThat(LENDING.version()).isEqualTo("assistant-2-lending");
        assertThat(SHOP.version()).isEqualTo("assistant-2-shop");
        assertThat(BOTH.version()).isEqualTo("assistant-2-both");
        assertThat(LENDING.text())
                .contains("Weekly note on loans to watch")
                .doesNotContain("Evening report")
                .doesNotContain("Tidy my names")
                .doesNotContain("shop");
        assertThat(SHOP.text())
                .contains("Evening report")
                .contains("Tidy my names")
                .doesNotContain("loan")
                .doesNotContain("Member");
        assertThat(BOTH.text()).contains("Weekly note on loans to watch").contains("Evening report");
        // Neither module says everything rather than too little.
        assertThat(AiNotice.forModules(false, false)).isEqualTo(BOTH);
    }

    @Test
    void frAia01_everyNoticeSaysWhereItGoesThatAQuestionIsSentAndThatTheWordsCanBeWrong() {
        for (AiNotice n : List.of(LENDING, SHOP, BOTH)) {
            assertThat(n.text())
                    .contains("outside companies")
                    .contains("outside Uganda")
                    .contains("the words of your question")
                    .contains("such as May, Sunday or Will, can be sent")
                    .contains("they can still be wrong")
                    .contains("You can switch the assistant off at any time")
                    .doesNotContain("%")
                    .doesNotContain("totals and counts, with");
        }
    }

    @Test
    void frAia01_theShortPartHoldsWhatAnOwnerWouldBeSurprisedByAndPointsToTheFullList() {
        for (AiNotice n : List.of(LENDING, SHOP, BOTH)) {
            assertThat(n.shortText())
                    .contains("outside Uganda")
                    .contains("the words of your questions")
                    .contains("such as May or Sunday")
                    .contains("can be wrong")
                    .contains("See everything that is sent")
                    .contains("Accepting covers the full list")
                    .doesNotContain("%");
            assertThat(n.shortText().length()).isLessThan(n.text().length() / 2);
        }
        assertThat(LENDING.shortText())
                .contains("single loans")
                .contains("Officer A")
                .doesNotContain("Seller");
        assertThat(SHOP.shortText())
                .contains("Seller A")
                .contains("marked B1")
                .contains("go as you typed them")
                .doesNotContain("loan");
        assertThat(BOTH.shortText())
                .contains("single loans")
                .contains("Seller A")
                .contains("go as you typed them");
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
                        "assistant-2-lending+ccae311771b6",
                        "assistant-2-shop+d5ade71dc69b",
                        "assistant-2-both+1644fd17c259");
    }

    // ---- The next edition, proposed (issue #1393)
    // --------------------------------------------------------------------

    @Test
    void frAia22_theNextEditionIsNotInForceUntilTheProductOwnerApprovesIt() {
        assertThat(AiNotice.ASK_IN_FORCE).isFalse();
        assertThat(LENDING.version()).isEqualTo("assistant-2-lending");
        assertThat(LENDING.text()).doesNotContain("Ask your business");
    }

    @Test
    void frAia22_theNextEditionTellsOfSinglePeopleAndOfWhatIsKept() {
        AiNotice lending = AiNoticeNext.forModules(true, false);
        AiNotice shop = AiNoticeNext.forModules(false, true);
        AiNotice both = AiNoticeNext.forModules(true, true);
        for (AiNotice n : List.of(lending, both)) {
            assertThat(n.shortText())
                    .contains("single borrowers")
                    .contains("outside Uganda")
                    .contains("May or Sunday")
                    .contains("switch it off");
            assertThat(n.text())
                    .contains("about one borrower or one loan officer")
                    .contains("keeps them for 30 minutes")
                    .contains("last four questions")
                    .contains("savings held, saved and withdrawn")
                    .contains("whether you said");
        }
        assertThat(lending.text()).doesNotContain("shop").doesNotContain("item");
        assertThat(shop.text()).doesNotContain("borrower").doesNotContain("Ask your business");
        for (AiNotice n : List.of(lending, shop, both)) {
            // Uses that ask no AI any more are not named.
            assertThat(n.text() + n.shortText())
                    .doesNotContain("Weekly note")
                    .doesNotContain("leaking")
                    .doesNotContain("Evening report")
                    .doesNotContain("%");
            assertThat(n.acceptedAs()).startsWith(n.version() + "+").hasSizeLessThanOrEqualTo(40);
            assertThat(n.shortText().length()).isLessThan(n.text().length() * 3 / 5);
        }
    }
}
