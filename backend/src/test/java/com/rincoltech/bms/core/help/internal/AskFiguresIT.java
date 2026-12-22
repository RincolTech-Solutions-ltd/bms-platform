package com.rincoltech.bms.core.help.internal;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Questions about your own figures over HTTP on a real database (FR-AIA-11, issue #1148, ADR-176): {@code POST
 * /api/v1/retail/reports/ask} and {@code POST /api/v1/lending/advisor/questions}. Each route refuses a caller without its
 * permission before anything is read or sent; a question holding a word that may be a name is answered {@code not_sent}
 * with nothing sent and nothing charged; one answered question runs end to end with a stub provider, through the AI
 * assistant's gate and caps (an {@code ai_calls} row) and with no surrounding transaction (the gateway refuses one); and one
 * business never sees another's shops, branches or figures, nor are its place names offered to the model. Lives beside the
 * Ask BMS chain so it can put a recording stub in place of the providers: nothing here can reach a network. Fabricated
 * data only.
 */
@Import(AskFiguresIT.Fakes.class)
// A context of its own (the fakes and the allow-list): keep its pool small, as every cached context holds one open.
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=3",
            "bms.ai.provider=recording",
            "bms.ai.model=test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=100000",
            "bms.ai.tenant-daily-cost-micro=10000000"
        })
class AskFiguresIT extends IntegrationTest {

    static final RecordingLlmClient GEMINI = new RecordingLlmClient("gemini-test-model");

    /** Businesses on the AI assistant's platform allow-list, as BMS_AI_ENABLED_TENANTS would name them. */
    static final List<TestDatabase.Fixture> SHOPS = new ArrayList<>();

    static final List<TestDatabase.Fixture> LENDERS = new ArrayList<>();
    static final AtomicInteger NEXT_SHOP = new AtomicInteger();
    static final AtomicInteger NEXT_LENDER = new AtomicInteger();

    static {
        for (int i = 0; i < 12; i++) {
            SHOPS.add(TestDatabase.tenant("ask-shop", false, true));
            LENDERS.add(TestDatabase.tenant("ask-lend", true));
        }
    }

    @DynamicPropertySource
    static void allowList(DynamicPropertyRegistry registry) {
        List<TestDatabase.Fixture> all = new ArrayList<>(SHOPS);
        all.addAll(LENDERS);
        registry.add(
                "bms.ai.enabled-tenants",
                () -> String.join(
                        ",", all.stream().map(t -> t.tenantId().toString()).toList()));
    }

    @TestConfiguration
    static class Fakes {

        @Bean
        @Primary
        AskProviders figureProviders() {
            AskProperties.Provider free = new AskProperties.Provider(null, null, null, null, null, null);
            return new AskProviders(List.of(new AskProviders.Provider("gemini", GEMINI, free)));
        }
    }

    static final String RETAIL_ASK = "/reports/ask";
    static final String LENDING_ASK = "/api/v1/lending/advisor/questions";
    static final String LENDER = "lending.advisor.use,lending.insights.read";

    @Autowired
    TestRestTemplate http;

    @Autowired
    AiSettings ai;

    @BeforeEach
    void setUp() {
        GEMINI.reset();
    }

    @AfterEach
    void tearDown() {
        CurrentPrincipal.clear();
    }

    // ---- helpers ------------------------------------------------------------------------------------

    /** A fabricated staff user of the business, as the hourly ticket and the call log need one. */
    static void user(TestDatabase.Fixture t, UUID id) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status) VALUES (?, ?, 'staff',"
                        + " 'Test Staff 01', ?, 'active')")
                .params(id, t.tenantId(), "staff-" + id + "@example.test")
                .update();
    }

    /** Switches the AI assistant on for the business and acknowledges it, as its administrator would. */
    void assistantOn(TestDatabase.Fixture t) {
        UUID admin = UUID.randomUUID();
        user(t, admin);
        CurrentPrincipal.set(Principal.uniform(admin, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            int version = TenantContext.callAs(t.tenantId(), () -> ai.status().version());
            TenantContext.callAs(t.tenantId(), () -> ai.enable("ack-v1", version));
        } finally {
            CurrentPrincipal.clear();
        }
    }

    /** A shop business and the retail API as its owner. */
    record Shop(TestDatabase.Fixture t, RetailTestSupport api) {

        ResponseEntity<JsonNode> ask(String permissions, String question) {
            return api.call(HttpMethod.POST, RETAIL_ASK, Map.of("question", question), permissions, "*", Map.of());
        }
    }

    /** The next shop business with the assistant on, the asker a user of it. */
    Shop shop() {
        TestDatabase.Fixture t = SHOPS.get(NEXT_SHOP.getAndIncrement());
        assistantOn(t);
        RetailTestSupport api = new RetailTestSupport(http, t);
        user(t, api.userId());
        return new Shop(t, api);
    }

    ResponseEntity<JsonNode> askLender(TestDatabase.Fixture t, UUID asker, String permissions, String question) {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        h.add("X-Dev-User-Id", asker.toString());
        h.add("X-Dev-Permissions", permissions);
        h.add("X-Dev-Branch-Ids", "*");
        return http.exchange(
                LENDING_ASK, HttpMethod.POST, new HttpEntity<>(Map.of("question", question), h), JsonNode.class);
    }

    static JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static void modelPicks(String json) {
        GEMINI.thenAnswer(new LlmClient.Result(json, 120, 20, "stop"));
    }

    static String userPrompt(int i) {
        return GEMINI.requests().get(i).messages().get(1).content();
    }

    static long figureCalls(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = ?")
                .params(t.tenantId(), FigureQuestionsService.PURPOSE)
                .query(Long.class)
                .single();
    }

    static void rename(UUID branch, String name) {
        TestDatabase.owner()
                .sql("UPDATE branches SET name = ? WHERE id = ?")
                .params(name, branch)
                .update();
    }

    // ---- POST /api/v1/retail/reports/ask --------------------------------------------------------------

    @Test
    void frAia11_theShopsRouteRefusesACallerWithoutSalesReadBeforeAnythingIsSent() {
        Shop shop = shop();

        ResponseEntity<JsonNode> refused = shop.ask("retail.stock.read", "how much did we sell today?");

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(GEMINI.requests()).isEmpty();
        assertThat(figureCalls(shop.t())).isZero();
    }

    @Test
    void frAia11_aShopQuestionHoldingAPossibleNameIsNotSentAndNotCharged() {
        Shop shop = shop();

        ResponseEntity<JsonNode> r = shop.ask(ADMIN, "how much does brontu owe at the shop?");
        JsonNode a = ok(r);

        assertThat(a.get("source").asString()).isEqualTo("unanswered");
        assertThat(a.get("reason").asString()).isEqualTo("not_sent");
        assertThat(a.get("link").get("to").asString()).isEqualTo("/staff/retail");
        assertThat(r.getHeaders().getCacheControl()).contains("no-store");
        assertThat(GEMINI.requests()).isEmpty();
        assertThat(figureCalls(shop.t())).isZero();
    }

    @Test
    void frAia11_aShopQuestionIsAnsweredFromItsOwnBusinessOnlyAndChargedToTheAssistantsCaps() {
        Shop a = shop();
        Shop b = shop();
        // Business B: a shop named after a person, and one sale of 2 at 2,500 there today.
        rename(b.t().headOffice(), "Brontu Fancy Store");
        UUID product = b.api().product("ASK-B1", 1_000, 2_500);
        b.api().stockUp(b.t().headOffice(), product, "10");
        ResponseEntity<JsonNode> sale = b.api().sell(b.t().headOffice(), "cash", product, "2");
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.CREATED);

        // B's owner asks by the shop's name: the model gets its code only, and the figure is B's sale.
        modelPicks("{\"tool\":\"sales\",\"place\":\"S1\",\"period\":\"today\"}");
        JsonNode answered = ok(b.ask(ADMIN, "How much did Brontu Fancy Store sell today?"));
        assertThat(answered.get("source").asString()).isEqualTo("figure");
        assertThat(answered.get("answer").asString()).isEqualTo("Brontu Fancy Store sold UGX 5,000 today (1 sale).");
        assertThat(answered.get("link").get("to").asString()).isEqualTo("/staff/retail/sales-analysis");
        assertThat(userPrompt(0))
                .startsWith("PLACES: S1, S2")
                .endsWith("QUESTION: how much did S1 sell today")
                .doesNotContain("Brontu")
                .doesNotContain("5,000");
        assertThat(figureCalls(b.t())).isEqualTo(1);

        // A's owner names B's shop: it is not one of A's places, so nothing is sent and nothing is charged.
        JsonNode foreign = ok(a.ask(ADMIN, "How much did Brontu Fancy Store sell today?"));
        assertThat(foreign.get("reason").asString()).isEqualTo("not_sent");
        assertThat(GEMINI.requests()).hasSize(1);
        assertThat(figureCalls(a.t())).isZero();

        // A's owner asks about every shop: A's own figure, never B's sale, and A's two shops offered by code alone.
        modelPicks("{\"tool\":\"sales\",\"place\":\"none\",\"period\":\"today\"}");
        JsonNode own = ok(a.ask(ADMIN, "how much did all the shops sell today?"));
        assertThat(own.get("answer").asString()).isEqualTo("All your shops sold UGX 0 today (0 sales).");
        assertThat(userPrompt(1)).startsWith("PLACES: S1, S2\n").doesNotContain("Head Office");
        assertThat(figureCalls(a.t())).isEqualTo(1);
    }

    // ---- POST /api/v1/lending/advisor/questions -------------------------------------------------------

    @Test
    void frAia11_theLendersRouteRefusesACallerWithoutTheAdvisorBeforeAnythingIsSent() {
        TestDatabase.Fixture t = LENDERS.get(NEXT_LENDER.getAndIncrement());
        assistantOn(t);
        UUID asker = UUID.randomUUID();
        user(t, asker);

        ResponseEntity<JsonNode> refused = askLender(t, asker, "lending.insights.read", "what is outstanding?");

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(GEMINI.requests()).isEmpty();
        assertThat(figureCalls(t)).isZero();
    }

    @Test
    void frAia11_aLoanQuestionHoldingABorrowersNameIsNotSentAndNotCharged() {
        TestDatabase.Fixture t = LENDERS.get(NEXT_LENDER.getAndIncrement());
        assistantOn(t);
        UUID asker = UUID.randomUUID();
        user(t, asker);

        ResponseEntity<JsonNode> r = askLender(t, asker, LENDER, "how much does okwerra owe at head office?");
        JsonNode a = ok(r);

        assertThat(a.get("source").asString()).isEqualTo("unanswered");
        assertThat(a.get("reason").asString()).isEqualTo("not_sent");
        assertThat(a.get("answer").asString())
                .contains("\"okwerra\"")
                .contains("it may be a name")
                .contains("then ask again");
        assertThat(a.get("link").get("to").asString()).isEqualTo("/staff/insights");
        assertThat(r.getHeaders().getCacheControl()).contains("no-store");
        assertThat(GEMINI.requests()).isEmpty();
        assertThat(figureCalls(t)).isZero();
    }

    @Test
    void frAia11_aLoanQuestionIsAnsweredFromTheInsightsFiguresOfItsOwnBusinessOnly() {
        TestDatabase.Fixture a = LENDERS.get(NEXT_LENDER.getAndIncrement());
        assistantOn(a);
        UUID asker = UUID.randomUUID();
        user(a, asker);
        TestDatabase.Fixture b = LENDERS.get(NEXT_LENDER.getAndIncrement());
        rename(b.headOffice(), "Quorrin Lending Branch");

        // B's branch name is not one of A's places: nothing leaves.
        JsonNode foreign = ok(askLender(a, asker, LENDER, "what is outstanding at Quorrin Lending Branch?"));
        assertThat(foreign.get("reason").asString()).isEqualTo("not_sent");
        assertThat(GEMINI.requests()).isEmpty();

        // The asker does not hold lending.insights.all_officers, so the answer says it counts their own loans only.
        // A's own branch by name: the model gets its code, the application writes the figure.
        modelPicks("{\"tool\":\"outstanding\",\"place\":\"B1\",\"period\":\"none\"}");
        JsonNode answered = ok(askLender(a, asker, LENDER, "what is outstanding at Head Office?"));
        assertThat(answered.get("source").asString()).isEqualTo("figure");
        assertThat(answered.get("answer").asString())
                .isEqualTo(
                        "Principal outstanding at Head Office is UGX 0 on 0 loans. This counts only the loans you are"
                                + " the officer for. To see this in Insights, choose Head Office at the top of the page.");
        assertThat(answered.get("link").get("to").asString()).isEqualTo("/staff/insights");
        assertThat(userPrompt(0))
                .startsWith("PLACES: B1, B2\n")
                .endsWith("QUESTION: what is outstanding at B1")
                .doesNotContain("Head Office")
                .doesNotContain("Quorrin");
        assertThat(figureCalls(a)).isEqualTo(1);
        assertThat(figureCalls(b)).isZero();
    }
}
