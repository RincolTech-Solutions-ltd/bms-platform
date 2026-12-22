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
import com.rincoltech.bms.core.tenancy.CurrentTenant;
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
import java.time.ZoneId;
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
 * Ask about my portfolio (FR-AIA-11, FR-AIA-07, issues #230 and #1148, ADR-176): the figure is the insights figures' own for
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
    final CurrentTenant tenant = mock(CurrentTenant.class);
    final BusinessClock clock = new BusinessClock(Clock.fixed(Instant.parse("2026-12-17T09:00:00Z"), ZoneOffset.UTC));
    final AskPortfolioService service = new AskPortfolioService(
            questions, insights, branches, tenant, clock, mock(PlatformTransactionManager.class));

    static CurrentTenant.Profile profile(String currency, String zone) {
        return new CurrentTenant.Profile(
                UUID.fromString("00000000-0000-4000-8000-00000000a001"),
                "test-lender",
                "Test Lender",
                currency,
                ZoneId.of(zone),
                false);
    }

    @BeforeEach
    void setUp() {
        when(tenant.profile()).thenReturn(profile("UGX", "Africa/Kampala"));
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
                .isEqualTo(
                        "You collected UGX 4,500,000 across all branches in November 2026. That is 80.0% of what fell"
                                + " due on time. To see this in Insights, choose All branches at the top of the page and"
                                + " the same dates.");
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
                        + " 12.5%. The arrears list shows who is late. To see this in Insights, choose Test"
                        + " East Branch at the top of the page.");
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

    // JUSTIFICATION-A3: the two tests the #1148 review asked for (the business's own zone, a currency with cents).

    @Test
    void frAia11_todayIsTheBusinessesOwnDayNotTheDefaultZones() {
        // 23:30 on 17 December in UTC is already 18 December for a lender in Nairobi's zone (UTC+3), and still the 17th
        // for one whose zone is behind UTC.
        BusinessClock lateEvening =
                new BusinessClock(Clock.fixed(Instant.parse("2026-12-17T23:30:00Z"), ZoneOffset.UTC));
        AskPortfolioService late = new AskPortfolioService(
                questions, insights, branches, tenant, lateEvening, mock(PlatformTransactionManager.class));
        when(questions.choose(any(), any(), any())).thenReturn(FigureQuestions.Result.none("unknown"));

        when(tenant.profile()).thenReturn(profile("KES", "Africa/Nairobi"));
        late.ask("what did we collect today?");
        verify(questions).choose(any(), eq(LocalDate.of(2026, 12, 18)), eq("this_month"));

        when(tenant.profile()).thenReturn(profile("USD", "America/New_York"));
        late.ask("what did we collect today?");
        verify(questions).choose(any(), eq(LocalDate.of(2026, 12, 17)), eq("this_month"));
    }

    @Test
    void frAia11_aCurrencyWithCentsIsShownInMajorUnits() {
        when(tenant.profile()).thenReturn(profile("USD", "UTC"));
        chooses("outstanding", null, null);
        PortfolioScope scope = new PortfolioScope(TODAY, TODAY, TODAY, null, null, null);
        when(insights.scope(TODAY, TODAY, null, null, null)).thenReturn(scope);
        InsightsFigures.PortfolioGroup total =
                new InsightsFigures.PortfolioGroup("all", "All", 3, 3, 125_000, 9_000, 0, 41_667L);
        when(insights.portfolio(eq(scope), eq(ParGroupBy.NONE), any()))
                .thenReturn(new InsightsFigures.PortfolioFigures(TODAY, "live", "USD", total, List.of()));

        Answer answer = service.ask("what is outstanding?");

        // 125,000 cents are 1,250 dollars, never "USD 125,000".
        assertThat(answer.answer())
                .isEqualTo(
                        "Principal outstanding across all branches is USD 1,250.00 on 3 loans. To see this in Insights,"
                                + " choose All branches at the top of the page.");
        assertThat(AskPortfolioService.money("UGX", 4_500_000)).isEqualTo("UGX 4,500,000");
        assertThat(AskPortfolioService.money("KES", -5)).isEqualTo("-KES 0.05");
    }

    /** The outstanding answer for a scope the insights service resolved to these branches and this officer. */
    String outstandingFor(List<UUID> covered, UUID officer) {
        chooses("outstanding", null, null);
        PortfolioScope scope = new PortfolioScope(TODAY, TODAY, TODAY, covered, officer, null);
        when(insights.scope(TODAY, TODAY, null, null, null)).thenReturn(scope);
        when(insights.portfolio(eq(scope), eq(ParGroupBy.NONE), any()))
                .thenReturn(new InsightsFigures.PortfolioFigures(
                        TODAY,
                        "live",
                        "UGX",
                        new InsightsFigures.PortfolioGroup("all", "All", 3, 3, 125_000, 9_000, 0, 41_667L),
                        List.of()));
        return service.ask("how much money is out on loan?").answer();
    }

    // Issue #1364: the figure covers what the asker may see, while Insights opens on the branch chosen at the top.

    @Test
    void frAia11_theAnswerNamesTheBranchesItCoversForSomeoneWhoSeesOnlySome() {
        assertThat(outstandingFor(List.of(HEAD, EAST), null))
                .isEqualTo(
                        "Principal outstanding across Test Head Office and Test East Branch is UGX 125,000 on 3 loans."
                                + " Insights shows one branch at a time, so its figure can differ.");
        assertThat(outstandingFor(List.of(EAST), null))
                .startsWith("Principal outstanding at Test East Branch is ")
                .endsWith("choose Test East Branch at the top of the page.");
        // No branch at all, or one that is closed and has no name here, never breaks the sentence.
        assertThat(outstandingFor(List.of(), null))
                .startsWith("Principal outstanding across the branches you can see is ");
        assertThat(outstandingFor(List.of(CLOSED), null))
                .startsWith("Principal outstanding across the branches you can see is ");
    }

    @Test
    void frAia11_anOfficerIsToldTheAnswerCountsOnlyTheirOwnLoans() {
        assertThat(outstandingFor(null, UUID.randomUUID()))
                .contains("This counts only the loans you are the officer for.");
        assertThat(outstandingFor(null, null)).doesNotContain("officer");
    }

    @Test
    void frAia11_aBusinessWithOneBranchIsToldNothingAboutBranches() {
        when(branches.all())
                .thenReturn(List.of(new Branches.Branch(HEAD, "HQ", "Test Head Office", true, true, true, true, null)));
        assertThat(outstandingFor(null, null)).isEqualTo("Principal outstanding is UGX 125,000 on 3 loans.");
    }

    @Test
    void basisPointsAreShownWithOneDecimal() {
        assertThat(AskPortfolioService.percent(1250)).isEqualTo("12.5%");
        assertThat(AskPortfolioService.percent(8000)).isEqualTo("80.0%");
        assertThat(AskPortfolioService.percent(4)).isEqualTo("0.0%");
        assertThat(AskPortfolioService.percent(5)).isEqualTo("0.1%");
    }

    @Test
    void negativePercentagesKeepTheirSign() {
        // Integer division of -1 by 10 is 0, which used to drop the minus sign of a small fall.
        assertThat(AskPortfolioService.percent(-15)).isEqualTo("-0.2%");
        assertThat(AskPortfolioService.percent(-5)).isEqualTo("-0.1%");
        assertThat(AskPortfolioService.percent(-1250)).isEqualTo("-12.5%");
        assertThat(AskPortfolioService.percent(-4)).isEqualTo("0.0%");
    }
}
