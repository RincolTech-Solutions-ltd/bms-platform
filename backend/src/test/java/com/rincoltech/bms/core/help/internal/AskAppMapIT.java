package com.rincoltech.bms.core.help.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.testsupport.Api;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Ask BMS answers from the app itself (issue #1242, ADR-189, FR-HLP-24 and FR-HLP-25): an article first; when no article
 * answers, the app map's screens the asker may open, phrased in one line through the ADR-037 gate (purpose
 * {@code help_fallback}, counted in {@code ai_calls} against the business's caps) while the assistant is on, else as links;
 * Ask us (no_match) only when nothing fits; a screen the person cannot open is never suggested; every such question is kept as
 * a help gap with the app's own words only, and the operator's weekly list adds them up across businesses with no business
 * named. The Ask providers and the gateway's model are recording stubs, so nothing reaches a network. Fabricated data only.
 */
@Import(AskAppMapIT.Fakes.class)
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=3",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=help-test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=500000",
            "bms.ai.tenant-daily-cost-micro=50000000"
        })
class AskAppMapIT extends IntegrationTest {

    static final RecordingLlmClient GEMINI = new RecordingLlmClient("gemini-test-model");

    /** Businesses Ask BMS is on for; the first half also have the AI assistant on. */
    static final List<TestDatabase.Fixture> ON = new java.util.ArrayList<>();

    static final AtomicInteger NEXT = new AtomicInteger();

    static {
        for (int i = 0; i < 12; i++) {
            ON.add(TestDatabase.tenant("askmap", true, true));
        }
    }

    @DynamicPropertySource
    static void tenants(DynamicPropertyRegistry registry) {
        String ids =
                String.join(",", ON.stream().map(t -> t.tenantId().toString()).toList());
        registry.add("bms.help.ask.enabled-tenants", () -> ids);
        registry.add("bms.ai.enabled-tenants", () -> ids);
    }

    @TestConfiguration
    static class Fakes {

        @Bean
        @Primary
        AskProviders testProviders() {
            AskProperties.Provider free = new AskProperties.Provider(null, null, null, null, null, null);
            return new AskProviders(List.of(new AskProviders.Provider("gemini", GEMINI, free)));
        }
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    LlmClient llm;

    @Autowired
    AiSettings ai;

    @Autowired
    AppMap map;

    @Autowired
    AppMapFallback fallback;

    RecordingLlmClient gateway;
    TestDatabase.Fixture t;
    Api api;
    String admin;
    String cashier;

    @BeforeEach
    void setUp() {
        GEMINI.reset();
        gateway = (RecordingLlmClient) llm;
        gateway.reset();
        t = ON.get(NEXT.getAndIncrement());
        api = Api.tenant(Api.withoutRetries(http), t.slug());
        admin = AskBmsIT.signIn(t, api, "map-admin", new Api.Role("tenant_admin", null));
        cashier = AskBmsIT.signIn(t, api, "map-cashier", new Api.Role("cashier", t.headOffice()));
    }

    void assistantOn() {
        UUID owner = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', 'Test Owner 01', ?, 'active')")
                .params(owner, t.tenantId(), "owner-" + owner + "@example.test")
                .update();
        CurrentPrincipal.set(Principal.uniform(owner, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            int version = TenantContext.callAs(t.tenantId(), () -> ai.status().version());
            TenantContext.callAs(t.tenantId(), () -> ai.enable("ack-v1", version));
        } finally {
            CurrentPrincipal.clear();
        }
    }

    JsonNode ask(String token, String question, String screen) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("question", question);
        body.put("locale", "en");
        if (screen != null) {
            body.put("screen", screen);
        }
        ResponseEntity<JsonNode> r = api.post("/api/v1/help/ask", body, token);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    List<Map<String, Object>> gaps() {
        return TestDatabase.owner()
                .sql("SELECT words, answered FROM help_gaps WHERE tenant_id = ? ORDER BY asked_at, id")
                .param(t.tenantId())
                .query()
                .listOfRows();
    }

    long fallbackCalls(String outcome) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'help_fallback' AND outcome = ?")
                .params(t.tenantId(), outcome)
                .query(Long.class)
                .single();
    }

    static List<String> paths(JsonNode answer) {
        List<String> out = new java.util.ArrayList<>();
        answer.get("screens").forEach(s -> out.add(s.get("path").asString()));
        return out;
    }

    // ---- the order: an article, then the app map, then Ask us
    // --------------------------------------------------------

    @Test
    void frHlp24_anArticleAnswersFirstAndLeavesNoGap() {
        GEMINI.thenAnswer(AskBmsIT.answer(AskBmsIT.INVITE, "invite-someone"));
        JsonNode a = ask(admin, "How do I invite a cashier?", null);
        assertThat(a.get("source").asString()).isEqualTo("model");
        assertThat(a.get("screens")).isEmpty();
        assertThat(gaps()).isEmpty();
        assertThat(gateway.requests()).isEmpty();
    }

    @Test
    void frHlp24_withNoArticleTheAppMapListsTheScreenAsALinkWhileTheAssistantIsOff() {
        JsonNode a = ask(admin, "Where are my margins?", null);
        assertThat(a.get("source").asString()).isEqualTo("app_map");
        assertThat(a.get("answer").isNull()).isTrue();
        assertThat(paths(a)).first().isEqualTo("/staff/retail/margins");
        assertThat(a.get("screens").get(0).get("label").asString()).isEqualTo("Margins");
        assertThat(GEMINI.requests()).as("no article, so no Ask provider").isEmpty();
        assertThat(gateway.requests()).as("the assistant is off: nothing sent").isEmpty();
        assertThat(gaps()).singleElement().satisfies(g -> {
            assertThat(g.get("answered")).isEqualTo("app_map");
            assertThat(g.get("words")).isEqualTo("where are my margins");
        });
    }

    @Test
    void frHlp24_withTheAssistantOnOneLineIsPhrasedThroughTheGateAndCounted() {
        assistantOn();
        gateway.thenAnswer(new LlmClient.Result(
                "{\"answer\": \"Open Margins to see the profit of each item.\", \"path\": \"/staff/retail/margins\"}",
                900,
                20,
                "stop"));
        JsonNode a = ask(admin, "Where are my margins?", null);
        assertThat(a.get("source").asString()).isEqualTo("app_map");
        assertThat(a.get("answer").asString()).isEqualTo("Open Margins to see the profit of each item.");
        assertThat(paths(a)).first().isEqualTo("/staff/retail/margins");
        assertThat(fallbackCalls("ok")).isEqualTo(1);

        // The fixed instructions and the whole map first, as the system message, the same for every question (the
        // prefix a provider caches); the question and this person's screens last.
        LlmClient.Request sent = gateway.requests().get(0);
        assertThat(sent.messages().get(0).role()).isEqualTo("system");
        assertThat(sent.messages().get(0).content()).isEqualTo(fallback.instructions());
        assertThat(sent.messages().get(1).content()).contains("Where are my margins?", "/staff/retail/margins");

        // An answer that names a screen the person was not offered is not shown: the links are.
        gateway.thenAnswer(
                new LlmClient.Result("{\"answer\": \"Open Staff.\", \"path\": \"/staff/users/new\"}", 900, 10, "stop"));
        JsonNode refused = ask(admin, "Where are my margins today?", null);
        assertThat(refused.get("answer").isNull()).isTrue();
        assertThat(paths(refused)).first().isEqualTo("/staff/retail/margins");
        assertThat(fallbackCalls("ok"))
                .as("the call was made and counted all the same")
                .isEqualTo(2);
    }

    @Test
    void frHlp24_askUsOnlyWhenNothingMatchesAndTheMissIsKept() {
        JsonNode none = ask(admin, "zzqx wvvy", null);
        assertThat(none.get("source").asString()).isEqualTo("no_match");
        assertThat(none.get("screens")).isEmpty();
        assertThat(gaps()).singleElement().satisfies(g -> {
            assertThat(g.get("answered")).isEqualTo("nothing");
            assertThat(g.get("words")).isEqualTo("_");
        });
    }

    // ---- permissions
    // ---------------------------------------------------------------------------------------------------

    @Test
    void frHlp24_aScreenThePersonCannotOpenIsNeverSuggested() {
        JsonNode a = ask(cashier, "Where are my margins?", null);
        assertThat(paths(a)).doesNotContain("/staff/retail/margins");
        assertThat(a.get("source").asString()).isEqualTo("no_match");
        // The ? of a screen the cashier cannot open does not bring it in either.
        JsonNode b = ask(cashier, "How do I use Staff?", "/staff/users/new");
        assertThat(paths(b)).doesNotContain("/staff/users/new", "/staff/users");
        for (AppMap.Screen s : map.screens()) {
            if (s.path().equals("/staff/retail/margins")) {
                assertThat(s.needs()).contains("retail.profit.read");
            }
        }
    }

    @Test
    void frHlp26_theScreenAskedFromComesFirstWhenThePersonMayOpenIt() {
        JsonNode a = ask(admin, "What is this for?", "/staff/retail/valuation");
        assertThat(a.get("source").asString()).isEqualTo("app_map");
        assertThat(paths(a)).first().isEqualTo("/staff/retail/valuation");
    }

    // ---- help gaps
    // -----------------------------------------------------------------------------------------------------

    @Test
    void frHlp25_aGapKeepsOnlyTheAppsOwnWordsAndTheWeeklyListAddsThemUpWithNoBusiness() {
        ask(admin, "Where are my margins Akello?", null);
        ask(admin, "where are my margins akello", null);
        assertThat(gaps())
                .extracting(g -> g.get("words"))
                .containsExactly("where are my margins [name]", "where are my margins _");

        java.time.Instant now = java.time.Instant.now();
        List<com.rincoltech.bms.core.help.HelpGaps.Gap> week =
                fallback.top(now.minus(java.time.Duration.ofDays(7)), now.plusSeconds(60), 200);
        assertThat(week).anySatisfy(g -> {
            assertThat(g.words()).isEqualTo("where are my margins _");
            assertThat(g.asked()).isGreaterThanOrEqualTo(1);
            assertThat(g.appMap()).isGreaterThanOrEqualTo(1);
        });
        assertThat(week).noneMatch(g -> g.words().contains("akello"));

        // The operator's route: platform operators only, no business named.
        Api platform = Api.platform(Api.withoutRetries(http));
        String email = Api.email("gaps-operator");
        UUID operator = Api.platformUser(email);
        String token = platform.signIn(operator, email, Api.PASSWORD, null).accessToken();
        ResponseEntity<JsonNode> list = platform.get("/api/v1/platform/help-gaps?days=7", token);
        assertThat(list.getStatusCode()).as("%s", list.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(list.getBody().get("items").toString())
                .contains("where are my margins")
                .doesNotContain(t.slug());
        assertThat(api.get("/api/v1/platform/help-gaps", admin).getStatusCode().is2xxSuccessful())
                .as("a business's staff cannot read it")
                .isFalse();
    }
}
