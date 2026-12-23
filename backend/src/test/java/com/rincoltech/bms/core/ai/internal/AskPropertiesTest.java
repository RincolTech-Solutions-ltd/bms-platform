package com.rincoltech.bms.core.ai.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Everything unset is safe, and a real business cannot be let in before the notice is approved (issue #1393, FR-AIA-22). */
class AskPropertiesTest {

    private static final String ONE = "00000000-0000-4000-8000-000000000001";
    private static final String TWO = "00000000-0000-4000-8000-000000000002";

    private static AskProperties with(String tenants, String effort, Integer questions) {
        return new AskProperties(tenants, null, effort, questions, null, null, null, null);
    }

    @Test
    void frAia22_unsetLetsNobodyIn() {
        for (String s : new String[] {null, "", "  ", "off", "demo-lender", ONE + "x"}) {
            assertThat(with(s, null, null).ids()).as(s).isEmpty();
            assertThat(with(s, null, null).everybody()).isFalse();
        }
        AskProperties p = with(" " + ONE + " ,typo", " ", null);
        assertThat(p.ids()).containsExactly(UUID.fromString(ONE));
        assertThat(p.effort()).isEqualTo("low");
        assertThat(p.questionsPerDay()).isGreaterThanOrEqualTo(30);
        // The day's tokens hold at least thirty questions of the most a question may use, less what a usual one leaves
        // over.
        assertThat(p.tenantDailyTokens()).isGreaterThanOrEqualTo(30 * AssistantQuestionsService.TOKENS / 2);
    }

    @Test
    void frAia22_aTypoFailsTheStart() {
        assertThatThrownBy(() -> with("", "maximum", null)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> with("", null, -1)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void frAia22_beforeTheNoticeIsInForceOneBusinessAtMost() {
        Set<UUID> two = with(ONE + "," + TWO, null, null).ids();
        assertThat(AssistantQuestionsService.offered(two, false)).isEmpty();
        assertThat(AssistantQuestionsService.offered(two, true)).hasSize(2);
        assertThat(AssistantQuestionsService.offered(with(ONE, null, null).ids(), false))
                .hasSize(1);
    }
}
