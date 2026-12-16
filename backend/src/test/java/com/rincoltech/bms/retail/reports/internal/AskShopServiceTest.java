package com.rincoltech.bms.retail.reports.internal;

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
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.EveningFigures;
import com.rincoltech.bms.retail.reports.ShopDayCash;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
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
 * Ask your shop (FR-AIA-11, issue #1148, ADR-176): every figure in an answer is the result of a report query run for the
 * asker, the sentence and the link are the application's, the model sees only the codes of the shops the asker may see, and
 * a figure the asker may not see is never read into an answer. Fabricated shops and amounts only.
 */
class AskShopServiceTest {

    static final UUID SHOP_A = UUID.fromString("00000000-0000-4000-8000-00000000a001");
    static final UUID SHOP_B = UUID.fromString("00000000-0000-4000-8000-00000000a002");
    static final LocalDate TODAY = LocalDate.of(2026, 12, 17);
    static final Period THIS_WEEK = Period.resolve("this_week", TODAY).orElseThrow();

    final FigureQuestions questions = mock(FigureQuestions.class);
    final EveningFigures figures = mock(EveningFigures.class);
    final DashboardService dashboard = mock(DashboardService.class);
    final CreditService credit = mock(CreditService.class);
    final ShopDayCash cash = mock(ShopDayCash.class);
    final CurrentTenant tenant = mock(CurrentTenant.class);
    final BusinessClock clock = new BusinessClock(Clock.fixed(Instant.parse("2026-12-17T09:00:00Z"), ZoneOffset.UTC));
    final AskShopService service = new AskShopService(
            questions, figures, dashboard, credit, cash, tenant, clock, mock(PlatformTransactionManager.class));

    @BeforeEach
    void setUp() {
        when(tenant.profile())
                .thenReturn(new CurrentTenant.Profile(
                        UUID.randomUUID(), "test", "Test Business", "UGX", ZoneId.of("Africa/Kampala"), false));
        when(figures.shops())
                .thenReturn(List.of(
                        new EveningFigures.Shop(SHOP_A, "Zorvex Test Shop"),
                        new EveningFigures.Shop(SHOP_B, "Quillam Test Shop")));
        signIn(Set.of("retail.sale.read", "retail.sale.all_sellers", "retail.profit.read"), true, Set.of());
    }

    @AfterEach
    void signOut() {
        CurrentPrincipal.clear();
    }

    static void signIn(Set<String> permissions, boolean all, Set<UUID> branches) {
        CurrentPrincipal.set(Principal.uniform(UUID.randomUUID(), "staff", permissions, all, branches));
    }

    void chooses(String tool, String place, Period period) {
        when(questions.choose(any(), eq(TODAY), eq(AskShopService.DEFAULT_PERIOD)))
                .thenReturn(new FigureQuestions.Result(new Choice(tool, place, period, "gemini"), null));
    }

    static DashboardApi.Report withRange(long sales, long count, Long profit) {
        DashboardApi.Range range = mock(DashboardApi.Range.class);
        when(range.current()).thenReturn(new DashboardApi.Figures(sales, count, null, profit, null));
        DashboardApi.Report report = mock(DashboardApi.Report.class);
        when(report.range()).thenReturn(range);
        return report;
    }

    @Test
    void frAia11_salesOfOneShopComeFromTheDashboardForThatShopAndPeriod() {
        chooses("sales", "S1", THIS_WEEK);
        DashboardApi.Report report = withRange(1_250_000, 42, 300_000L);
        when(dashboard.dashboard(List.of(SHOP_A), "custom", LocalDate.of(2026, 12, 14), TODAY))
                .thenReturn(report);

        Answer answer = service.ask("How much did Zorvex's shop make this week?");

        assertThat(answer.source()).isEqualTo("figure");
        assertThat(answer.answer()).isEqualTo("Zorvex Test Shop sold UGX 1,250,000 this week (42 sales).");
        assertThat(answer.link()).isEqualTo(AskShopService.SALES);
    }

    @Test
    void frAia11_theModelGetsTheToolsAndOnlyTheCodesOfShopsTheAskerSees() {
        signIn(Set.of("retail.sale.read"), false, Set.of(SHOP_B));
        when(questions.choose(any(), any(), any())).thenReturn(FigureQuestions.Result.none("unknown"));

        Answer answer = service.ask("how much did we sell?");

        ArgumentCaptor<FigureQuestions.Request> sent = ArgumentCaptor.forClass(FigureQuestions.Request.class);
        verify(questions).choose(sent.capture(), eq(TODAY), eq("today"));
        assertThat(sent.getValue().tools()).isEqualTo(AskShopService.TOOLS);
        // Shop B keeps its place in the list, S2, so a code means the same shop to everyone.
        assertThat(sent.getValue().places()).isEqualTo(Map.of("S2", "Quillam Test Shop"));
        assertThat(answer.source()).isEqualTo("unanswered");
        assertThat(answer.reason()).isEqualTo("unknown");
        assertThat(answer.link()).isEqualTo(AskShopService.DASHBOARD);
        verifyNoInteractions(dashboard, credit, cash);
    }

    @Test
    void frAia11_whenTheAssistantIsOffNoReportIsReadAndTheAnswerSaysWhy() {
        when(questions.choose(any(), any(), any())).thenReturn(FigureQuestions.Result.none("ai_off"));

        Answer answer = service.ask("how much did we sell today?");

        assertThat(answer.source()).isEqualTo("unanswered");
        assertThat(answer.answer()).isEqualTo(Answer.message("ai_off"));
        verifyNoInteractions(dashboard, credit, cash);
    }

    @Test
    void frAia11_profitTheAskerMayNotSeeIsNeverInTheAnswer() {
        chooses("profit", null, THIS_WEEK);
        DashboardApi.Report report = withRange(1_250_000, 42, null);
        when(dashboard.dashboard(null, "custom", LocalDate.of(2026, 12, 14), TODAY))
                .thenReturn(report);

        Answer answer = service.ask("what profit did we make this week?");

        assertThat(answer.source()).isEqualTo("not_allowed");
        assertThat(answer.answer()).doesNotContain("UGX");
        assertThat(answer.link()).isEqualTo(AskShopService.PROFIT);
    }

    @Test
    void frAia11_aReportTheAskerIsRefusedIsSaidPlainly() {
        chooses("sales", null, THIS_WEEK);
        when(dashboard.dashboard(any(), any(), any(), any()))
                .thenThrow(new ApiException(HttpStatus.FORBIDDEN, "permission_denied", "Denied", "Denied"));

        Answer answer = service.ask("how much did all the shops sell?");

        assertThat(answer.source()).isEqualTo("not_allowed");
        assertThat(answer.answer()).doesNotContain("UGX");
    }

    @Test
    void frAia11_expensesNeedTheCashBookInEveryShopAsked() {
        chooses("expenses", "S1", THIS_WEEK);

        Answer refused = service.ask("what did Zorvex spend this week?");
        assertThat(refused.source()).isEqualTo("not_allowed");
        verifyNoInteractions(cash);

        signIn(Set.of("retail.sale.read", "retail.cashbook.read"), true, Set.of());
        when(cash.of(eq(SHOP_A), any())).thenReturn(new ShopDayCash.Cash(20_000, List.of(), 0, 0, 0, 0));
        Answer answer = service.ask("what did Zorvex spend this week?");
        // Monday 14 to Thursday 17 December: four days of UGX 20,000.
        assertThat(answer.answer()).isEqualTo("Zorvex Test Shop spent UGX 80,000 on expenses this week.");
        assertThat(answer.link()).isEqualTo(AskShopService.EXPENSES);
    }

    @Test
    void frAia11_whoOwesSaysThePartPastDue() {
        chooses("owed", null, null);
        CreditApi.Report report = mock(CreditApi.Report.class);
        when(report.totals()).thenReturn(new CreditApi.Ageing(900_000, 700_000, 150_000, 50_000, 0, 0));
        when(credit.report(null, null, null, null, null)).thenReturn(report);

        Answer answer = service.ask("who owes me?");

        assertThat(answer.answer()).isEqualTo("Buyers owe you UGX 900,000, UGX 200,000 of it past due.");
        assertThat(answer.link()).isEqualTo(AskShopService.CREDIT);
    }

    @Test
    void frAia11_theShopThatSoldMostIsTheDashboardsBestShop() {
        chooses("best_shop", null, THIS_WEEK);
        DashboardApi.Range range = mock(DashboardApi.Range.class);
        when(range.bestShop())
                .thenReturn(new DashboardApi.Leader(SHOP_B, null, "Quillam Test Shop", 640_000, 12, null));
        DashboardApi.Report report = mock(DashboardApi.Report.class);
        when(report.range()).thenReturn(range);
        when(dashboard.dashboard(null, "custom", LocalDate.of(2026, 12, 14), TODAY))
                .thenReturn(report);

        Answer answer = service.ask("which shop sold most this week?");

        assertThat(answer.answer()).isEqualTo("Quillam Test Shop sold most this week: UGX 640,000.");
    }

    // JUSTIFICATION-A3: the review of #1148 asked for a currency with cents and the long expenses period.

    @Test
    void frAia11_aCurrencyWithCentsIsShownInMajorUnits() {
        when(tenant.profile())
                .thenReturn(new CurrentTenant.Profile(
                        UUID.randomUUID(), "test", "Test Business", "KES", ZoneId.of("Africa/Nairobi"), false));
        chooses("sales", "S1", THIS_WEEK);
        DashboardApi.Report report = withRange(125_000, 3, 30_000L);
        when(dashboard.dashboard(List.of(SHOP_A), "custom", LocalDate.of(2026, 12, 14), TODAY))
                .thenReturn(report);

        Answer answer = service.ask("how much did Zorvex sell this week?");

        // 125,000 cents are 1,250 shillings, never "KES 125,000".
        assertThat(answer.answer()).isEqualTo("Zorvex Test Shop sold KES 1,250.00 this week (3 sales).");
        assertThat(AskShopService.money("UGX", 640_000)).isEqualTo("UGX 640,000");
        assertThat(AskShopService.money("USD", -5)).isEqualTo("-USD 0.05");
    }

    @Test
    void frAia11_expensesOverTooLongAPeriodSayHowLongItMayBe() {
        signIn(Set.of("retail.sale.read", "retail.cashbook.read"), true, Set.of());
        chooses("expenses", null, Period.resolve("this_year", TODAY).orElseThrow());

        Answer answer = service.ask("what did we spend this year?");

        assertThat(answer.source()).isEqualTo("unanswered");
        assertThat(answer.reason()).isEqualTo("period_too_long");
        assertThat(answer.answer()).isEqualTo(Answer.message("period_too_long")).contains("three months");
        assertThat(answer.link()).isEqualTo(AskShopService.EXPENSES);
        verifyNoInteractions(cash);
    }

    @Test
    void placesAreCodedInTheOrderOfTheShops() {
        Principal owner = Principal.uniform(UUID.randomUUID(), "staff", Set.of("retail.sale.read"), true, Set.of());
        Map<String, AskShopService.Place> places = service.places(owner);
        Map<String, UUID> ids = new LinkedHashMap<>();
        places.forEach((code, place) -> ids.put(code, place.branchId()));
        assertThat(ids).containsExactly(Map.entry("S1", SHOP_A), Map.entry("S2", SHOP_B));
    }
}
