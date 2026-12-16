package com.rincoltech.bms.core.help.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.core.ai.AiGateway;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.help.FigureNotes;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Ask BMS's chain as a question about figures uses it (FR-AIA-11, issue #1148, ADR-176): an answer that is not a valid
 * choice falls through to the next provider, and each call is held against the AI assistant's daily caps in {@code
 * ai_calls} before it is made, so a cap the administrator set stops these questions too. The evening report's path is
 * unchanged and charges nothing here.
 */
class FigureNotesServiceTest {

    static final String VALID = "{\"tool\": \"sales\", \"place\": \"all\", \"period\": \"today\"}";

    final LlmClient gemini = mock(LlmClient.class);
    final LlmClient groq = mock(LlmClient.class);
    final AskProperties.Provider free = new AskProperties.Provider(null, null, null, null, null, null);
    final AskProviders providers = new AskProviders(
            List.of(new AskProviders.Provider("gemini", gemini, free), new AskProviders.Provider("groq", groq, free)));
    final AskProperties properties =
            new AskProperties("", null, null, null, null, null, null, null, null, null, null, null);
    final AskStore store = mock(AskStore.class);
    final AiGateway gateway = mock(AiGateway.class);
    final BusinessClock clock = new BusinessClock(Clock.fixed(Instant.parse("2026-12-17T09:00:00Z"), ZoneOffset.UTC));
    final FigureNotesService service = new FigureNotesService(providers, properties, store, gateway, clock);

    final UUID asker = UUID.fromString("00000000-0000-4000-8000-0000000000c1");
    final AiGateway.Charge held = new AiGateway.Charge(UUID.randomUUID(), null, 100, 200);

    static LlmClient.Request prompt() {
        return new LlmClient.Request(
                List.of(new LlmClient.Message("system", "rules"), new LlmClient.Message("user", "QUESTION: sales")),
                200,
                true);
    }

    @BeforeEach
    void setUp() {
        when(store.reserve(any(), any(), any(), anyLong(), any(), any(), any()))
                .thenReturn(Optional.of(UUID.randomUUID()));
        when(gemini.model()).thenReturn("test-gemini");
        when(groq.model()).thenReturn("test-groq");
        when(gateway.charge(eq("figure_question"), eq(asker), any(), any())).thenReturn(held);
    }

    @Test
    void frAia11_anAnswerThatIsNotAValidChoiceFallsThroughToTheNextProvider() throws Exception {
        when(gemini.complete(any())).thenReturn(new LlmClient.Result("Sales were good today.", 40, 6, "stop"));
        when(groq.complete(any())).thenReturn(new LlmClient.Result(VALID, 40, 12, "stop"));

        FigureNotes.Result result =
                service.send("retail_ask", prompt(), "figure_question", asker, text -> text.startsWith("{"));

        assertThat(result.text()).isEqualTo(VALID);
        assertThat(result.provider()).isEqualTo("groq");
        // Both calls were made, so both are charged and settled with what each provider reported.
        verify(gateway).charge("figure_question", asker, "test-gemini", prompt());
        verify(gateway).charge("figure_question", asker, "test-groq", prompt());
        verify(gateway).settle(held, true, true, 40, 6);
        verify(gateway).settle(held, true, true, 40, 12);
    }

    @Test
    void frAia11_whenNoProviderGivesAValidChoiceTheChainFails() throws Exception {
        when(gemini.complete(any())).thenReturn(new LlmClient.Result("{\"tool\": \"delete_all\"}", 40, 6, "stop"));
        when(groq.complete(any())).thenReturn(new LlmClient.Result("no", 40, 1, "stop"));

        FigureNotes.Result result = service.send("retail_ask", prompt(), "figure_question", asker, text -> false);

        assertThat(result.text()).isNull();
        assertThat(result.reason()).isEqualTo("all_failed");
        verify(gateway, times(2)).charge(any(), any(), any(), any());
    }

    @Test
    void frAia11_theAiAssistantsCapsStopTheCallBeforeAnyProviderIsAsked() throws Exception {
        when(gateway.charge(any(), any(), any(), any()))
                .thenReturn(AiGateway.Charge.refused(AiGateway.Reason.TENANT_COST_CAP, UUID.randomUUID()));

        FigureNotes.Result result = service.send("retail_ask", prompt(), "figure_question", asker, text -> true);

        assertThat(result.reason()).isEqualTo("daily_cap");
        verify(gemini, never()).complete(any());
        verify(groq, never()).complete(any());
        verify(store, never()).reserve(any(), any(), any(), anyLong(), any(), any(), any());
    }

    @Test
    void frAia11_aSwitchedOffAssistantSaysSo() {
        assertThat(FigureNotesService.refusal(AiGateway.Reason.NOT_ENABLED)).isEqualTo("ai_off");
        assertThat(FigureNotesService.refusal(AiGateway.Reason.NOT_ALLOWED)).isEqualTo("ai_off");
        assertThat(FigureNotesService.refusal(AiGateway.Reason.PLATFORM_TOKEN_CAP))
                .isEqualTo("daily_cap");
        assertThat(FigureNotesService.refusal(AiGateway.Reason.INTERNAL_ERROR)).isEqualTo("all_failed");
    }

    @Test
    void frAia11_aCallAskBmsSpendRefusesGivesItsCapsReservationBack() throws Exception {
        when(store.reserve(eq("gemini"), any(), any(), anyLong(), any(), any(), any()))
                .thenReturn(Optional.empty());
        when(groq.complete(any())).thenReturn(new LlmClient.Result(VALID, 40, 12, "stop"));

        FigureNotes.Result result = service.send("retail_ask", prompt(), "figure_question", asker, text -> true);

        assertThat(result.provider()).isEqualTo("groq");
        verify(gateway).settle(held, false, false, -1, -1);
        verify(gemini, never()).complete(any());
    }

    @Test
    void theEveningReportsPathChargesNothingHere() throws Exception {
        when(gemini.complete(any())).thenReturn(new LlmClient.Result("A good day.", 40, 6, "stop"));

        FigureNotes.Result result = service.send("evening_notes", prompt());

        assertThat(result.text()).isEqualTo("A good day.");
        verifyNoInteractions(gateway);
    }
}
