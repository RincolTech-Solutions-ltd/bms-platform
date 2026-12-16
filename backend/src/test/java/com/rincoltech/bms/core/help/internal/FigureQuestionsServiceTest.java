package com.rincoltech.bms.core.help.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.help.FigureNotes;
import com.rincoltech.bms.core.help.FigureQuestions.Period;
import com.rincoltech.bms.core.help.FigureQuestions.Request;
import com.rincoltech.bms.core.help.FigureQuestions.Result;
import com.rincoltech.bms.core.help.FigureQuestions.Tool;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * A question about the business's own figures (FR-AIA-11, issue #1148, ADR-175): the model only chooses one of the tools
 * offered, a place code offered and a period of the fixed list; it never sees a figure or a place name; nothing is sent
 * unless the AI assistant is on, acknowledged and under its caps and the asker has an hourly question left. Fabricated
 * names only.
 */
class FigureQuestionsServiceTest {

    static final LocalDate TODAY = LocalDate.of(2026, 12, 17); // a Thursday

    static final List<Tool> TOOLS = List.of(
            new Tool("sales", "how much was sold in a period", true),
            new Tool("owed", "how much buyers owe now", false));

    static final Map<String, String> PLACES = Map.of("S1", "Zorvex Test Shop", "S2", "Quillam");

    static Request request(String question) {
        return new Request("retail_ask", "a shop owner's shops", TOOLS, PLACES, question);
    }

    final AiSettings ai = mock(AiSettings.class);
    final AskStore store = mock(AskStore.class);
    final FigureNotesService chain = mock(FigureNotesService.class);
    final AskProviders providers =
            new AskProviders(List.of(new AskProviders.Provider("gemini", mock(LlmClient.class), null)));
    final AskProperties properties =
            new AskProperties("", null, null, null, null, null, null, null, null, null, null, null);
    final BusinessClock clock = new BusinessClock(Clock.fixed(Instant.parse("2026-12-17T09:00:00Z"), ZoneOffset.UTC));
    final FigureQuestionsService service = new FigureQuestionsService(chain, providers, properties, store, ai, clock);

    @BeforeEach
    void signIn() {
        CurrentPrincipal.set(Principal.uniform(UUID.randomUUID(), "staff", Set.of("retail.sale.read"), true, Set.of()));
        when(ai.active()).thenReturn(true);
        when(ai.status()).thenReturn(status(true, 0));
        when(store.ticket(eq("ask"), any(), any(), any(), anyLong())).thenReturn(true);
    }

    @AfterEach
    void signOut() {
        CurrentPrincipal.clear();
    }

    static AiSettings.Status status(boolean acknowledged, long tokensUsed) {
        return new AiSettings.Status(
                true,
                true,
                true,
                1000,
                1_000_000,
                "USD",
                tokensUsed,
                0,
                acknowledged ? UUID.randomUUID() : null,
                acknowledged ? Instant.parse("2026-12-01T08:00:00Z") : null,
                acknowledged ? "v1" : null,
                1);
    }

    @Test
    void frAia11_theChoiceComesBackCheckedAndThePlaceNameNeverLeaves() {
        when(chain.send(eq("retail_ask"), any()))
                .thenReturn(new FigureNotes.Result(
                        "{\"tool\": \"sales\", \"place\": \"S1\", \"period\": \"this_week\"}", "gemini", null));

        Result result = service.choose(request("How much did Zorvex Test Shop sell this week?"), TODAY, "today");

        assertThat(result.reason()).isNull();
        assertThat(result.choice().tool()).isEqualTo("sales");
        assertThat(result.choice().place()).isEqualTo("S1");
        assertThat(result.choice().period().from()).isEqualTo(LocalDate.of(2026, 12, 14));
        assertThat(result.choice().period().to()).isEqualTo(TODAY);
        assertThat(result.choice().provider()).isEqualTo("gemini");

        ArgumentCaptor<LlmClient.Request> sent = ArgumentCaptor.forClass(LlmClient.Request.class);
        verify(chain).send(eq("retail_ask"), sent.capture());
        assertThat(sent.getValue().json()).isTrue();
        assertThat(sent.getValue().messages().get(0).content())
                .isEqualTo(FigureQuestionsService.instructions(request("anything")));
        String user = sent.getValue().messages().get(1).content();
        assertThat(user)
                .contains("PLACES: S1, S2")
                .contains("S1")
                .doesNotContain("Zorvex")
                .doesNotContain("Quillam");
    }

    @Test
    void frAia11_theToolListIsTheSameTextOnEveryCallSoItCanBeCached() {
        String first = FigureQuestionsService.instructions(request("how much did we sell?"));
        String second = FigureQuestionsService.instructions(request("who owes me at Quillam?"));
        assertThat(first).isEqualTo(second).startsWith(FigureQuestionsService.RULES);
        assertThat(first).contains("- sales: how much was sold in a period\n");
        assertThat(first).contains("- owed: how much buyers owe now (takes no period)\n");
        assertThat(first).doesNotContain("Zorvex").doesNotContain("S1");
    }

    @Test
    void frAia11_nothingIsSentWhileTheAssistantIsOffOrNotAcknowledgedOrOverItsCap() {
        when(ai.active()).thenReturn(false);
        assertThat(service.choose(request("how much did we sell?"), TODAY, "today")
                        .reason())
                .isEqualTo("ai_off");

        when(ai.active()).thenReturn(true);
        when(ai.status()).thenReturn(status(false, 0));
        assertThat(service.choose(request("how much did we sell?"), TODAY, "today")
                        .reason())
                .isEqualTo("not_acknowledged");

        when(ai.status()).thenReturn(status(true, 1000));
        assertThat(service.choose(request("how much did we sell?"), TODAY, "today")
                        .reason())
                .isEqualTo("daily_cap");

        verifyNoInteractions(chain);
        verify(store, never()).ticket(any(), any(), any(), any(), anyLong());
    }

    @Test
    void frAia11_withNoProviderNothingIsAsked() {
        FigureQuestionsService none =
                new FigureQuestionsService(chain, new AskProviders(List.of()), properties, store, ai, clock);
        assertThat(none.refusal()).isEqualTo("no_provider");
        assertThat(none.choose(request("how much did we sell?"), TODAY, "today").reason())
                .isEqualTo("no_provider");
        verifyNoInteractions(chain);
    }

    @Test
    void frAia11_theAskersHourlyQuestionsAreTakenBeforeTheCall() {
        when(store.ticket(eq("ask"), any(), any(), any(), anyLong())).thenReturn(false);
        assertThat(service.choose(request("how much did we sell?"), TODAY, "today")
                        .reason())
                .isEqualTo("rate_limited");
        verifyNoInteractions(chain);
    }

    @Test
    void frAia11_aToolPlaceOrPeriodNotOfferedIsNeverPassedOn() {
        Request r = request("q");
        assertThat(FigureQuestionsService.check("{\"tool\":\"delete_all\"}", r, TODAY, "today", "gemini")
                        .reason())
                .isEqualTo("all_failed");
        assertThat(FigureQuestionsService.check("{\"tool\":\"sales\",\"place\":\"S9\"}", r, TODAY, "today", "gemini")
                        .reason())
                .isEqualTo("all_failed");
        assertThat(FigureQuestionsService.check(
                                "{\"tool\":\"sales\",\"period\":\"2026-01-01\"}", r, TODAY, "today", "gemini")
                        .reason())
                .isEqualTo("all_failed");
        assertThat(FigureQuestionsService.check("Sales were UGX 900,000", r, TODAY, "today", "gemini")
                        .reason())
                .isEqualTo("all_failed");
        assertThat(FigureQuestionsService.check("{\"tool\":\"none\"}", r, TODAY, "today", "gemini")
                        .reason())
                .isEqualTo("unknown");
    }

    @Test
    void frAia11_noPlaceIsEveryPlaceAndAToolWithoutAPeriodGetsNone() {
        Request r = request("q");
        Result all = FigureQuestionsService.check(
                "```json\n{\"tool\":\"sales\",\"place\":\"all\",\"period\":\"none\"}\n```", r, TODAY, "today", "groq");
        assertThat(all.choice().place()).isNull();
        assertThat(all.choice().period().code()).isEqualTo("today");

        Result owed = FigureQuestionsService.check(
                "{\"tool\":\"owed\",\"place\":\"s2\",\"period\":\"this_week\"}", r, TODAY, "today", "groq");
        assertThat(owed.choice().place()).isEqualTo("S2");
        assertThat(owed.choice().period()).isNull();
    }

    @Test
    void frAia11_placeNamesBecomeTheirCodesLongestFirstAndWithoutTheWordShop() {
        Map<String, String> places = Map.of("S1", "Kibuye Test Shop", "S2", "Kibuye Test Shop Two", "S3", "Ab");
        assertThat(FigureQuestionsService.coded("what did kibuye test shop two sell?", places))
                .isEqualTo("what did S2 sell?");
        assertThat(FigureQuestionsService.coded("what did kibuye test shop sell?", places))
                .isEqualTo("what did S1 sell?");
        assertThat(FigureQuestionsService.coded("and Kibuye Test?", places)).isEqualTo("and S1?");
        // Two letters would match inside words, so a name that short is left as it is.
        assertThat(FigureQuestionsService.coded("about Ab", places)).isEqualTo("about Ab");
    }

    @Test
    void frAia11_theScrubKeepsCodesAndMonthsButTakesOutOtherNamesAndPhones() {
        when(chain.send(eq("retail_ask"), any()))
                .thenReturn(new FigureNotes.Result("{\"tool\":\"sales\",\"period\":\"month_11\"}", "gemini", null));
        service.choose(request("Did Brontu sell more at Quillam in November? call 0772 123 456"), TODAY, "today");

        ArgumentCaptor<LlmClient.Request> sent = ArgumentCaptor.forClass(LlmClient.Request.class);
        verify(chain).send(eq("retail_ask"), sent.capture());
        String user = sent.getValue().messages().get(1).content();
        assertThat(user).contains("[name]").contains("S2").contains("November").contains("[phone]");
        assertThat(user).doesNotContain("Brontu").doesNotContain("Quillam").doesNotContain("0772");
    }

    @Test
    void frAia11_periodsAreWorkedOutOnTheServerFromTheBusinessDate() {
        assertThat(Period.resolve("yesterday", TODAY).orElseThrow().from()).isEqualTo(LocalDate.of(2026, 12, 16));
        Period lastWeek = Period.resolve("last_week", TODAY).orElseThrow();
        assertThat(lastWeek.from()).isEqualTo(LocalDate.of(2026, 12, 7));
        assertThat(lastWeek.to()).isEqualTo(LocalDate.of(2026, 12, 13));
        Period november = Period.resolve("month_11", TODAY).orElseThrow();
        assertThat(november.from()).isEqualTo(LocalDate.of(2026, 11, 1));
        assertThat(november.to()).isEqualTo(LocalDate.of(2026, 11, 30));
        assertThat(november.words()).isEqualTo("in November 2026");
        // A month that has not started this year is last year's.
        Period january = Period.resolve("month_1", LocalDate.of(2026, 1, 10)).orElseThrow();
        assertThat(january.to()).isEqualTo(LocalDate.of(2026, 1, 10));
        assertThat(Period.resolve("month_2", LocalDate.of(2026, 1, 10))
                        .orElseThrow()
                        .from())
                .isEqualTo(LocalDate.of(2025, 2, 1));
        assertThat(Period.resolve("this_month", TODAY).orElseThrow().from()).isEqualTo(LocalDate.of(2026, 12, 1));
        assertThat(Period.resolve("month_13", TODAY)).isEmpty();
        assertThat(Period.resolve("next_week", TODAY)).isEmpty();
    }
}
