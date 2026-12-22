package com.rincoltech.bms.core.ai;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.core.ai.AiGateway.AiResult;
import com.rincoltech.bms.core.ai.AiGateway.Reason;
import com.rincoltech.bms.core.ai.CheckedCall.Asked;
import com.rincoltech.bms.core.ai.CheckedCall.Verdict;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** An answer the caller's check refuses is asked for once more and no further (issue #1371, ADR-211). */
class CheckedCallTest {

    private static final LlmClient.Request REQUEST = new LlmClient.Request(
            List.of(new LlmClient.Message("system", "Rules."), new LlmClient.Message("user", "FACTS\n")),
            100,
            true,
            "{}");

    private final AiGateway gateway = mock(AiGateway.class);

    private static AiResult answered(String text) {
        return new AiResult(text, 1, 1, "stop", null, UUID.randomUUID());
    }

    private Asked<String> ask(AiResult first, AiResult second) {
        when(gateway.complete(eq("brief"), any(), any(), eq(2))).thenReturn(first, second);
        return CheckedCall.ask(
                gateway,
                "brief",
                null,
                REQUEST,
                2,
                text -> text.startsWith("good") ? Verdict.of(text) : Verdict.refused("invented_number"));
    }

    @Test
    void anAnswerThatPassesIsAskedForOnce() {
        Asked<String> asked = ask(answered("good"), null);
        assertThat(asked.value()).isEqualTo("good");
        verify(gateway, times(1)).complete(any(), any(), any(), eq(2));
        verify(gateway).checked("brief", asked.result().callId(), true, null, true);
    }

    @Test
    void aRefusedAnswerIsAskedForOnceMoreWithTheRuleAndNothingOfTheAnswer() {
        AiResult first = answered("bad 999");
        Asked<String> asked = ask(first, answered("good"));
        assertThat(asked.value()).isEqualTo("good");
        assertThat(asked.refusedBy()).isNull();
        verify(gateway).checked("brief", first.callId(), false, "invented_number", false);
        verify(gateway).checked("brief", asked.result().callId(), true, null, true);
        ArgumentCaptor<LlmClient.Request> sent = ArgumentCaptor.forClass(LlmClient.Request.class);
        verify(gateway, times(2)).complete(any(), any(), sent.capture(), eq(2));
        LlmClient.Request again = sent.getAllValues().get(1);
        assertThat(again.messages().get(0)).isEqualTo(REQUEST.messages().get(0));
        assertThat(again.messages().get(1).content())
                .startsWith("FACTS\n")
                .contains("invented number")
                .doesNotContain("999");
        assertThat(again.schema()).isEqualTo(REQUEST.schema());
        assertThat(again.maxTokens()).isEqualTo(REQUEST.maxTokens());
    }

    @Test
    void thereIsNeverAThird() {
        AiResult first = answered("bad");
        AiResult second = answered("bad again");
        Asked<String> asked = ask(first, second);
        // Two refused calls are one refused request.
        verify(gateway).checked("brief", first.callId(), false, "invented_number", false);
        verify(gateway).checked("brief", second.callId(), false, "invented_number", true);
        assertThat(asked.value()).isNull();
        assertThat(asked.refusedBy()).isEqualTo("invented_number");
        assertThat(asked.result()).isEqualTo(second);
        verify(gateway, times(2)).complete(any(), any(), any(), eq(2));
    }

    @Test
    void aSecondTryACapRefusesLeavesTheFirstRefusal() {
        AiResult first = answered("bad");
        Asked<String> asked = ask(first, AiResult.fallback(Reason.TENANT_TOKEN_CAP, UUID.randomUUID()));
        assertThat(asked.result()).isEqualTo(first);
        verify(gateway).checked("brief", null, false, "invented_number", true);
        assertThat(asked.value()).isNull();
        assertThat(asked.refusedBy()).isEqualTo("invented_number");
    }

    @Test
    void aCallThatIsNotAnsweredIsNotAskedAgain() {
        Asked<String> asked = ask(AiResult.fallback(Reason.TIMEOUT, UUID.randomUUID()), null);
        assertThat(asked.result().reason()).isEqualTo(Reason.TIMEOUT);
        verify(gateway, times(1)).complete(any(), any(), any(), eq(2));
        verify(gateway, never()).checked(any(), any(), eq(false), any(), eq(true));
    }
}
