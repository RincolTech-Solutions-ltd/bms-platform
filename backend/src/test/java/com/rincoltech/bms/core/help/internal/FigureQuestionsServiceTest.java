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
import java.util.function.Predicate;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * A question about the business's own figures (FR-AIA-11, issue #1148, ADR-176): the model only chooses one of the tools
 * offered, a place code offered and a period of the fixed list; it never sees a figure, a place name or any word that is
 * not a report word; nothing is sent unless the AI assistant is on, acknowledged and under its caps and the asker has an
 * hourly question left. Fabricated names only.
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

    void answers(String json) {
        when(chain.send(eq("retail_ask"), any(), eq(FigureQuestionsService.PURPOSE), any(), any()))
                .thenReturn(new FigureNotes.Result(json, "gemini", null));
    }

    @Test
    void frAia11_theChoiceComesBackCheckedAndThePlaceNameNeverLeaves() {
        answers("{\"tool\": \"sales\", \"place\": \"S1\", \"period\": \"this_week\"}");

        Result result = service.choose(request("How much did Zorvex Test Shop sell this week?"), TODAY, "today");

        assertThat(result.reason()).isNull();
        assertThat(result.choice().tool()).isEqualTo("sales");
        assertThat(result.choice().place()).isEqualTo("S1");
        assertThat(result.choice().period().from()).isEqualTo(LocalDate.of(2026, 12, 14));
        assertThat(result.choice().period().to()).isEqualTo(TODAY);
        assertThat(result.choice().provider()).isEqualTo("gemini");

        ArgumentCaptor<LlmClient.Request> sent = ArgumentCaptor.forClass(LlmClient.Request.class);
        UUID asker = CurrentPrincipal.require().userId();
        verify(chain).send(eq("retail_ask"), sent.capture(), eq("figure_question"), eq(asker), any());
        assertThat(sent.getValue().json()).isTrue();
        assertThat(sent.getValue().messages().get(0).content())
                .isEqualTo(FigureQuestionsService.instructions(request("anything")));
        String user = sent.getValue().messages().get(1).content();
        assertThat(user)
                .isEqualTo("PLACES: S1, S2\nQUESTION: how much did S1 sell this week")
                .doesNotContain("Zorvex")
                .doesNotContain("Quillam");
    }

    @Test
    void frAia11_theCheckInsideTheProviderLoopTurnsDownWhatWasNotOffered() {
        answers("{\"tool\": \"sales\"}");
        service.choose(request("how much did we sell?"), TODAY, "today");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Predicate<String>> usable = ArgumentCaptor.forClass(Predicate.class);
        verify(chain).send(eq("retail_ask"), any(), eq("figure_question"), any(), usable.capture());
        // Prose, a tool not offered or a code not offered sends the chain on to the next provider.
        assertThat(usable.getValue().test("Sales were UGX 900,000")).isFalse();
        assertThat(usable.getValue().test("{\"tool\":\"delete_all\"}")).isFalse();
        assertThat(usable.getValue().test("{\"tool\":\"sales\",\"place\":\"S9\"}"))
                .isFalse();
        // A valid choice, or a plain "none", ends it.
        assertThat(usable.getValue().test("{\"tool\":\"owed\",\"place\":\"S2\"}"))
                .isTrue();
        assertThat(usable.getValue().test("{\"tool\":\"none\"}")).isTrue();
    }

    @Test
    void frAia11_aWordThatMayBeANameStopsTheQuestionBeforeAnythingIsSent() {
        // A buyer's or member's name typed in lower case is not a report word, so nothing leaves at all.
        for (String question : List.of(
                "how much does brontu owe at Quillam?",
                "Did Brontu sell more at Quillam in November?",
                "sales of flimzo soap this week",
                "who owes? call +256 700 000 012",
                "email test.person@example.test")) {
            assertThat(service.choose(request(question), TODAY, "today").reason())
                    .as(question)
                    .isEqualTo("not_sent");
        }
        verifyNoInteractions(chain);
        verify(store, never()).ticket(any(), any(), any(), any(), anyLong());
    }

    @Test
    void frAia11_onlyCodesReportWordsShortNumbersAndYearsLeave() {
        assertThat(FigureQuestionsService.vetted("What did S2 sell in November 2026?", PLACES))
                .contains("what did S2 sell in november 2026");
        assertThat(FigureQuestionsService.vetted("profit in the last 7 days, s1's shop", PLACES))
                .contains("profit in the last 7 days S1 s shop");
        assertThat(FigureQuestionsService.vetted("PAR30 at all branches", PLACES))
                .contains("par30 at all branches");
        // A code the request did not offer, a long figure, or nothing at all is not sent.
        assertThat(FigureQuestionsService.vetted("sales at S9", PLACES)).isEmpty();
        assertThat(FigureQuestionsService.vetted("sales over 50000", PLACES)).isEmpty();
        assertThat(FigureQuestionsService.vetted("?!", PLACES)).isEmpty();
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

    // JUSTIFICATION-A3: the second review of #1174 asks for the issue's own example and the name-like report words.

    @Test
    void frAia11_theIssuesOwnExampleIsAnsweredForAShopNamedAfterAPerson() {
        // Issue #1148 asks "how much did <name>'s shop make this week?" of a shop named after the person who runs it.
        Map<String, String> places = Map.of("S1", "Talvina's Shop", "S2", "Quillam Test Shop");
        answers("{\"tool\":\"sales\",\"place\":\"S1\",\"period\":\"this_week\"}");

        Result result = service.choose(
                new Request(
                        "retail_ask",
                        "a shop owner's shops",
                        TOOLS,
                        places,
                        "How much did Talvina’s shop make this week?"),
                TODAY,
                "today");

        assertThat(result.reason()).isNull();
        assertThat(result.choice().place()).isEqualTo("S1");
        assertThat(result.choice().period().from()).isEqualTo(LocalDate.of(2026, 12, 14));
        ArgumentCaptor<LlmClient.Request> sent = ArgumentCaptor.forClass(LlmClient.Request.class);
        verify(chain).send(eq("retail_ask"), sent.capture(), any(), any(), any());
        assertThat(sent.getValue().messages().get(1).content())
                .isEqualTo("PLACES: S1, S2\nQUESTION: how much did S1 s shop make this week")
                .doesNotContainIgnoringCase("talvina");
    }

    @Test
    void frAia11_aWordInOnePlacesNameStandsForThatPlaceAndAWordInTwoForNeither() {
        Map<String, String> places = Map.of("S1", "Talvina Fancy Store", "S2", "Quillam Fancy Store");
        assertThat(FigureQuestionsService.coded("what did Talvina's shop sell?", places))
                .isEqualTo("what did S1's shop sell?");
        // "Fancy" is in both names, so it names neither and the question does not leave.
        assertThat(FigureQuestionsService.coded("what did fancy sell?", places)).isEqualTo("what did fancy sell?");
        assertThat(FigureQuestionsService.vetted("what did fancy sell?", places))
                .isEmpty();
    }

    @Test
    void frAia11_aReportWordThatIsAlsoANameIsNotTakenWhenAPlaceNameHoldsIt() {
        Map<String, String> places = Map.of("S1", "May Test Shop", "S2", "Sunday Quillam");
        // The place codes are found first, so the shop's own name still leaves as its code.
        assertThat(FigureQuestionsService.vetted(
                        FigureQuestionsService.coded("sales at May Test Shop", places), places))
                .contains("sales at S1");
        // A bare "may" or "sunday" could be the month, the day or the person the shop is named after: nothing leaves.
        for (String question : List.of("how much did may sell?", "what does sunday owe?", "sales in May")) {
            assertThat(FigureQuestionsService.vetted(FigureQuestionsService.coded(question, places), places))
                    .as(question)
                    .isEmpty();
        }
        // With no place named like that, the month and the day are report words.
        assertThat(FigureQuestionsService.vetted("sales in may", PLACES)).contains("sales in may");
        assertThat(FigureQuestionsService.vetted("sales on sunday", PLACES)).contains("sales on sunday");
    }

    @Test
    void frAia11_theShortMonthsThatAreAlsoNamesAreNotTakenWhenAPlaceNameHoldsThem() {
        Map<String, String> places = Map.of("S1", "Jan Test Shop", "S2", "Dec Quillam", "S3", "Mar Sept Store");
        for (String question :
                List.of("how much does jan owe?", "what did dec sell?", "sales in mar", "profit in sept")) {
            assertThat(FigureQuestionsService.vetted(FigureQuestionsService.coded(question, places), places))
                    .as(question)
                    .isEmpty();
        }
        assertThat(FigureQuestionsService.NAME_LIKE).contains("jan", "mar", "dec", "sept");
        // With no place named like that, the short months are report words.
        assertThat(FigureQuestionsService.vetted("sales in jan", PLACES)).contains("sales in jan");
        assertThat(FigureQuestionsService.vetted("profit in sept", PLACES)).contains("profit in sept");
    }

    @Test
    void frAia11_aPlaceNameAndAMonthLeaveAsACodeAndAReportWord() {
        answers("{\"tool\":\"sales\",\"period\":\"month_11\"}");
        Result result = service.choose(request("Did Quillam sell more in November?"), TODAY, "today");

        assertThat(result.choice().period().code()).isEqualTo("month_11");
        ArgumentCaptor<LlmClient.Request> sent = ArgumentCaptor.forClass(LlmClient.Request.class);
        verify(chain).send(eq("retail_ask"), sent.capture(), any(), any(), any());
        String user = sent.getValue().messages().get(1).content();
        assertThat(user).endsWith("QUESTION: did S2 sell more in november").doesNotContain("Quillam");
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
