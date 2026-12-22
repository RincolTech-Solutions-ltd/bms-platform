package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Where money is leaking and Explain this on a real database (issue #1152, ADR-195, FR-RET-136, FR-RET-137, FR-AIA-14).
 * Two businesses get the same 12 weeks of fabricated trading; one of them also gets every pattern planted in its last 4 weeks. Each check fires on the planted
 * pattern and stays quiet on the normal business, which shows "nothing unusual". One business never sees another's
 * findings, a caller without retail.profit.read is refused, and a caller scoped to one shop sees that shop only. The AI
 * write-up goes through the ADR-037 gate (purpose leakage, counted in ai_calls), sends the fixed instructions first and
 * only codes and figures last, never a person's name, a phone or a customer, and maps the codes back; with the assistant
 * off the rules' own words show. The weekly note queues one WhatsApp text per number and week with no person named.
 * Every name, number and amount here is fabricated.
 */
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=3",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=leakage-test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=500000",
            "bms.ai.tenant-daily-cost-micro=50000000"
        })
@TestMethodOrder(MethodOrderer.MethodName.class)
class LeakageIT extends IntegrationTest {

    static final TestDatabase.Fixture LEAKY = TestDatabase.tenant("leak-a", false, true);

    /** Leaky too, for c04 alone: no other test asks about it, so no kept answer can serve c04's question. */
    static final TestDatabase.Fixture LEAKY_FRESH = TestDatabase.tenant("leak-c", false, true);

    static final TestDatabase.Fixture NORMAL = TestDatabase.tenant("leak-b", false, true);

    static final String PROFIT = "retail.profit.read,retail.stock.read,retail.sale.read,retail.sale.all_sellers";

    /** A profit reader who sees only their own sales (ADR-055): no retail.sale.all_sellers. */
    static final String OWN_FIGURES = "retail.profit.read,retail.stock.read,retail.sale.read";

    /** Fabricated people: a name each test looks for in what is sent and what is shown. */
    static final String SELLER_ONE = "Zawadi Testseller";

    static final String SELLER_TWO = "Okello Testseller";
    static final String SELLER_THREE = "Nakato Testseller";
    static final String CUSTOMER = "Kasozi Testbuyer";
    /** Fabricated, in the all-zero test range the repo uses for phones (+2567000000NN). */
    static final String PHONE = "+256700000000";

    @DynamicPropertySource
    static void allowList(DynamicPropertyRegistry registry) {
        registry.add(
                "bms.ai.enabled-tenants",
                () -> LEAKY.tenantId() + "," + LEAKY_FRESH.tenantId() + "," + NORMAL.tenantId());
        // The operator opened the evening report for the leaky business only (BMS_EVENING_REPORT_TENANTS).
        registry.add("bms.retail.evening-report.tenants", () -> LEAKY.tenantId().toString());
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    LlmClient llm;

    @Autowired
    AiSettings ai;

    @Autowired
    BusinessClock clock;

    @Autowired
    PlatformTransactionManager transactions;

    @Autowired
    LeakageWeekly weekly;

    @Autowired
    LeakageService leakageService;

    @Autowired
    LeakageRepository leakageRepository;

    @Autowired
    org.springframework.context.ApplicationEventPublisher events;

    @Autowired
    com.rincoltech.bms.core.notifications.Outbox outbox;

    @Autowired
    com.rincoltech.bms.core.tenancy.CurrentTenant currentTenant;

    RecordingLlmClient recording;

    static boolean ready;
    static JsonNode leaky;
    static JsonNode normal;

    @BeforeEach
    void ready() {
        recording = (RecordingLlmClient) llm;
        recording.reset();
        if (ready) {
            return;
        }
        // Once, even when it fails: a second seed would only fail on the first one's rows.
        ready = true;
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        new Shop(LEAKY, today, true).seed();
        new Shop(LEAKY_FRESH, today, true).seed();
        new Shop(NORMAL, today, false).seed();
        leaky = get(LEAKY, "", PROFIT, "*").getBody();
        normal = get(NORMAL, "", PROFIT, "*").getBody();
    }

    /** One caller per business, a staff user of it, so the AI call log names a real person (never sent). */
    static final Map<UUID, RetailTestSupport> CALLERS = new java.util.HashMap<>();

    RetailTestSupport caller(TestDatabase.Fixture t) {
        return CALLERS.computeIfAbsent(t.tenantId(), k -> {
            RetailTestSupport api = new RetailTestSupport(http, t);
            user(t, api.userId(), "Test Owner " + t.slug());
            return api;
        });
    }

    ResponseEntity<JsonNode> get(TestDatabase.Fixture t, String path, String permissions, String branches) {
        RetailTestSupport api = caller(t);
        return api.call(HttpMethod.GET, "/leakage" + path, null, permissions, branches, Map.of());
    }

    static List<String> kinds(JsonNode report) {
        List<String> out = new ArrayList<>();
        report.get("findings").forEach(f -> out.add(f.get("kind").asString()));
        return out;
    }

    static JsonNode finding(JsonNode report, String kind) {
        for (JsonNode f : report.get("findings")) {
            if (f.get("kind").asString().equals(kind)) {
                return f;
            }
        }
        throw new AssertionError("no finding " + kind + " in " + kinds(report));
    }

    void fires(String kind, String... words) {
        JsonNode f = finding(leaky, kind);
        assertThat(f.get("impact_minor").asLong()).isPositive();
        assertThat(f.get("severity").asString()).isIn("high", "medium", "low");
        assertThat(f.get("link").asString()).startsWith("/staff/retail/");
        assertThat(f.get("sentence").asString())
                .contains("UGX")
                .contains(words)
                .doesNotContainPattern("[\\u2013\\u2014]");
        assertThat(kinds(normal)).doesNotContain(kind);
    }

    // ------------------------------------------------------------------------------------------------------------
    // checks

    @Test
    void a01_expenseGrowingFasterThanSales() {
        fires("expense_growth", "Head Office", "Transport");
    }

    @Test
    void a02_expenseFarAboveItsUsualSize() {
        fires("expense_outlier", "Repairs", "UGX 900,000");
    }

    @Test
    void a03_manySmallRepeats() {
        fires("expense_small_repeats", "Airtime", "24 small");
    }

    @Test
    void a04_sellerDiscounts() {
        fires("seller_discounts", SELLER_ONE, "UGX 200,000");
    }

    @Test
    void a05_sellerLateVoids() {
        fires("seller_late_voids", SELLER_ONE, "5 sales");
    }

    @Test
    void a06_sellerReturns() {
        fires("seller_returns", SELLER_ONE, "4 returns");
    }

    @Test
    void a07_sellerMargin() {
        fires("seller_margin", SELLER_ONE, "made a margin of");
    }

    @Test
    void a08_cashShortWithSeveralPeopleAtTheTillNamesTheShopAndNobody() {
        // Days 4 to 44, every fourth: today's is still open.
        fires("cash_short", "Head Office", "on 11 of the 83 banked days", "short by UGX 330,000");
        assertThat(finding(leaky, "cash_short").get("sentence").asString()).doesNotContain("Testseller");
        assertThat(kinds(leaky)).doesNotContain("seller_cash_short");
    }

    @Test
    void a09_damageRising() {
        fires("stock_damaged_rising", "Damaged stock");
    }

    @Test
    void a10_countShortAgainAndAgain() {
        fires("stock_count_short", "Test Product LKCOUNT", "3 counts");
    }

    @Test
    void a11_itemGoesBelowZero() {
        fires("stock_below_zero", "Test Product LKNEG", "3 times");
    }

    @Test
    void a12_creditOverdue() {
        fires("credit_overdue", "UGX 600,000", "more than 30 days");
    }

    @Test
    void a13_creditOverLimit() {
        fires("credit_over_limit", "1 customer owes", "more than their credit limit.");
        assertThat(leaky.toString()).doesNotContain(CUSTOMER);
    }

    @Test
    void a14_creditGrowingFasterThanCollections() {
        fires("credit_outpacing_collections", "UGX 1,000,000");
    }

    @Test
    void a15_soldBelowCostOrMinimumProfit() {
        fires("price_below_floor_sales", "Test Branch Two", "Test Product LKLOW");
    }

    @Test
    void a16_priceNotRaisedAfterCostRise() {
        fires("price_not_raised", "Test Product LKRISE");
    }

    @Test
    void a17_rankedByMoneyAndNothingUnusualOnNormalData() {
        List<Long> impacts = new ArrayList<>();
        leaky.get("findings").forEach(f -> impacts.add(f.get("impact_minor").asLong()));
        assertThat(impacts).isSortedAccordingTo((x, y) -> Long.compare(y, x));
        assertThat(normal.get("findings")).isEmpty();
        assertThat(normal.get("write_up").get("lines")).isEmpty();
        assertThat(leaky.get("write_up").get("source").asString()).isEqualTo("rules");
        assertThat(leaky.get("write_up").get("lines")).hasSize(3);
    }

    // ------------------------------------------------------------------------------------------------- access and
    // scope

    @Test
    void b01_onlyProfitReadersAndTheirShops() {
        assertThat(get(LEAKY, "", "retail.stock.read,retail.sale.read", "*").getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        JsonNode one = get(LEAKY, "", PROFIT, LEAKY.secondBranch().toString()).getBody();
        assertThat(one.get("findings")).isNotEmpty();
        one.get("findings")
                .forEach(f -> assertThat(f.get("branch_id").asString())
                        .isEqualTo(LEAKY.secondBranch().toString()));
    }

    @Test
    void b01b_aCallerWhoSeesOnlyTheirOwnFiguresGetsNoSellerFinding() {
        // Review of a7e10b5, should-fix 3 (ADR-055): profit read without retail.sale.all_sellers names no colleague.
        assertThat(leaky.get("findings").toString()).contains("seller");
        JsonNode own = get(LEAKY, "", OWN_FIGURES, "*").getBody();
        assertThat(own.get("findings")).isNotEmpty();
        own.get("findings").forEach(f -> assertThat(f.get("area").asString()).isNotEqualTo("sellers"));
        assertThat(own.toString())
                .doesNotContain(SELLER_ONE)
                .doesNotContain(SELLER_TWO)
                .doesNotContain(SELLER_THREE);
        JsonNode said = get(LEAKY, "/write-up", OWN_FIGURES, "*").getBody();
        assertThat(said.toString())
                .doesNotContain(SELLER_ONE)
                .doesNotContain(SELLER_TWO)
                .doesNotContain(SELLER_THREE);
    }

    @Test
    void b02_oneBusinessNeverSeesAnothers() {
        assertThat(normal.toString()).doesNotContain(SELLER_ONE + " L").doesNotContain("LKCOUNT");
        // The other business's shop asked for by id reads nothing of it.
        JsonNode asked =
                get(NORMAL, "?branch_id=" + LEAKY.headOffice(), PROFIT, "*").getBody();
        assertThat(asked.get("findings")).isEmpty();
    }

    // -------------------------------------------------------------------------------------------------------- the AI

    @Test
    void c01_offShowsTheRulesWords() {
        JsonNode w = get(LEAKY, "/write-up", PROFIT, "*").getBody();
        assertThat(w.get("source").asString()).isEqualTo("rules");
        assertThat(w.get("status").asString()).isEqualTo("off");
        assertThat(w.get("lines")).hasSize(3);
        assertThat(recording.requests()).isEmpty();
    }

    // FR-RET-137: before the assistant is switched on for this business (c02), Explain this gives the
    // fixed sentences.
    @Test
    void c01b_explainProfitOffGivesTheFixedSentences() {
        JsonNode e = get(LEAKY, explain(27), PROFIT, "*").getBody();
        assertThat(e.get("source").asString()).as(e.toString()).isEqualTo("rules");
        assertThat(e.get("status").asString()).isEqualTo("off");
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        assertThat(e.get("from").asString()).isEqualTo(today.minusDays(27).toString());
        assertThat(e.get("previous_to").asString())
                .isEqualTo(today.minusDays(28).toString());
        assertThat(e.get("previous_from").asString())
                .isEqualTo(today.minusDays(55).toString());
        assertThat(e.get("lines").size()).isBetween(3, 5);
        profitFactOne = e.get("lines").get(0).get("text").asString();
        List<String> kinds = new ArrayList<>();
        e.get("lines").forEach(l -> {
            kinds.add(l.get("kind").asString());
            assertThat(l.get("link").asString()).startsWith("/staff/retail/");
            assertThat(l.get("text").asString()).contains("UGX").doesNotContainPattern("[\\u2013\\u2014]");
        });
        // The planted credit sales of the last 4 weeks show as cash that has not come in.
        assertThat(kinds).startsWith("profit", "sales").contains("credit");
        assertThat(e.toString()).doesNotContain(SELLER_ONE).doesNotContain(CUSTOMER);
        assertThat(recording.requests()).isEmpty();
    }

    /** Which of the top three findings are sent, in order: not the ones about what a few buyers owe (ADR-210). */
    static List<Integer> sent(JsonNode findings) {
        List<Integer> out = new ArrayList<>();
        for (int i = 0; i < Math.min(LeakageService.TOP, findings.size()); i++) {
            if (!List.of("credit_over_limit", "credit_overdue")
                    .contains(findings.get(i).get("kind").asString())) {
                out.add(i);
            }
        }
        assertThat(out).isNotEmpty();
        return out;
    }

    @Test
    void c02_onWritesThroughTheGateWithCodesOnlyAndCounts() {
        assistantOn(LEAKY);
        long before = calls(LEAKY);
        // What the one buyer over the limit or overdue owes is on the card and never sent (ADR-210), so finding 1 of
        // the
        // request is the first of the top three that is not about that debt.
        JsonNode found = get(LEAKY, "", PROFIT, "*").getBody().get("findings");
        int first = sent(found).getFirst();
        String one = "In plain words, finding one again"
                + directionsOf(found.get(first).get("sentence").asString()) + ".";
        recording.thenAnswer(
                new LlmClient.Result("{\"lines\": [{\"finding\": 1, \"text\": \"" + one + "\"}]}", 900, 60, "stop"));
        JsonNode w = get(LEAKY, "/write-up", PROFIT, "*").getBody();
        assertThat(w.get("source").asString()).as(w.toString()).isEqualTo("ai");
        assertThat(w.get("lines")).hasSize(3);
        assertThat(w.get("lines").get(first).get("text").asString()).isEqualTo(one);
        assertThat(w.get("lines").get(0).get("link").asString()).startsWith("/staff/retail/");
        // Counted under the caps, as purpose leakage.
        assertThat(calls(LEAKY)).isEqualTo(before + 1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'leakage'"
                                + " AND input_tokens = 900")
                        .param(LEAKY.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        // What was sent: the fixed instructions first, then codes and figures only.
        assertThat(recording.requests()).hasSize(1);
        LlmClient.Request sent = recording.requests().getFirst();
        assertThat(sent.messages().get(0).role()).isEqualTo("system");
        assertThat(sent.messages().get(0).content()).doesNotContain("UGX 1").doesNotContain("Head Office");
        String all = sent.messages().stream().map(LlmClient.Message::content).reduce("", String::concat);
        assertThat(all)
                .doesNotContain(SELLER_ONE)
                .doesNotContain(SELLER_TWO)
                .doesNotContain(SELLER_THREE)
                .doesNotContain(CUSTOMER)
                .doesNotContain(PHONE)
                .doesNotContain("Head Office")
                .doesNotContain("Test Branch Two")
                .doesNotContain("credit limit")
                .doesNotContain("overdue")
                .contains("UGX")
                .containsPattern("Shop \\d");
        // The same findings are never paid for twice.
        JsonNode again = get(LEAKY, "/write-up", PROFIT, "*").getBody();
        assertThat(again.get("source").asString()).isEqualTo("ai");
        assertThat(calls(LEAKY)).isEqualTo(before + 1);
    }

    @Test
    void c03_nothingFoundAsksNothing() {
        assistantOn(NORMAL);
        // The normal business has no findings: nothing is asked at all.
        JsonNode none = get(NORMAL, "/write-up", PROFIT, "*").getBody();
        assertThat(none.get("lines")).isEmpty();
        assertThat(recording.requests()).isEmpty();
    }

    @Test
    void c03b_anAnswerWithNoLinePassingGivesTheRulesWords() {
        assistantOn(LEAKY);
        // Scoped to the second shop: findings of their own, so the kept answers do not serve it.
        recording.thenAnswer(new LlmClient.Result(
                "{\"lines\": [{\"finding\": 1, \"text\": \"Something cost UGX 123,456,789.\"}]}", 400, 30, "stop"));
        JsonNode w =
                get(LEAKY, "/write-up", PROFIT, LEAKY.secondBranch().toString()).getBody();
        assertThat(w.get("source").asString()).isEqualTo("rules");
        assertThat(w.get("status").asString()).isEqualTo("unavailable");
        assertThat(w.get("lines").toString()).doesNotContain("123,456,789");
        assertThat(recording.requests()).as("refused, and asked once more").hasSize(2);
    }

    @Test
    void c04_aMixedAnswerKeepsTheLineThatPassesAndMapsItBack() {
        assistantOn(LEAKY_FRESH);
        // A business no other test asks about: a scoped caller of LEAKY can send the very text c02 sent, since what a
        // few
        // buyers owe is not sent, and would be served the answer kept then. The second line carries a number that is
        // not in
        // its finding, so it is replaced by the rules' words.
        String scope = LEAKY_FRESH.headOffice().toString();
        JsonNode report = get(LEAKY_FRESH, "", PROFIT, scope).getBody();
        List<Integer> sent = sent(report.get("findings"));
        assertThat(sent).hasSizeGreaterThan(1);
        String directions = directionsOf(
                report.get("findings").get(sent.get(0)).get("sentence").asString());
        recording.thenAnswer(new LlmClient.Result(
                "{\"lines\": [{\"finding\": 1, \"text\": \"At Shop 1 there is something to look at" + directions
                        + ".\"}, {\"finding\": 2, \"text\": \"Shop 1 lost UGX 123,456,789.\"}]}",
                500,
                40,
                "stop"));
        JsonNode w = get(LEAKY_FRESH, "/write-up", PROFIT, scope).getBody();
        assertThat(w.get("source").asString()).as(w.toString()).isEqualTo("ai");
        assertThat(w.get("lines").get(sent.get(0)).get("text").asString())
                .isEqualTo("At Head Office there is something to look at" + directions + ".");
        assertThat(w.get("lines").get(sent.get(1)).get("text").asString())
                .isEqualTo(
                        report.get("findings").get(sent.get(1)).get("sentence").asString());
        assertThat(w.toString()).doesNotContain("123,456,789");
        assertThat(recording.requests()).hasSize(1);
    }

    // ------------------------------------------------------------------------------------------------ the weekly note

    void eveningOn(TestDatabase.Fixture t) {
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_settings (id, tenant_id, enabled, phones) VALUES (?, ?,"
                        + " true, ?::text[]) ON CONFLICT (tenant_id) DO UPDATE SET enabled = true, phones"
                        + " = EXCLUDED.phones")
                .params(UUID.randomUUID(), t.tenantId(), "{" + PHONE + "}")
                .update();
    }

    long weeklyWhatsApps(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp' AND"
                        + " template_key = 'retail.leakage_weekly'")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    @Test
    void d00_aBusinessTheOperatorTookOffTheEveningListGetsNoWhatsApp() {
        // Review of 7c53f28, must-fix 2: the owner's evening switch is on and there are findings, but the operator's
        // list (here set to the kill word "off") does not name the business, so the Sunday text is not sent.
        eveningOn(LEAKY);
        LeakageWeekly offList =
                new LeakageWeekly(leakageService, leakageRepository, events, outbox, currentTenant, clock, "off");
        TransactionTemplate tx = new TransactionTemplate(transactions);
        int found = TenantContext.callAs(LEAKY.tenantId(), () -> tx.execute(s -> offList.send()));
        assertThat(found).isPositive();
        assertThat(weeklyWhatsApps(LEAKY)).isZero();
        assertThat(LeakageWeekly.tenants("off")).isEmpty();
        assertThat(LeakageWeekly.tenants(" " + LEAKY.tenantId() + ", typo")).containsExactly(LEAKY.tenantId());
    }

    @Test
    void d01_weeklyNoteToTheEveningNumbersOnceAWeekWithNoPersonNamed() {
        eveningOn(LEAKY);
        assertThat(sendFor(LEAKY)).isPositive();
        assertThat(sendFor(LEAKY)).isPositive();
        List<String> texts = TestDatabase.owner()
                .sql("SELECT params->>'text' FROM notification_outbox WHERE tenant_id = ? AND channel ="
                        + " 'whatsapp' AND template_key = 'retail.leakage_weekly'")
                .param(LEAKY.tenantId())
                .query(String.class)
                .list();
        assertThat(texts).hasSize(1);
        assertThat(texts.getFirst())
                .contains("Where money is leaking")
                .contains("UGX")
                .doesNotContain(SELLER_ONE)
                .doesNotContain(CUSTOMER);
        // A business with nothing to report gets nothing.
        assertThat(sendFor(NORMAL)).isZero();
    }

    // ------------------------------------------------------------------------------------------------- Explain this
    // FR-RET-137 and FR-AIA-14: the profit explainer.

    /** The explain route for the last {@code daysAgo + 1} days to today. */
    String explain(int daysAgo) {
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        return "/explain-profit?from=" + today.minusDays(daysAgo) + "&to=" + today;
    }

    long explainCalls(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'profit_explain'")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    @Test
    void e01_explainProfitOnWritesThroughTheGateAsProfitExplainAndKeepsTheAnswer() {
        assistantOn(LEAKY);
        long before = explainCalls(LEAKY);
        String moved = "Profit from sales moved this period" + directionsOf(profitFactOne) + "; see the figures.";
        recording.thenAnswer(
                new LlmClient.Result("{\"lines\": [{\"fact\": 1, \"text\": \"" + moved + "\"}]}", 700, 50, "stop"));
        JsonNode e = get(LEAKY, explain(27), PROFIT, "*").getBody();
        assertThat(e.get("source").asString()).as(e.toString()).isEqualTo("ai");
        assertThat(e.get("lines").get(0).get("text").asString()).isEqualTo(moved);
        assertThat(e.get("lines").get(0).get("link").asString()).isEqualTo("/staff/retail/profit");
        // The lines the model did not write keep the fixed sentences.
        assertThat(e.get("lines").get(1).get("text").asString()).startsWith("Sales were UGX");
        // Counted under the caps, as purpose profit_explain.
        assertThat(explainCalls(LEAKY)).isEqualTo(before + 1);
        // What was sent: the fixed instructions first, then business totals, dates and categories only.
        assertThat(recording.requests()).hasSize(1);
        LlmClient.Request sent = recording.requests().getFirst();
        assertThat(sent.messages().get(0).role()).isEqualTo("system");
        assertThat(sent.messages().get(0).content()).isEqualTo(ProfitExplainer.INSTRUCTIONS);
        String all = sent.messages().stream().map(LlmClient.Message::content).reduce("", String::concat);
        assertThat(all)
                .doesNotContain(SELLER_ONE)
                .doesNotContain(SELLER_TWO)
                .doesNotContain(SELLER_THREE)
                .doesNotContain(CUSTOMER)
                .doesNotContain(PHONE)
                .doesNotContain("Head Office")
                .doesNotContain("Test Branch Two")
                .contains("UGX");
        // The same period with the same figures is never paid for twice.
        JsonNode again = get(LEAKY, explain(27), PROFIT, "*").getBody();
        assertThat(again.get("source").asString()).isEqualTo("ai");
        assertThat(explainCalls(LEAKY)).isEqualTo(before + 1);
        assertThat(recording.requests()).hasSize(1);
    }

    @Test
    void e02_aLineWithANumberNotInItsFactFallsBackToTheFixedSentences() {
        assistantOn(LEAKY);
        long before = explainCalls(LEAKY);
        recording.thenAnswer(new LlmClient.Result(
                "{\"lines\": [{\"fact\": 1, \"text\": \"Profit was UGX 987,654,321.\"}]}", 600, 30, "stop"));
        // Another period: other figures, so the kept answer does not serve it.
        JsonNode e = get(LEAKY, explain(13), PROFIT, "*").getBody();
        assertThat(e.get("source").asString()).as(e.toString()).isEqualTo("rules");
        assertThat(e.get("status").asString()).isEqualTo("unavailable");
        assertThat(e.toString()).doesNotContain("987,654,321");
        assertThat(e.get("lines").get(0).get("text").asString()).startsWith("Profit from sales was");
        // A refused answer was still paid for, so it still counts, and so does the second try.
        assertThat(explainCalls(LEAKY)).isEqualTo(before + 2);
    }

    @Test
    void e03_explainProfitIsForProfitReadersWithAValidPeriod() {
        assertThat(get(LEAKY, explain(27), "retail.stock.read,retail.sale.read", "*")
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        String backwards = "/explain-profit?from=" + today + "&to=" + today.minusDays(1);
        assertThat(get(LEAKY, backwards, PROFIT, "*").getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        String tooLong = "/explain-profit?from=" + today.minusDays(400) + "&to=" + today;
        assertThat(get(LEAKY, tooLong, PROFIT, "*").getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        // A period that ends after today (a phone ahead of the business clock near midnight) is read to today, so real
        // days are never set against empty ones and the card does not fail.
        String future = "/explain-profit?from=" + today.minusDays(27) + "&to=" + today.plusDays(1);
        ResponseEntity<JsonNode> ahead = get(LEAKY, future, PROFIT, "*");
        assertThat(ahead.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ahead.getBody().get("to").asString()).isEqualTo(today.toString());
    }

    @Test
    void e04_oneBusinessNeverExplainsAnothersShop() {
        // The other business's shop asked for by id: nothing of it is read, so there is nothing to
        // explain.
        JsonNode e = get(NORMAL, explain(27) + "&branch_id=" + LEAKY.headOffice(), PROFIT, "*")
                .getBody();
        assertThat(e.get("lines")).hasSize(1);
        assertThat(e.get("lines").get(0).get("text").asString()).contains("no profit to explain yet");
    }

    /**
     * The directions of a fixed sentence (a loss, up, down) as words a fake answer carries, so the answer keeps its
     * source's directions as the check asks (review of 7c53f28, must-fix 1): "" or " (loss, down)".
     */
    static String directionsOf(String sentence) {
        List<String> d = LeakageWriter.directions(sentence);
        return d.isEmpty() ? "" : " (" + String.join(", ", d) + ")";
    }

    /** Explain this's first fixed sentence, as c01b read it before the assistant was on. */
    static String profitFactOne;

    int sendFor(TestDatabase.Fixture t) {
        TransactionTemplate tx = new TransactionTemplate(transactions);
        return TenantContext.callAs(t.tenantId(), () -> tx.execute(s -> weekly.send()));
    }

    long calls(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'leakage'")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    void assistantOn(TestDatabase.Fixture t) {
        UUID admin = UUID.randomUUID();
        user(t, admin, "Test Admin " + admin.toString().substring(0, 6));
        CurrentPrincipal.set(Principal.uniform(admin, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            if (TenantContext.callAs(t.tenantId(), () -> ai.status().enabled())) {
                return;
            }
            int version = TenantContext.callAs(t.tenantId(), () -> ai.status().version());
            TenantContext.callAs(t.tenantId(), () -> ai.enable("ack-v1", version));
        } finally {
            CurrentPrincipal.clear();
        }
    }

    static void user(TestDatabase.Fixture t, UUID id, String name) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', ?, ?, 'active') ON CONFLICT DO NOTHING")
                .params(id, t.tenantId(), name, "staff-" + id + "@example.test")
                .update();
    }

    // ----------------------------------------------------------------------------------------------------------- seed

    /**
     * Twelve weeks of a shop at Head Office: three sellers, two sales each a day at UGX 100,000 with cost 70,000 (seller
     * one on even days only), the cash banked as expected, weekly expenses and a little damage. With {@code leaky}, the
     * last 4 weeks also get every pattern.
     */
    final class Shop {

        final TestDatabase.Fixture t;
        final LocalDate today;
        final boolean leaky;
        final JdbcClient db = TestDatabase.owner();
        final AtomicInteger no = new AtomicInteger();
        final String suffix;
        final UUID s1 = UUID.randomUUID();
        final UUID s2 = UUID.randomUUID();
        final UUID s3 = UUID.randomUUID();
        final RetailTestSupport api;

        Shop(TestDatabase.Fixture t, LocalDate today, boolean leaky) {
            this.t = t;
            this.today = today;
            this.leaky = leaky;
            this.suffix = leaky ? " L" : " N";
            this.api = caller(t);
        }

        LocalDate day(int daysAgo) {
            return today.minusDays(daysAgo);
        }

        Timestamp at(LocalDate d, int hour) {
            return Timestamp.from(ZonedDateTime.of(d.atTime(hour, 0), BusinessClock.DEFAULT_ZONE)
                    .toInstant());
        }

        void seed() {
            user(t, s1, SELLER_ONE + suffix);
            user(t, s2, SELLER_TWO + suffix);
            user(t, s3, SELLER_THREE + suffix);
            UUID transport = expenseCategory("Transport");
            UUID repairs = expenseCategory("Repairs");
            UUID airtime = expenseCategory("Airtime");
            for (int ago = 83; ago >= 0; ago--) {
                LocalDate d = day(ago);
                boolean recent = ago <= 27;
                for (UUID s : List.of(s2, s3)) {
                    for (int k = 0; k < 2; k++) {
                        sale(t.headOffice(), s, d, 100_000, 70_000);
                    }
                }
                if (ago % 2 == 0) {
                    for (int k = 0; k < 2; k++) {
                        long cost = leaky && recent ? 90_000 : 70_000;
                        sale(t.headOffice(), s1, d, 100_000, cost);
                    }
                }
                if (ago % 7 == 0) {
                    expense(t.headOffice(), transport, "Transport", d, leaky && recent ? 150_000 : 50_000);
                    expense(t.headOffice(), airtime, "Airtime", d, 10_000);
                    usage(t.headOffice(), "damaged", d, leaky && recent ? 60_000 : 10_000);
                }
                if (ago % 14 == 0 && !recent) {
                    expense(t.headOffice(), repairs, "Repairs", d, 100_000);
                }
                if (ago % 9 == 0 && !recent) {
                    expense(t.headOffice(), repairs, "Repairs", d, 100_000);
                }
            }
            if (!leaky) {
                bankings();
                return;
            }
            // Paid from the bank: the drawer never held so much in a day.
            expense(t.headOffice(), repairs, "Repairs", day(5), 900_000, "bank");
            for (int i = 0; i < 20; i++) {
                expense(t.headOffice(), airtime, "Airtime", day(i), 8_000);
            }
            // Seller one: discounts on 10 recent sales, 5 late voids, 4 returns.
            for (int i = 0; i < 10; i++) {
                UUID sale = saleId(t.headOffice(), s1, day(2 * i), 100_000, 70_000, null);
                db.sql("""
                    INSERT INTO retail_sale_lines (id, tenant_id, sale_id, line_no, product_id, qty, unit_price_minor,
                        unit_cost_minor, line_total_minor, line_cost_minor, price_source, resolved_unit_price_minor,
                        price_override_reason)
                    VALUES (gen_random_uuid(), ?, ?, 1, ?, 1, 100000, 70000, 100000, 70000, 'override', 120000,
                        'Test reason')
                    """)
                        .params(t.tenantId(), sale, product("LKDISC", 70_000, 120_000))
                        .update();
            }
            for (int i = 0; i < 5; i++) {
                saleId(t.headOffice(), s1, day(2 * i + 1), 100_000, 70_000, 120);
            }
            for (int i = 0; i < 4; i++) {
                UUID sale = saleId(t.headOffice(), s1, day(2 * i + 2), 100_000, 70_000, null);
                db.sql("""
                    INSERT INTO retail_sale_returns (id, tenant_id, credit_note_no, branch_seq, sale_id, branch_id,
                        returned_on, currency, refund_branch_id, total_minor, cost_minor, refund_minor,
                        refund_method, refund_choice, created_by)
                    VALUES (gen_random_uuid(), ?, ?, ?, ?, ?, ?, 'UGX', ?, 50000, 35000, 50000, 'cash', 'cash', ?)
                    """)
                        .params(
                                t.tenantId(),
                                "CNLK" + i,
                                i + 1,
                                sale,
                                t.headOffice(),
                                Date.valueOf(day(2 * i + 1)),
                                t.headOffice(),
                                s1)
                        .update();
                till.merge(day(2 * i + 1), -50_000L, Long::sum);
            }
            // An item counted short in 3 counts; another that went below zero 3 times.
            UUID counted = product("LKCOUNT", 4_000, 6_000);
            for (int i = 0; i < 3; i++) {
                UUID take = UUID.randomUUID();
                db.sql("""
                    INSERT INTO retail_stocktakes (id, tenant_id, branch_id, status, created_by, committed_by,
                        committed_at)
                    VALUES (?, ?, ?, 'committed', ?, ?, ?)
                    """)
                        .params(take, t.tenantId(), t.headOffice(), s2, s2, at(day(10 + 20 * i), 18))
                        .update();
                db.sql("""
                    INSERT INTO retail_stocktake_lines (id, tenant_id, stocktake_id, product_id, counted_qty,
                        expected_qty, committed_variance_qty, unit_cost_minor)
                    VALUES (gen_random_uuid(), ?, ?, ?, 15, 20, -5, 4000)
                    """).params(t.tenantId(), take, counted).update();
            }
            UUID negative = product("LKNEG", 2_000, 3_000);
            int[] moves = {3, -5, 6, -5, 6, -8, 4};
            for (int i = 0; i < moves.length; i++) {
                db.sql("""
                    INSERT INTO retail_stock_movements (id, tenant_id, occurred_at, business_date, branch_id,
                        product_id, kind, qty, unit_cost_minor, source_type)
                    VALUES (gen_random_uuid(), ?, ?, ?, ?, ?, ?, ?, 2000, 'test.seed')
                    """)
                        .params(
                                t.tenantId(),
                                at(day(60 - 8 * i), 12),
                                Date.valueOf(day(60 - 8 * i)),
                                t.headOffice(),
                                negative,
                                moves[i] > 0 ? "purchase" : "sale",
                                moves[i])
                        .update();
            }
            db.sql("""
                INSERT INTO retail_stock_balances (tenant_id, branch_id, product_id, qty) VALUES (?, ?, ?, 1)
                ON CONFLICT (tenant_id, branch_id, product_id) DO UPDATE SET qty = 1
                """).params(t.tenantId(), t.headOffice(), negative).update();
            // Credit: a buyer with a limit of 100,000 who owes 1,600,000; 600,000 of it overdue more than
            // 30 days.
            UUID buyer = UUID.randomUUID();
            db.sql("INSERT INTO retail_customers (id, tenant_id, name, contact, credit_limit_minor)"
                            + " VALUES (?, ?, ?, ?, 100000)")
                    .params(buyer, t.tenantId(), CUSTOMER, PHONE)
                    .update();
            for (int i = 0; i < 2; i++) {
                credit(buyer, day(60), day(45), 300_000);
            }
            for (int i = 0; i < 4; i++) {
                credit(buyer, day(10), today.plusDays(20), 250_000);
            }
            // Test Branch Two: an item sold below cost; an item whose cost went up and still sells at the
            // old price.
            UUID low = product("LKLOW", 6_000, 7_000);
            UUID rise = product("LKRISE", 8_000, 9_000);
            for (int i = 0; i < 3; i++) {
                line(saleId(t.secondBranch(), s3, day(3 + i), 50_000, 60_000, null), low, 10, 50_000, 60_000);
                line(saleId(t.secondBranch(), s3, day(4 + i), 90_000, 80_000, null), rise, 10, 90_000, 80_000);
            }
            db.sql("UPDATE retail_products SET cost_minor = 12000 WHERE tenant_id = ? AND id = ?")
                    .params(t.tenantId(), rise)
                    .update();
            bankings();
        }

        /** Head Office's cash of each day: sales, less refunds and the expenses paid from the drawer, as the cash book has it. */
        final Map<LocalDate, Long> till = new java.util.TreeMap<>();

        /** Each day's cash is banked whole; in the leaky shop it is short on 12 of seller one's days, 7 of them recent. */
        void bankings() {
            till.forEach((d, cash) -> {
                long ago = java.time.temporal.ChronoUnit.DAYS.between(d, today);
                banking(t.headOffice(), d, cash, leaky && ago <= 46 && ago % 4 == 0 ? cash - 30_000 : cash);
            });
        }

        UUID product(String code, long cost, long sell) {
            UUID existing = db.sql("SELECT id FROM retail_products WHERE tenant_id = ? AND code = ?")
                    .params(t.tenantId(), code)
                    .query(UUID.class)
                    .optional()
                    .orElse(null);
            return existing != null ? existing : api.product(code, cost, sell);
        }

        long sale(UUID branch, UUID seller, LocalDate d, long total, long cost) {
            line(saleId(branch, seller, d, total, cost, null), goods(), 1, total, cost);
            return total;
        }

        UUID saleId(UUID branch, UUID seller, LocalDate d, long total, long cost, Integer voidAfterMinutes) {
            UUID id = UUID.randomUUID();
            Timestamp created = at(d, 10);
            Timestamp voided = voidAfterMinutes == null
                    ? null
                    : Timestamp.from(created.toInstant().plusSeconds(60L * voidAfterMinutes));
            db.sql("""
                INSERT INTO retail_sales (id, tenant_id, branch_id, sale_no, sale_date, payment_method, currency,
                    total_minor, cost_total_minor, paid_minor, status, created_by, created_at, voided_at, voided_by,
                    void_reason)
                VALUES (?, ?, ?, ?, ?, 'cash', 'UGX', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """)
                    .params(
                            id,
                            t.tenantId(),
                            branch,
                            "LK" + no.incrementAndGet(),
                            Date.valueOf(d),
                            total,
                            cost,
                            total,
                            voided == null ? "completed" : "voided",
                            seller,
                            created,
                            voided,
                            voided == null ? null : seller,
                            voided == null ? null : "Test reason")
                    .update();
            if (voided == null && branch.equals(t.headOffice())) {
                till.merge(d, total, Long::sum);
            }
            return id;
        }

        void line(UUID sale, UUID product, int qty, long total, long cost) {
            db.sql("""
                INSERT INTO retail_sale_lines (id, tenant_id, sale_id, line_no, product_id, qty, unit_price_minor,
                    unit_cost_minor, line_total_minor, line_cost_minor)
                VALUES (gen_random_uuid(), ?, ?, 1, ?, ?, ?, ?, ?, ?)
                """)
                    .params(t.tenantId(), sale, product, qty, total / qty, cost / qty, total, cost)
                    .update();
        }

        /** What an ordinary sale sold: the sales analysis counts lines, never a sale's header. */
        UUID goods() {
            if (goods == null) {
                goods = product("LKGOODS", 70_000, 100_000);
            }
            return goods;
        }

        UUID goods;

        void credit(UUID buyer, LocalDate d, LocalDate due, long total) {
            UUID id = UUID.randomUUID();
            db.sql("""
                INSERT INTO retail_sales (id, tenant_id, branch_id, sale_no, sale_date, payment_method, customer_id,
                    due_date, currency, total_minor, cost_total_minor, paid_minor, status, created_by, created_at)
                VALUES (?, ?, ?, ?, ?, 'credit', ?, ?, 'UGX', ?, ?, 0, 'completed', ?, ?)
                """)
                    .params(
                            id,
                            t.tenantId(),
                            t.headOffice(),
                            "LK" + no.incrementAndGet(),
                            Date.valueOf(d),
                            buyer,
                            Date.valueOf(due),
                            total,
                            total * 7 / 10,
                            s2,
                            at(d, 11))
                    .update();
            line(id, goods(), 1, total, total * 7 / 10);
        }

        void banking(UUID branch, LocalDate d, long expected, long banked) {
            db.sql("""
                INSERT INTO retail_cash_bankings (id, tenant_id, branch_id, business_date, amount_minor, currency,
                    expected_minor, banked_at, recorded_by)
                VALUES (gen_random_uuid(), ?, ?, ?, ?, 'UGX', ?, ?, ?)
                """)
                    .params(t.tenantId(), branch, Date.valueOf(d), banked, expected, at(d, 19), s2)
                    .update();
        }

        UUID expenseCategory(String name) {
            UUID category = UUID.randomUUID();
            db.sql("INSERT INTO retail_expense_categories (id, tenant_id, name) VALUES (?, ?, ?)")
                    .params(category, t.tenantId(), name)
                    .update();
            db.sql("INSERT INTO retail_expense_items (id, tenant_id, category_id, name) VALUES (?, ?," + " ?, ?)")
                    .params(UUID.randomUUID(), t.tenantId(), category, name)
                    .update();
            return category;
        }

        void expense(UUID branch, UUID category, String name, LocalDate d, long amount) {
            expense(branch, category, name, d, amount, "cash");
            till.merge(d, -amount, Long::sum);
        }

        void expense(UUID branch, UUID category, String name, LocalDate d, long amount, String paidFrom) {
            db.sql("""
                INSERT INTO retail_expenses (id, tenant_id, branch_id, business_date, category_id, item_id,
                    category_name, item_name, amount_minor, currency, occurred_at, recorded_by, paid_from)
                VALUES (gen_random_uuid(), ?, ?, ?, ?,
                    (SELECT id FROM retail_expense_items WHERE tenant_id = ? AND category_id = ?), ?, ?, ?, 'UGX', ?, ?,
                    ?)
                """)
                    .params(
                            t.tenantId(),
                            branch,
                            Date.valueOf(d),
                            category,
                            t.tenantId(),
                            category,
                            name,
                            name,
                            amount,
                            at(d, 9),
                            s2,
                            paidFrom)
                    .update();
        }

        void usage(UUID branch, String kind, LocalDate d, long cost) {
            db.sql("""
                INSERT INTO retail_usage_reports (id, tenant_id, branch_id, kind, reason, occurred_on, currency,
                    cost_total_minor, created_by)
                VALUES (gen_random_uuid(), ?, ?, ?, 'Test reason', ?, 'UGX', ?, ?)
                """)
                    .params(t.tenantId(), branch, kind, Date.valueOf(d), cost, s2)
                    .update();
        }
    }
}
