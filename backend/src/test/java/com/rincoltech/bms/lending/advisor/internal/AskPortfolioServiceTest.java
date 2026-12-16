package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.core.help.FigureQuestions;
import com.rincoltech.bms.core.help.FigureQuestions.Answer;
import com.rincoltech.bms.core.help.FigureQuestions.Choice;
import com.rincoltech.bms.core.help.FigureQuestions.Period;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.lending.insights.InsightsFigures;
import com.rincoltech.bms.lending.insights.InsightsFigures.ParGroupBy;
import com.rincoltech.bms.lending.insights.InsightsFigures.PortfolioScope;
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
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Ask about my portfolio (FR-AIA-11, FR-AIA-07, issues #230 and #1148, ADR-175): the figure is the insights figures' own for
 * the asker's scope, the model sees branch codes only, and a refused scope gives no figure. Fabricated branches and amounts.
 */
class AskPortfolioServiceTest {

    static final UUID HEAD = UUID.fromString("00000000-0000-4000-8000-00000000b001");
    static final UUID EAST = UUID.fromString("00000000-0000-4000-8000-00000000b002");
    static final UUID CLOSED = UUID.fromString("00000000-0000-4000-8000-00000000b003");
    static final LocalDate TODAY = LocalDate.of(2026, 12, 17);

    final FigureQuestions questions = mock(FigureQuestions.class);
    final InsightsFigures insights = mock(InsightsFigures.class);
    final Branches branches = mock(Branches.class);
    final BusinessClock clock = new BusinessClock(Clock.fixed(Instant.parse("2026-12-17T09:00:00Z"), ZoneOffset.UTC));
    final AskPortfolioService service =
            new AskPortfolioService(questions, insights, branches, clock, mock(PlatformTransactionManager.class));

    @BeforeEach
    void setUp() {
        when(branches.all())
                .thenReturn(List.of(
                        new Branches.Branch(HEAD, "HQ", "Test Head Office", true, true, true, true, null),
                        new Branches.Branch(CLOSED, "OLD", "Test Old Branch", false, false, true, true, null),
                        new Branches.Branch(EAST, "EST", "Test East Branch", false, true, true, true, null)));
        CurrentPrincipal.set(
                Principal.uniform(UUID.randomUUID(), "staff", Set.of("lending.insights.read"), true, Set.of()));
    }

    @AfterEach
    void signOut() {
        CurrentPrincipal.clear();
    }

    void chooses(String tool, String place, Period period) {
        when(questions.choose(any(), eq(TODAY), eq(AskPortfolioService.DEFAULT_PERIOD)))
                .thenReturn(new FigureQuestions.Result(new Choice(tool, place, period, "gemini"), null));
    }

    @Test
    void frAia11_closedBranchesAreLeftOutAndOnlyCodesAreOffered() {
        when(questions.choose(any(), any(), any())).thenReturn(FigureQuestions.Result.none("unknown"));

        Answer answer = service.ask("who is late this week?");

        ArgumentCaptor<FigureQuestions.Request> sent = ArgumentCaptor.forClass(FigureQuestions.Request.class);
        verify(questions).choose(sent.capture(), eq(TODAY), eq("this_month"));
        assertThat(sent.getValue().places()).isEqualTo(Map.of("B1", "Test Head Office", "B2", "Test East Branch"));
        assertThat(sent.getValue().tools()).isEqualTo(AskPortfolioService.TOOLS);
        assertThat(answer.source()).isEqualTo("unanswered");
        assertThat(answer.link()).isEqualTo(AskPortfolioService.INSIGHTS);
        verifyNoInteractions(insights);
    }

    @Test
    void frAia11_howMuchWeCollectedInNovemberIsTheCollectionsFigure() {
        Period november = Period.resolve("month_11", TODAY).orElseThrow();
        chooses("collected", null, november);
        PortfolioScope scope =
                new PortfolioScope(LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 30), TODAY, null, null, null);
        when(insights.scope(LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 30), null, null, null))
                .thenReturn(scope);
        InsightsFigures.CollectionGroup total = new InsightsFigures.CollectionGroup(
                "all", "All", 5_000_000, 4_000_000, 8000L, 0, 0, 0, 0, 0, 0, 4_500_000, 0);
        when(insights.collections(eq(scope), eq(ParGroupBy.NONE), any()))
                .thenReturn(new InsightsFigures.CollectionFigures(
                        LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 30), "UGX", total, List.of()));

        Answer answer = service.ask("how much did we collect in November?");

        assertThat(answer.source()).isEqualTo("figure");
        assertThat(answer.answer())
                .isEqualTo("You collected UGX 4,500,000 in November 2026. That is 80.0% of what fell due on time.");
    }

    @Test
    void frAia11_arrearsOfOneBranchSayWhereToSeeWhoIsLate() {
        chooses("arrears", "B2", null);
        PortfolioScope scope = new PortfolioScope(TODAY, TODAY, TODAY, List.of(EAST), null, null);
        when(insights.scope(TODAY, TODAY, List.of(EAST), null, null)).thenReturn(scope);
        InsightsFigures.ParGroup total = new InsightsFigures.ParGroup(
                "all", "All", 40, 20_000_000, 1_200_000, 900L, 1250L, 500L, 200L, List.of());
        when(insights.par(eq(scope), eq(ParGroupBy.NONE), any()))
                .thenReturn(new InsightsFigures.ParFigures(TODAY, "live", "UGX", total, List.of()));

        Answer answer = service.ask("who is late at the east branch?");

        assertThat(answer.answer())
                .isEqualTo("Arrears at Test East Branch are UGX 1,200,000 today. Portfolio at risk over 30 days is"
                        + " 12.5%. The arrears list shows who is late.");
    }

    @Test
    void frAia11_aScopeTheAskerIsRefusedGivesNoFigure() {
        chooses("outstanding", null, null);
        when(insights.scope(any(), any(), any(), any(), any()))
                .thenThrow(new ApiException(HttpStatus.FORBIDDEN, "permission_denied", "Denied", "Denied"));

        Answer answer = service.ask("what is outstanding?");

        assertThat(answer.source()).isEqualTo("not_allowed");
        assertThat(answer.answer()).doesNotContain("UGX");
    }

    @Test
    void basisPointsAreShownWithOneDecimal() {
        assertThat(AskPortfolioService.percent(1250)).isEqualTo("12.5%");
        assertThat(AskPortfolioService.percent(8000)).isEqualTo("80.0%");
        assertThat(AskPortfolioService.percent(4)).isEqualTo("0.0%");
        assertThat(AskPortfolioService.percent(5)).isEqualTo("0.1%");
    }
}
