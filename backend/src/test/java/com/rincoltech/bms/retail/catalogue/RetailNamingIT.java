package com.rincoltech.bms.retail.catalogue;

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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.StreamSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Consistent names on a real database (issue #1207 slice 1, ADR-186, FR-RET-130, FR-AIA-12): the free checks answer
 * without the model; the model is asked only when they found nothing, through the AI assistant's gate, counted in
 * {@code ai_calls} and against the caps, with the fixed instructions first and only names last, never a price; an
 * answer that does not pass our checks is dropped; the same question is answered from the business's own store; one
 * business never sees another's names; Tidy my names is the owner's, merges move the items, switch the category off
 * with {@code merged_into_id}, keep the item codes and are audited, and a stale row leaves the others applied. The
 * recording stub stands in for the provider, so nothing reaches a network. Every name and price is fabricated.
 */
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=3",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=naming-test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=500000",
            "bms.ai.tenant-daily-cost-micro=50000000"
        })
@TestMethodOrder(MethodOrderer.MethodName.class)
class RetailNamingIT extends IntegrationTest {

    static final TestDatabase.Fixture SHOP = TestDatabase.tenant("naming-a", false, true);
    static final TestDatabase.Fixture OTHER = TestDatabase.tenant("naming-b", false, true);
    static final TestDatabase.Fixture CAPPED = TestDatabase.tenant("naming-c", false, true);
    static final TestDatabase.Fixture OFF = TestDatabase.tenant("naming-d", false, true);
    static final TestDatabase.Fixture LIMITED = TestDatabase.tenant("naming-e", false, true);

    static final String OWNER = RetailTestSupport.ADMIN + ",core.settings.manage";
    /** A price no request may carry. */
    static final long CANARY_PRICE_MINOR = 4_321_987;

    @DynamicPropertySource
    static void allowList(DynamicPropertyRegistry registry) {
        registry.add(
                "bms.ai.enabled-tenants",
                () -> SHOP.tenantId() + "," + OTHER.tenantId() + "," + CAPPED.tenantId() + "," + LIMITED.tenantId());
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    LlmClient llm;

    @Autowired
    AiSettings ai;

    RecordingLlmClient recording;

    static boolean ready;
    static UUID hotplate;
    static UUID hotplates;
    static UUID otherCategory;

    @BeforeEach
    void ready() {
        recording = (RecordingLlmClient) llm;
        recording.reset();
        if (ready) {
            return;
        }
        for (TestDatabase.Fixture t : List.of(SHOP, OTHER, CAPPED, LIMITED)) {
            assistantOn(t);
        }
        RetailTestSupport shop = api(SHOP);
        hotplate = shop.category("Hotplate");
        hotplates = shop.category("Hotplates");
        UUID piece = shop.unitOrExisting("Piece");
        item(shop, "Ramtons Hotplate Single", hotplate, piece);
        item(shop, "Sayona Hotplate Double", hotplate, piece);
        item(shop, "Nunix Hotplate Single", hotplates, piece);
        shop.category("FLATIRONS");
        otherCategory = api(OTHER).category("Secret Other Shop Kettles");
        ready = true;
    }

    RetailTestSupport api(TestDatabase.Fixture t) {
        RetailTestSupport api = new RetailTestSupport(http, t);
        user(t, api.userId());
        return api;
    }

    static void user(TestDatabase.Fixture t, UUID id) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', 'Test Staff 01', ?, 'active') ON CONFLICT DO NOTHING")
                .params(id, t.tenantId(), "staff-" + id + "@example.test")
                .update();
    }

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

    static UUID item(RetailTestSupport api, String name, UUID category, UUID unit) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("description", name);
        body.put("category_id", category);
        body.put("unit_id", unit);
        body.put("cost_minor", CANARY_PRICE_MINOR);
        body.put("sell_minor", CANARY_PRICE_MINOR + 1);
        return RetailTestSupport.id(api.post("/products", body, RetailTestSupport.ADMIN));
    }

    static JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode suggest(RetailTestSupport api, String kind, String name) {
        return ok(api.call(
                HttpMethod.POST, "/naming/suggestions", Map.of("kind", kind, "name", name), OWNER, "*", Map.of()));
    }

    static long namingCalls(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'naming'")
                .params(t.tenantId())
                .query(Long.class)
                .single();
    }

    static String sent(RecordingLlmClient recording) {
        return recording.requests().stream()
                .flatMap(r -> r.messages().stream())
                .map(LlmClient.Message::content)
                .reduce("", String::concat);
    }

    static void modelSays(RecordingLlmClient recording, String json) {
        recording.thenAnswer(new LlmClient.Result(json, 300, 40, "stop"));
    }

    @Test
    void aTheFreeChecksAnswerAndTheModelIsNotAsked() {
        RetailTestSupport api = api(SHOP);
        long before = namingCalls(SHOP);
        JsonNode r = suggest(api, "category", "HOTPLATES ");
        assertThat(r.get("ai_status").asString()).isEqualTo("skipped");
        assertThat(r.get("checks").get(0).get("type").asString()).isEqualTo("existing");
        assertThat(r.get("checks").get(0).get("existing_id").asString())
                .isIn(hotplate.toString(), hotplates.toString());
        JsonNode tidy = suggest(api, "item", "SOLAR BULB 5 Wts");
        assertThat(tidy.get("checks").get(0).get("value").asString()).isEqualTo("Solar Bulb 5 W");
        assertThat(recording.requests()).isEmpty();
        // One word of an item name is still being typed: the model waits for a second.
        assertThat(suggest(api, "item", "Mukwano").get("ai_status").asString()).isEqualTo("skipped");
        assertThat(recording.requests()).isEmpty();
        assertThat(namingCalls(SHOP)).isEqualTo(before);
    }

    @Test
    void bTheModelIsAskedThroughTheGateWithNamesOnlyAndTheSameQuestionIsNotPaidForTwice() {
        RetailTestSupport api = api(SHOP);
        long before = namingCalls(SHOP);
        modelSays(recording, """
            {"looks_like_product": true, "parent_group": "Blenders", "corrected_name": null,
             "standard_groups": ["Kettles", "Hotplate", "Extension Cables", "Phones 999999"]}
            """);
        JsonNode r = suggest(api, "category", "Panda Blender");
        assertThat(r.get("ai_status").asString()).isEqualTo("answered");
        List<String> types = StreamSupport.stream(r.get("ai").spliterator(), false)
                .map(s -> s.get("type").asString() + ":"
                        + (s.has("value") ? s.get("value").asString() : ""))
                .toList();
        // Hotplate is already a category and the group with six digits is dropped by our checks.
        assertThat(types).containsExactly("parent:Blenders", "group:Kettles", "group:Extension Cables");

        assertThat(recording.requests()).hasSize(1);
        LlmClient.Request request = recording.requests().get(0);
        assertThat(request.messages().get(0).role()).isEqualTo("system");
        assertThat(request.messages().get(1).role()).isEqualTo("user");
        assertThat(request.messages().get(1).content()).endsWith("New category: Panda Blender\n");
        assertThat(request.json()).isTrue();
        String all = sent(recording);
        assertThat(all)
                .contains("Hotplate")
                .doesNotContain(String.valueOf(CANARY_PRICE_MINOR))
                .doesNotContain("4,321,987")
                .doesNotContain("Secret Other Shop");
        assertThat(namingCalls(SHOP)).isEqualTo(before + 1);

        recording.reset();
        JsonNode again = suggest(api, "category", "Panda Blender");
        assertThat(again.get("ai_status").asString()).isEqualTo("cached");
        assertThat(again.get("ai")).hasSize(3);
        assertThat(recording.requests()).isEmpty();
        assertThat(namingCalls(SHOP)).isEqualTo(before + 1);
    }

    @Test
    void cAnItemAnswerKeepsOnlyWhatPassesOurChecks() {
        RetailTestSupport api = api(SHOP);
        modelSays(recording, """
            {"name": "Mukwano Cooking Oil 3 L", "unit": "Piece", "category": "Not A Category Here"}
            """);
        JsonNode r = suggest(api, "item", "mukwano cooking oil 1.75 L");
        // The name added a number that was not typed, and the category is not the business's: both dropped.
        assertThat(r.get("ai_status").asString()).isEqualTo("answered");
        assertThat(r.get("ai")).hasSize(1);
        assertThat(r.get("ai").get(0).get("type").asString()).isEqualTo("unit");

        modelSays(recording, "not json at all");
        JsonNode bad = suggest(api, "item", "zesta jam strawberry 500 g");
        assertThat(bad.get("ai_status").asString()).isEqualTo("unavailable");
        assertThat(bad.get("ai")).isEmpty();
    }

    @Test
    void dABusinessOverItsCapOrWithTheAssistantOffGetsTheFreeChecksOnly() {
        RetailTestSupport off = api(OFF);
        off.category("Kettles");
        JsonNode r = suggest(off, "category", "Irons And Steamers");
        assertThat(r.get("ai_status").asString()).isEqualTo("off");
        assertThat(recording.requests()).isEmpty();

        RetailTestSupport capped = api(CAPPED);
        UUID admin = UUID.randomUUID();
        user(CAPPED, admin);
        CurrentPrincipal.set(Principal.uniform(admin, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            int version =
                    TenantContext.callAs(CAPPED.tenantId(), () -> ai.status().version());
            TenantContext.callAs(CAPPED.tenantId(), () -> ai.setCaps(1L, null, version));
        } finally {
            CurrentPrincipal.clear();
        }
        JsonNode refused = suggest(capped, "category", "Irons And Steamers");
        assertThat(refused.get("ai_status").asString()).isEqualTo("daily_cap");
        assertThat(recording.requests()).isEmpty();
        assertThat(TestDatabase.owner()
                        .sql("SELECT reason FROM ai_calls WHERE tenant_id = ? AND purpose = 'naming'")
                        .params(CAPPED.tenantId())
                        .query(String.class)
                        .list())
                .containsExactly("tenant_token_cap");
    }

    @Test
    void eTidyMyNamesIsTheOwnersAndSeesOnlyItsOwnBusiness() {
        RetailTestSupport api = api(SHOP);
        ResponseEntity<JsonNode> seller =
                api.call(HttpMethod.GET, "/naming/tidy", null, RetailTestSupport.ADMIN, "*", Map.of());
        assertThat(seller.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(seller.getBody().get("code").asString()).isEqualTo("tidy_names_owner_only");

        JsonNode list = ok(api.call(HttpMethod.GET, "/naming/tidy", null, OWNER, "*", Map.of()));
        String rows = list.get("rows").toString();
        assertThat(rows).contains("merge_category").contains("Flatirons").doesNotContain(otherCategory.toString());
        JsonNode merge = StreamSupport.stream(list.get("rows").spliterator(), false)
                .filter(r -> r.get("action").asString().equals("merge_category"))
                .findFirst()
                .orElseThrow();
        // The one with more items stays.
        assertThat(merge.get("from_id").asString()).isEqualTo(hotplates.toString());
        assertThat(merge.get("into_id").asString()).isEqualTo(hotplate.toString());

        // Another business's category cannot be merged or renamed from here.
        JsonNode foreign = ok(api.call(
                HttpMethod.POST,
                "/naming/tidy/apply",
                Map.of(
                        "actions",
                        List.of(Map.of(
                                "action",
                                "rename_category",
                                "from_id",
                                otherCategory,
                                "from_version",
                                1,
                                "new_name",
                                "Mine"))),
                OWNER,
                "*",
                Map.of()));
        assertThat(foreign.get("results").get(0).get("done").asBoolean()).isFalse();
        assertThat(TestDatabase.owner()
                        .sql("SELECT name FROM retail_categories WHERE id = ?")
                        .params(otherCategory)
                        .query(String.class)
                        .single())
                .isEqualTo("Secret Other Shop Kettles");
    }

    @Test
    void zMergeMovesTheItemsKeepsHistoryAndAStaleRowLeavesTheOthersDone() {
        RetailTestSupport api = api(SHOP);
        JsonNode list = ok(api.call(HttpMethod.GET, "/naming/tidy", null, OWNER, "*", Map.of()));
        List<Map<String, Object>> actions = new java.util.ArrayList<>();
        for (JsonNode r : list.get("rows")) {
            Map<String, Object> a = new LinkedHashMap<>();
            a.put("action", r.get("action").asString());
            a.put("from_id", r.get("from_id").asString());
            a.put("from_version", r.get("from_version").asInt());
            if (r.has("into_id")) {
                a.put("into_id", r.get("into_id").asString());
            }
            if (r.has("new_name")) {
                a.put("new_name", r.get("new_name").asString());
            }
            actions.add(a);
        }
        // A row whose category changed since the list was read.
        actions.add(
                Map.of("action", "rename_category", "from_id", hotplate, "from_version", 99, "new_name", "Hot Plates"));
        String codeBefore = TestDatabase.owner()
                .sql("SELECT code FROM retail_products WHERE tenant_id = ? AND description = 'Nunix Hotplate Single'")
                .params(SHOP.tenantId())
                .query(String.class)
                .single();

        JsonNode applied =
                ok(api.call(HttpMethod.POST, "/naming/tidy/apply", Map.of("actions", actions), OWNER, "*", Map.of()));
        List<Boolean> done = StreamSupport.stream(applied.get("results").spliterator(), false)
                .map(r -> r.get("done").asBoolean())
                .toList();
        assertThat(done.subList(0, done.size() - 1)).containsOnly(true);
        assertThat(done.getLast()).isFalse();

        Map<String, Object> merged = TestDatabase.owner()
                .sql("SELECT active, merged_into_id FROM retail_categories WHERE id = ?")
                .params(hotplates)
                .query()
                .singleRow();
        assertThat(merged.get("active")).isEqualTo(false);
        assertThat(merged.get("merged_into_id")).isEqualTo(hotplate);
        Map<String, Object> moved = TestDatabase.owner()
                .sql("SELECT category_id, code FROM retail_products WHERE tenant_id = ? AND description = 'Nunix"
                        + " Hotplate Single'")
                .params(SHOP.tenantId())
                .query()
                .singleRow();
        assertThat(moved.get("category_id")).isEqualTo(hotplate);
        assertThat(moved.get("code")).isEqualTo(codeBefore);
        assertThat(TestDatabase.owner()
                        .sql("SELECT name FROM retail_categories WHERE tenant_id = ? AND lower(name) = 'flatirons'")
                        .params(SHOP.tenantId())
                        .query(String.class)
                        .single())
                .isEqualTo("Flatirons");
        assertThat(TestDatabase.owner()
                        .sql("SELECT action FROM audit_log WHERE tenant_id = ? AND action IN"
                                + " ('retail.category.merged', 'retail.category.updated', 'retail.product.updated')"
                                + " AND created_at > now() - interval '1 hour' ORDER BY action")
                        .params(SHOP.tenantId())
                        .query(String.class)
                        .list())
                .contains("retail.category.merged", "retail.category.updated", "retail.product.updated");
        // Nothing was deleted.
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_categories WHERE id = ?")
                        .params(hotplates)
                        .query(Long.class)
                        .single())
                .isEqualTo(1L);

        // Switched back on, the merged category no longer says where its items went.
        int version = TestDatabase.owner()
                .sql("SELECT version FROM retail_categories WHERE id = ?")
                .params(hotplates)
                .query(Integer.class)
                .single();
        ResponseEntity<JsonNode> on = api.call(
                HttpMethod.PATCH,
                "/categories/" + hotplates,
                Map.of("active", true),
                RetailTestSupport.ADMIN,
                "*",
                Map.of("If-Match", String.valueOf(version)));
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(TestDatabase.owner()
                        .sql("SELECT merged_into_id IS NULL FROM retail_categories WHERE id = ?")
                        .params(hotplates)
                        .query(Boolean.class)
                        .single())
                .isTrue();
    }

    @Test
    void fABatchWhoseNamesCannotBeSentIsRefusedAloneAndAKeptBatchOutlivesAChangeOfCategories() {
        RetailTestSupport api = api(SHOP);
        UUID piece = api.unitOrExisting("Piece");
        // Seven digits in a name: the gateway's input screen refuses the batch that holds it, and sends nothing.
        UUID cells = item(api, "Power Bank 1000000 Cells", hotplate, piece);
        JsonNode list = ok(api.call(HttpMethod.GET, "/naming/tidy", null, OWNER, "*", Map.of()));
        assertThat(list.get("ai_batches").asInt()).isEqualTo(2);
        JsonNode refused = batch(api, 1);
        assertThat(refused.get("ai_status").asString()).isEqualTo("refused");
        assertThat(recording.requests()).isEmpty();

        TestDatabase.owner()
                .sql("UPDATE retail_products SET description = 'Power Bank Cells' WHERE id = ?")
                .params(cells)
                .update();
        modelSays(recording, "{\"items\": []}");
        assertThat(batch(api, 1).get("ai_status").asString()).isEqualTo("answered");
        assertThat(recording.requests()).hasSize(1);

        // The categories are sent with a batch but are not part of its key: after a new category the items batch is
        // read
        // back at no cost.
        api.category("Kettles And Jugs");
        recording.reset();
        assertThat(batch(api, 1).get("ai_status").asString()).isEqualTo("cached");
        assertThat(recording.requests()).isEmpty();
    }

    @Test
    void gTwoBatchesAtOnceWithOnePlaceLeftForTheDayMakeOneCallAndFailedCallsCount() throws Exception {
        RetailTestSupport api = api(LIMITED);
        UUID piece = api.unitOrExisting("Piece");
        UUID kettles = api.category("Kettles");
        item(api, "Ramtons Kettle Steel", kettles, piece);
        // 19 calls of the day already reserved: answered, failed (an answer that did not pass, a timeout) and one in
        // flight.
        for (int i = 0; i < 19; i++) {
            String outcome = i < 12 ? "ok" : i < 18 ? "failed" : "pending";
            TestDatabase.owner()
                    .sql("""
                            INSERT INTO ai_calls (id, tenant_id, created_at, finished_at, purpose, model, request_hash,
                                                  outcome, reason)
                            VALUES (?, ?, now() - interval '2 hours',
                                    CASE WHEN CAST(? AS text) = 'pending' THEN NULL ELSE now() END,
                                    'naming_tidy', 'naming-test-model', repeat('e', 64), CAST(? AS text),
                                    CASE WHEN CAST(? AS text) = 'failed' THEN 'bad_response' END)
                            """)
                    .params(UUID.randomUUID(), LIMITED.tenantId(), outcome, outcome, outcome)
                    .update();
        }
        recording.thenAnswer(new LlmClient.Result("{\"categories\": [], \"items\": []}", 300, 10, "stop"));
        recording.thenAnswer(new LlmClient.Result("{\"categories\": [], \"items\": []}", 300, 10, "stop"));
        java.util.concurrent.CyclicBarrier start = new java.util.concurrent.CyclicBarrier(2);
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            List<java.util.concurrent.Future<String>> answers = new java.util.ArrayList<>();
            for (int index : new int[] {0, 1}) {
                answers.add(pool.submit(() -> {
                    start.await();
                    return batch(api, index).get("ai_status").asString();
                }));
            }
            List<String> statuses = new java.util.ArrayList<>();
            for (java.util.concurrent.Future<String> f : answers) {
                statuses.add(f.get(60, java.util.concurrent.TimeUnit.SECONDS));
            }
            assertThat(statuses).containsExactlyInAnyOrder("answered", "daily_cap");
        } finally {
            pool.shutdownNow();
        }
        assertThat(recording.requests()).hasSize(1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'naming_tidy'"
                                + " AND outcome = 'refused' AND reason = 'purpose_daily_limit'")
                        .params(LIMITED.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1L);
    }

    @Test
    void hTheNightlyPurgeDeletesOldAnswersOfEveryBusinessWithNoBusinessBoundAndKeepsYoungOnes() {
        for (TestDatabase.Fixture t : List.of(SHOP, OTHER)) {
            TestDatabase.owner().sql("""
                            INSERT INTO retail_naming_answers (tenant_id, request_hash, kind, answer, created_at)
                            VALUES (?, repeat('d', 64), 'item', '{"name": null}', now() - interval '31 days')
                            """).params(t.tenantId()).update();
        }
        TestDatabase.owner().sql("""
                        INSERT INTO retail_naming_answers (tenant_id, request_hash, kind, answer, created_at)
                        VALUES (?, repeat('f', 64), 'item', '{"name": null}', now() - interval '29 days')
                        """).params(SHOP.tenantId()).update();

        int deleted = org.springframework.jdbc.core.simple.JdbcClient.create(TestDatabase.appDataSource())
                .sql("SELECT retail_naming_answers_purge()")
                .query(Integer.class)
                .single();

        assertThat(deleted).isGreaterThanOrEqualTo(2);
        assertThat(TestDatabase.owner()
                        .sql("SELECT request_hash FROM retail_naming_answers WHERE tenant_id IN (?, ?)"
                                + " AND request_hash IN (repeat('d', 64), repeat('f', 64))")
                        .params(SHOP.tenantId(), OTHER.tenantId())
                        .query(String.class)
                        .list())
                .containsExactly("f".repeat(64));
    }

    JsonNode batch(RetailTestSupport api, int index) {
        return ok(api.call(HttpMethod.POST, "/naming/tidy/batches", Map.of("batch", index), OWNER, "*", Map.of()));
    }
}
