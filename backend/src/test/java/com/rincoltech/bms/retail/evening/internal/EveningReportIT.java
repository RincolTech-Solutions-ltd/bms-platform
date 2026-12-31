package com.rincoltech.bms.retail.evening.internal;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.reset;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.tenancy.PolicyChangeGuard;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The evening close report (FR-RET-121, issue #1144, ADR-170): the page's figures are the dashboard's and live, the picture is
 * drawn from the same report, only a reader of profit in every shop sees it or its settings, nothing opens for a business the
 * operator has not listed, a change of the numbers needs proof and tells the administrators, and one evening stores the day
 * once and queues one WhatsApp message per number that the relay hands out, serves the stored files of and records.
 * Fabricated data only.
 */
class EveningReportIT extends IntegrationTest {

    /** The businesses the operator has opened the report for; every other test business is closed. */
    static final UUID OPEN = UUID.randomUUID();

    static final UUID OPEN_PAGE = UUID.randomUUID();
    static final UUID OPEN_RULES = UUID.randomUUID();
    static final UUID OPEN_CLOSED_SHOP = UUID.randomUUID();
    static final UUID OPEN_STORED = UUID.randomUUID();
    static final UUID OPEN_LINK = UUID.randomUUID();
    static final UUID OPEN_LINK_OTHER = UUID.randomUUID();
    static final UUID OPEN_NO_LINK = UUID.randomUUID();
    static final UUID OPEN_LINK_EACH = UUID.randomUUID();
    static final UUID OPEN_LISTS = UUID.randomUUID();

    /** The proof the stubbed guard accepts; anything else goes to the real one, which refuses. */
    static final String PROOF = "Fabricated-Proof-1";

    static final String TOKEN = "test-relay-token-" + "0123456789abcdef0123456789abcdef";

    static final String OWNER = ADMIN + ",core.settings.manage";

    @DynamicPropertySource
    static void evening(DynamicPropertyRegistry registry) {
        registry.add(
                "bms.retail.evening-report.tenants",
                () -> String.join(
                        ",",
                        List.of(
                                        OPEN,
                                        OPEN_PAGE,
                                        OPEN_RULES,
                                        OPEN_CLOSED_SHOP,
                                        OPEN_STORED,
                                        OPEN_LINK,
                                        OPEN_LINK_OTHER,
                                        OPEN_NO_LINK,
                                        OPEN_LINK_EACH,
                                        OPEN_LISTS)
                                .stream()
                                .map(UUID::toString)
                                .toList()));
        registry.add("bms.notifications.whatsapp-relay.token", () -> TOKEN);
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    TenantJobs tenantJobs;

    @Autowired
    EveningReportService reports;

    @Autowired
    com.rincoltech.bms.retail.reports.EveningFigures figures;

    @Autowired
    ObjectMapper mapper;

    @MockitoSpyBean
    EveningLinks links;

    @Autowired
    PlatformTransactionManager transactions;

    @MockitoSpyBean
    PolicyChangeGuard guard;

    @BeforeEach
    void acceptTheTestProof() {
        doNothing().when(guard).requireProof(null, PROOF);
    }

    /** Two shops: head office sells 2 EVE-1 for cash (3,000), branch two 1 EVE-1 by mobile money (1,500). */
    RetailTestSupport sales(TestDatabase.Fixture t) {
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID item = api.product("EVE-1", 1_000, 1_500);
        api.stockUp(t.headOffice(), item, "20");
        api.stockUp(t.secondBranch(), item, "20");
        assertThat(api.sell(t.headOffice(), "cash", item, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(api.sell(t.secondBranch(), "mobile_money", item, "1").getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        return api;
    }

    static JsonNode shop(JsonNode list, UUID id) {
        for (JsonNode s : list) {
            if (id.toString().equals(s.get("branch_id").asString())) {
                return s;
            }
        }
        throw new AssertionError("no shop " + id);
    }

    /** Issue #1817, ADR-255: by line, so the item the list has no price for is not in it. */
    @Test
    void theReportNamesAPriceListOnlyOnADaySomethingWasSoldAtIt() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve-lists", false, true, OPEN_LISTS);
        RetailTestSupport api = sales(t);
        assertThat(api.get("/evening-report", ADMIN).getBody().has("sold_at_lists"))
                .isFalse();

        String lists = ADMIN + ",retail.pricelist.manage,retail.pricelist.use";
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        assertThat(api.call(
                                HttpMethod.PUT,
                                "/settings/capabilities",
                                Map.of("price_lists", true, "units", true),
                                "core.settings.manage",
                                "*",
                                etag == null ? Map.of() : Map.of("If-Match", etag))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        UUID listed = api.product("EVE-2", 30, 100);
        UUID other = api.product("EVE-3", 50, 200);
        api.stockUp(t.headOffice(), listed, "20");
        api.stockUp(t.headOffice(), other, "20");
        String wholesale = api.post("/price-lists", Map.of("name", "Wholesale"), lists)
                .getBody()
                .get("id")
                .asString();
        String piece =
                api.get("/products/" + listed, ADMIN).getBody().get("unit_id").asString();
        assertThat(api.post(
                                "/price-lists/" + wholesale + "/items",
                                Map.of("product_id", listed, "unit_id", piece, "min_qty", "0", "price_minor", 80),
                                lists)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        ResponseEntity<JsonNode> sold = api.postKeyed(
                "/sales",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "payment_method",
                        "cash",
                        "price_list_id",
                        wholesale,
                        "lines",
                        List.of(Map.of("product_id", listed, "qty", "5"), Map.of("product_id", other, "qty", "1"))),
                lists,
                "*",
                UUID.randomUUID().toString());
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode atLists = api.get("/evening-report", ADMIN).getBody().get("sold_at_lists");
        assertThat(atLists).hasSize(1);
        assertThat(atLists.get(0).get("name").asString()).isEqualTo("Wholesale");
        assertThat(atLists.get(0).get("sales_minor").asLong()).isEqualTo(400);
    }

    @Test
    void thePageShowsTheDashboardsFiguresAndThePictureIsDrawnFromThem() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_PAGE);
        RetailTestSupport api = sales(t);

        ResponseEntity<JsonNode> page = api.get("/evening-report", ADMIN);
        assertThat(page.getStatusCode()).as("%s", page.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode r = page.getBody();
        JsonNode dash = api.get("/reports/dashboard", ADMIN).getBody();

        assertThat(r.get("total").get("sales_minor").asLong())
                .isEqualTo(dash.get("today").get("sales_minor").asLong())
                .isEqualTo(4_500);
        assertThat(r.get("total").get("sale_count").asLong())
                .isEqualTo(dash.get("today").get("sale_count").asLong());
        assertThat(r.get("total").get("profit_minor").asLong())
                .isEqualTo(dash.get("today").get("gross_profit_minor").asLong())
                .isEqualTo(1_500);
        for (UUID branch : List.of(t.headOffice(), t.secondBranch())) {
            assertThat(shop(r.get("shops"), branch).get("sales_minor").asLong())
                    .as("shop %s", branch)
                    .isEqualTo(shop(dash.get("shops"), branch)
                            .get("today_sales_minor")
                            .asLong());
        }
        assertThat(shop(r.get("shops"), t.headOffice()).get("cash_minor").asLong())
                .isEqualTo(3_000);
        assertThat(shop(r.get("shops"), t.secondBranch())
                        .get("mobile_money_minor")
                        .asLong())
                .isEqualTo(1_500);
        assertThat(r.get("ai_lines")).isEmpty();
        assertThat(r.get("sent_copy_at").isNull())
                .as("live, and no copy was sent")
                .isTrue();
        ResponseEntity<JsonNode> copy = api.get("/evening-report?as_sent=true", ADMIN);
        assertThat(copy.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(copy.getBody().toString()).contains("evening_report_not_sent");

        ResponseEntity<byte[]> png = bytes(api, "/evening-report/picture", ADMIN, "*");
        assertThat(png.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(png.getHeaders().getContentType()).isEqualTo(MediaType.IMAGE_PNG);
        assertThat(png.getBody()).startsWith((byte) 0x89, (byte) 'P', (byte) 'N', (byte) 'G');
        ResponseEntity<byte[]> pdf = bytes(api, "/evening-report/picture?format=pdf", ADMIN, "*");
        assertThat(pdf.getHeaders().getContentType()).isEqualTo(MediaType.APPLICATION_PDF);
        assertThat(new String(pdf.getBody(), 0, 5)).isEqualTo("%PDF-");

        // The picture draws the page's figures: same report, same words.
        EveningApi.Report report = tenantJobs.callAs(t.tenantId(), () -> reports.report(null, false));
        String drawn = String.join(" ", new EveningPicture().texts(report));
        assertThat(drawn)
                .contains("UGX 3,000")
                .contains("UGX 1,500")
                .contains("Head Office")
                .contains("Test Branch Two");
        assertThat(r.get("covers").get("every").asBoolean()).isTrue();

        // Issue #1401: one of the two shops ticked, and the report says so.
        user(t, api);
        administrator(t, api);
        ResponseEntity<JsonNode> view = api.get("/evening-report/settings", OWNER);
        Map<String, Object> one = body(false, List.of(), null);
        one.put("branch_ids", List.of(t.headOffice()));
        ResponseEntity<JsonNode> saved = api.call(
                HttpMethod.PUT,
                "/evening-report/settings",
                one,
                OWNER,
                "*",
                Map.of("If-Match", view.getHeaders().getETag()));
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode covers = api.get("/evening-report", ADMIN).getBody().get("covers");
        assertThat(covers.get("every").asBoolean()).isFalse();
        assertThat(covers.get("count").asInt()).isEqualTo(1);
        assertThat(covers.get("of").asInt()).isEqualTo(2);
        assertThat(covers.get("branch").asString()).isEqualTo("Head Office");
    }

    /** Issue #1401: a shop closed since is not in the report of a day it sold on, so the report never says All shops. */
    @Test
    void aShopClosedSinceIsLeftOutAndTheReportSaysOpenShops() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_CLOSED_SHOP);
        RetailTestSupport api = sales(t);
        UUID third = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name, status, closed_at)"
                        + " VALUES (?, ?, 'OLD', 'Old Shop', 'inactive', now())")
                .params(third, t.tenantId())
                .update();

        JsonNode covers = api.get("/evening-report", ADMIN).getBody().get("covers");
        assertThat(covers.get("every").asBoolean()).isTrue();
        assertThat(covers.get("open_only").asBoolean()).isTrue();

        EveningApi.Report report = tenantJobs.callAs(t.tenantId(), () -> reports.report(null, false));
        assertThat(String.join(" ", new EveningPicture().texts(report)))
                .contains("all open shops")
                .doesNotContain("all shops");
    }

    @Test
    void onlyAReaderOfProfitInEveryShopSeesItOrItsSettings() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_RULES);
        RetailTestSupport api = new RetailTestSupport(http, t);
        ResponseEntity<JsonNode> oneShop = api.call(
                HttpMethod.GET, "/evening-report", null, ADMIN, t.headOffice().toString(), Map.of());
        assertThat(oneShop.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(oneShop.getBody().toString()).contains("evening_report_owner_only");
        ResponseEntity<JsonNode> settingsOfOneShop = api.call(
                HttpMethod.GET,
                "/evening-report/settings",
                null,
                OWNER,
                t.headOffice().toString(),
                Map.of());
        assertThat(settingsOfOneShop.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(settingsOfOneShop.getBody().toString()).contains("evening_report_owner_only");
        ResponseEntity<JsonNode> putOfOneShop = api.call(
                HttpMethod.PUT,
                "/evening-report/settings",
                body(false, List.of(), null),
                OWNER,
                t.headOffice().toString(),
                Map.of("If-Match", "\"0\""));
        assertThat(putOfOneShop.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(api.get("/evening-report", RetailTestSupport.SALES).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(api.get("/evening-report?date=2999-01-01", ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void aBusinessTheOperatorHasNotOpenedSeesNoReportAndCannotSwitchItOn() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        user(t, api);
        for (String path : List.of("/evening-report", "/evening-report/picture")) {
            ResponseEntity<byte[]> closed = bytes(api, path, ADMIN, "*");
            assertThat(closed.getStatusCode()).as(path).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(new String(closed.getBody())).as(path).contains("evening_report_not_open");
        }
        ResponseEntity<JsonNode> view = api.get("/evening-report/settings", OWNER);
        assertThat(view.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(view.getBody().get("allowed").asBoolean()).isFalse();
        assertThat(view.getBody().get("enabled").asBoolean()).isFalse();
        assertThat(view.getBody().get("ai_lines").asBoolean())
                .as("off by default")
                .isFalse();
        ResponseEntity<JsonNode> on = put(api, view.getHeaders().getETag(), true, List.of("+256700000041"), PROOF);
        assertThat(on.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(on.getBody().toString()).contains("evening_report_not_open");
    }

    @Test
    void oneEveningQueuesOneMessagePerNumberAndTheRelayDeliversIt() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN);
        RetailTestSupport api = sales(t);
        user(t, api);

        administrator(t, api);
        ResponseEntity<JsonNode> view = api.get("/evening-report/settings", OWNER);
        assertThat(view.getBody().get("ai_lines").asBoolean())
                .as("off by default")
                .isFalse();
        assertThat(view.getBody().has("ai_refusal"))
                .as("the lines are ours and need no AI")
                .isFalse();
        String etag = view.getHeaders().getETag();
        ResponseEntity<JsonNode> noNumber = put(api, etag, true, List.of(), null);
        assertThat(noNumber.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(noNumber.getBody().toString()).contains("evening_report_needs_number");
        ResponseEntity<JsonNode> unproved = put(api, etag, true, List.of("+256700000041", "+256700000042"), null);
        assertThat(unproved.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(unproved.getBody().toString()).as("a new number needs proof").contains("password_required");
        ResponseEntity<JsonNode> on = put(api, etag, true, List.of("+256700000041", "+256700000042"), PROOF);
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(on.getBody().get("allowed").asBoolean()).isTrue();
        assertThat(put(api, etag, false, List.of(), PROOF).getStatusCode())
                .as("a stale version")
                .isEqualTo(HttpStatus.CONFLICT);
        // The same numbers again need no proof.
        ResponseEntity<JsonNode> same =
                put(api, on.getHeaders().getETag(), true, List.of("+256700000042", "+256700000041"), null);
        assertThat(same.getStatusCode()).as("%s", same.getBody()).isEqualTo(HttpStatus.OK);
        // Every administrator is told who changed the numbers, never the numbers.
        List<String> notices = TestDatabase.owner()
                .sql("SELECT params::text FROM notification_outbox WHERE tenant_id = ? AND template_key = ?")
                .params(OPEN, EveningSettingsService.NUMBERS_CHANGED)
                .query(String.class)
                .list();
        assertThat(notices).hasSize(1);
        assertThat(notices.getFirst()).contains("2 numbers").doesNotContain("700000041");
        // The owner's earliest time is midday; the test sends now, whatever the clock says.
        TestDatabase.owner()
                .sql("UPDATE retail_evening_settings SET send_at = '00:00' WHERE tenant_id = ?")
                .param(OPEN)
                .update();

        assertThat(tenantJobs.callAs(OPEN, reports::sendIfDue)).isEqualTo(EveningReportService.Outcome.QUEUED);
        assertThat(tenantJobs.callAs(OPEN, reports::sendIfDue)).isEqualTo(EveningReportService.Outcome.DONE_TODAY);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'")
                        .param(OPEN)
                        .query(Long.class)
                        .single())
                .isEqualTo(2);
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT idempotency_key FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'")
                        .param(OPEN)
                        .query(String.class)
                        .list())
                .as("the key names a hash of the number, never the number")
                .allSatisfy(key -> assertThat(key).doesNotContain("700000041").doesNotContain("700000042"));
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_reports WHERE tenant_id = ? AND queued_at IS NOT NULL"
                                + " AND length(png) > 0 AND length(pdf) > 0")
                        .param(OPEN)
                        .query(Long.class)
                        .single())
                .isEqualTo(1);

        assertThat(relay(HttpMethod.GET, "/pending", null, null).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(relay(HttpMethod.GET, "/pending", null, "wrong-token-0123456789abcdef0123456789")
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        ResponseEntity<JsonNode> pending = relay(HttpMethod.GET, "/pending?max=20", null, TOKEN);
        assertThat(pending.getStatusCode()).isEqualTo(HttpStatus.OK);
        Map<String, JsonNode> mine = new LinkedHashMap<>();
        for (JsonNode m : pending.getBody()) {
            mine.put(m.get("to").asString(), m);
        }
        assertThat(mine).containsKeys("+256700000041", "+256700000042");
        JsonNode first = mine.get("+256700000041");
        assertThat(first.get("text").asString()).contains("evening report").contains("UGX 4,500");
        // The owner switched What to look at on: our own lines, with the AI assistant off (issue #1378).
        EveningApi.Report sentCopy = tenantJobs.callAs(OPEN, () -> reports.report(null, true));
        assertThat(sentCopy.aiLines()).isNotEmpty().allMatch(l -> l.endsWith("."));
        assertThat(sentCopy.aiLines()).anyMatch(l -> l.contains("most") && l.contains("so far"));
        assertThat(first.get("text").asString())
                .contains("What to look at:")
                .contains(sentCopy.aiLines().getFirst());
        assertThat(first.get("files")).hasSize(2);
        String png = first.get("files").get(0).get("path").asString();
        assertThat(first.get("files").get(0).get("content_type").asString()).isEqualTo("image/png");

        ResponseEntity<byte[]> file = http.exchange(png, HttpMethod.GET, HttpEntity.EMPTY, byte[].class);
        assertThat(file.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(file.getBody()).startsWith((byte) 0x89, (byte) 'P', (byte) 'N', (byte) 'G');
        assertThat(http.exchange(png.replace("sig=", "sig=0"), HttpMethod.GET, HttpEntity.EMPTY, byte[].class)
                        .getStatusCode())
                .as("a changed signature")
                .isEqualTo(HttpStatus.NOT_FOUND);

        String id = first.get("id").asString();
        ResponseEntity<JsonNode> sent = relay(HttpMethod.POST, "/" + id + "/result", Map.of("outcome", "sent"), TOKEN);
        assertThat(sent.getStatusCode()).as("%s", sent.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(sent.getBody().get("status").asString()).isEqualTo("sent");
        assertThat(relay(HttpMethod.POST, "/" + id + "/result", Map.of("outcome", "sent"), TOKEN)
                        .getStatusCode())
                .as("recorded once")
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(http.exchange(png, HttpMethod.GET, HttpEntity.EMPTY, byte[].class)
                        .getStatusCode())
                .as("a sent row's files are gone")
                .isEqualTo(HttpStatus.NOT_FOUND);

        String other = mine.get("+256700000042").get("id").asString();
        ResponseEntity<JsonNode> failed = relay(
                HttpMethod.POST,
                "/" + other + "/result",
                Map.of("outcome", "failed", "error", "Number Not On WhatsApp!"),
                TOKEN);
        assertThat(failed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(TestDatabase.owner()
                        .sql("SELECT last_error FROM notification_outbox WHERE id = ?::uuid")
                        .param(other)
                        .query(String.class)
                        .single())
                .as("a code the relay did not make is not stored as given")
                .isEqualTo("relay_failed");

        // The page shows the live figures and offers the copy sent, which is the stored one.
        JsonNode live = api.get("/evening-report", ADMIN).getBody();
        assertThat(live.get("sent_at").isNull()).isTrue();
        assertThat(live.get("sent_copy_at").isNull()).isFalse();
        JsonNode copy = api.get("/evening-report?as_sent=true", ADMIN).getBody();
        assertThat(copy.get("sent_at").isNull()).isFalse();
        assertThat(copy.get("total").get("sales_minor").asLong()).isEqualTo(4_500);
        byte[] storedPng = TestDatabase.owner()
                .sql("SELECT png FROM retail_evening_reports WHERE tenant_id = ?")
                .param(OPEN)
                .query((rs, n) -> rs.getBytes(1))
                .single();
        assertThat(bytes(api, "/evening-report/picture?as_sent=true", ADMIN, "*")
                        .getBody())
                .isEqualTo(storedPng);
    }

    private static List<String> kinds(List<EveningLines.Point> points) {
        return points.stream().map(EveningLines.Point::kind).toList();
    }

    private List<EveningLines.Point> points(UUID tenant, EveningApi.Report r) {
        return tenantJobs.callAs(
                tenant,
                () -> EveningLines.points(r, new EveningLines.Moment(LocalTime.of(21, 30), Map.of(), false, false)));
    }

    /** The lines on what the real service sends (review of pull request #1379): stock at zero, an edit, a void and a return. */
    @Test
    void theLinesReadTheServicesOwnFormsAndAnEditIsNoCancelledSale() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve-lines", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        user(t, api);
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        assertThat(api.call(
                                HttpMethod.PUT,
                                "/settings/capabilities",
                                Map.of("returns", true),
                                "core.settings.manage",
                                "*",
                                etag == null ? Map.of() : Map.of("If-Match", etag))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        UUID gone = api.product("EVE-ZERO", 1_000, 1_500);
        UUID other = api.product("EVE-MORE", 1_000, 1_500);
        api.stockUp(t.headOffice(), gone, "2");
        api.stockUp(t.headOffice(), other, "50");
        api.stockUp(t.secondBranch(), other, "50");
        assertThat(api.sell(t.headOffice(), "cash", gone, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // A sale typed at the wrong price and corrected: voided and replaced, and never told as cancelled.
        UUID wrong = RetailTestSupport.id(api.sell(t.headOffice(), "cash", other, "2"));
        ResponseEntity<JsonNode> edited = api.postKeyed(
                "/sales/" + wrong + "/edit",
                Map.of(
                        "reason",
                        "Wrong price typed",
                        "lines",
                        List.of(Map.of("line_no", 1, "unit_price_minor", 1_600))),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        EveningApi.Report first = tenantJobs.callAs(t.tenantId(), () -> reports.report(null, false));
        assertThat(first.cancels()).isEmpty();
        assertThat(kinds(points(t.tenantId(), first))).doesNotContain("cancelled");
        assertThat(first.runningOut())
                .anySatisfy(o ->
                        assertThat(o.left()).as("the form the lines must read").isEqualTo("0.000"));
        assertThat(points(t.tenantId(), first))
                .extracting(EveningLines.Point::text)
                .anyMatch(l -> l.startsWith("The app shows no ") && l.endsWith(" left at Head Office."));

        // A sale really cancelled is listed.
        UUID cancelled = RetailTestSupport.id(api.sell(t.headOffice(), "cash", other, "1"));
        assertThat(api.post("/sales/" + cancelled + "/void", Map.of("reason", "Customer left"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        // Everything the second shop sold is taken back: sales of 0, but it did sell.
        UUID back = RetailTestSupport.id(api.sell(t.secondBranch(), "cash", other, "1"));
        String line = api.get("/sales/" + back, ADMIN)
                .getBody()
                .get("lines")
                .get(0)
                .get("id")
                .asString();
        ResponseEntity<JsonNode> returned = api.postKeyed(
                "/sales/" + back + "/returns",
                Map.of(
                        "lines",
                        List.of(Map.of(
                                "sale_line_id", line, "qty", "1", "reason", "defective", "disposition", "restock")),
                        "refund_method",
                        "cash"),
                ADMIN + ",retail.sale.return,retail.cashbook.read",
                "*",
                UUID.randomUUID().toString());
        assertThat(returned.getStatusCode()).as("%s", returned.getBody()).isEqualTo(HttpStatus.CREATED);

        EveningApi.Report second = tenantJobs.callAs(t.tenantId(), () -> reports.report(null, false));
        assertThat(second.cancels())
                .extracting(EveningApi.Cancel::kind)
                .containsExactlyInAnyOrder("cancelled", "returned");
        EveningApi.ShopDay shop = second.shops().stream()
                .filter(x -> x.branchId().equals(t.secondBranch()))
                .findFirst()
                .orElseThrow();
        assertThat(shop.salesMinor()).isZero();
        assertThat(shop.saleCount()).isEqualTo(1);
        List<EveningLines.Point> then = tenantJobs.callAs(
                t.tenantId(),
                () -> EveningLines.points(
                        second,
                        new EveningLines.Moment(
                                LocalTime.of(21, 30), Map.of(t.secondBranch(), 100_000L), false, false)));
        assertThat(then)
                .extracting(EveningLines.Point::text)
                .noneMatch(l -> l.contains("No sales"))
                .anyMatch(l -> l.contains(shop.name()) && l.contains("UGX 0") && l.contains("(UGX 100,000)"));
    }

    /** Last week up to the same time: later sales do not count, and a shop with a sale entered on another day is left out. */
    @Test
    void lastWeekIsReadUpToTheSameTimeOrNotAtAll() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve-hours", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        user(t, api);
        UUID item = api.product("EVE-HOUR", 1_000, 1_500);
        LocalDate day = tenantJobs.callAs(t.tenantId(), reports::today).minusWeeks(1);
        soldAt(t, api, item, t.headOffice(), day, day.atTime(10, 0), 40_000);
        soldAt(t, api, item, t.headOffice(), day, day.atTime(18, 0), 25_000);
        soldAt(t, api, item, t.secondBranch(), day, day.atTime(9, 0), 10_000);
        soldAt(t, api, item, t.secondBranch(), day, day.plusDays(1).atTime(8, 0), 30_000);

        assertThat(tenantJobs.callAs(t.tenantId(), () -> figures.salesUntil(null, day, LocalTime.of(16, 0))))
                .containsExactly(Map.entry(t.headOffice(), 40_000L));
        assertThat(tenantJobs.callAs(t.tenantId(), () -> figures.salesUntil(null, day, LocalTime.of(21, 30))))
                .containsExactly(Map.entry(t.headOffice(), 65_000L));
        // A day with nothing sold is known to be nothing.
        assertThat(tenantJobs.callAs(
                        t.tenantId(), () -> figures.salesUntil(null, day.minusDays(1), LocalTime.of(16, 0))))
                .containsOnly(Map.entry(t.headOffice(), 0L), Map.entry(t.secondBranch(), 0L));
    }

    /** A cash sale of one line dated {@code day} and entered at {@code at}, Kampala time. */
    private static void soldAt(
            TestDatabase.Fixture t,
            RetailTestSupport api,
            UUID item,
            UUID branch,
            LocalDate day,
            java.time.LocalDateTime at,
            long total) {
        UUID id = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_sales (id, tenant_id, branch_id, sale_no, sale_date, payment_method, currency,
                            total_minor, cost_total_minor, paid_minor, status, created_by, created_at)
                        VALUES (?, ?, ?, ?, ?, 'cash', 'UGX', ?, 0, ?, 'completed', ?, ?)
                        """)
                .params(
                        id,
                        t.tenantId(),
                        branch,
                        "EH-" + id.toString().substring(0, 8),
                        java.sql.Date.valueOf(day),
                        total,
                        total,
                        api.userId(),
                        java.sql.Timestamp.from(
                                at.atZone(BusinessClock.DEFAULT_ZONE).toInstant()))
                .update();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_sale_lines (id, tenant_id, sale_id, line_no, product_id, qty, unit_price_minor,
                            unit_cost_minor, line_total_minor, line_cost_minor)
                        VALUES (gen_random_uuid(), ?, ?, 1, ?, 1, ?, 0, ?, 0)
                        """)
                .params(t.tenantId(), id, item, total, total)
                .update();
    }

    /** A day stored but not queued (the queue failed) is queued from what was stored: no new lines, no new drawing. */
    @Test
    void aStoredDayIsQueuedAsStoredWithoutAskingOrDrawingAgain() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_STORED);
        RetailTestSupport api = sales(t);
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_settings (id, tenant_id, enabled, send_at, phones, version)"
                        + " VALUES (?, ?, true, '00:00', '{+256700000043}', 1)")
                .params(UUID.randomUUID(), OPEN_STORED)
                .update();
        java.time.LocalDate today = tenantJobs.callAs(OPEN_STORED, reports::today);
        EveningApi.Report made = tenantJobs
                .callAs(OPEN_STORED, () -> reports.report(today, false))
                .withLines(List.of("Head Office sold UGX 3,000, a line kept from the first try."));
        byte[] png = {(byte) 0x89, 'P', 'N', 'G', 1, 2, 3};
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_reports (id, tenant_id, business_date, report, png, pdf)"
                        + " VALUES (?, ?, ?, CAST(? AS jsonb), ?, ?)")
                .params(
                        UUID.randomUUID(),
                        OPEN_STORED,
                        java.sql.Date.valueOf(today),
                        mapper.writeValueAsString(made),
                        png,
                        "%PDF-stored".getBytes())
                .update();

        assertThat(tenantJobs.callAs(OPEN_STORED, reports::sendIfDue)).isEqualTo(EveningReportService.Outcome.QUEUED);
        String text = TestDatabase.owner()
                .sql("SELECT params->>'text' FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'")
                .param(OPEN_STORED)
                .query(String.class)
                .single();
        assertThat(text).contains("a line kept from the first try");
        assertThat(bytes(api, "/evening-report/picture?as_sent=true", ADMIN, "*")
                        .getBody())
                .isEqualTo(png);

        // The same day as if an AI had written its line (issue #1378): it shows nowhere, and its files are drawn again.
        TestDatabase.owner()
                .sql("UPDATE retail_evening_reports SET ai_provider = 'gemini' WHERE tenant_id = ?")
                .param(OPEN_STORED)
                .update();
        assertThat(tenantJobs
                        .callAs(OPEN_STORED, () -> reports.report(today, true))
                        .aiLines())
                .isEmpty();
        assertThat(bytes(api, "/evening-report/picture?as_sent=true", ADMIN, "*")
                        .getBody())
                .isNotEqualTo(png)
                .isEqualTo(new EveningPicture().png(made.withLines(List.of())));
    }

    /**
     * The message's link (issue #1307, ADR-204): the address holds only a token, after a #, never a figure or the day; the
     * database keeps its hash; the owner opens it to the day it names; someone with profit in one shop, another business, an
     * unknown token and an expired one are refused.
     */
    @Test
    void theMessageLinksToTheDayForTheOwnerOnly() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_LINK);
        RetailTestSupport api = sales(t);
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_settings (id, tenant_id, enabled, send_at, phones, version)"
                        + " VALUES (?, ?, true, '00:00', '{+256700000044}', 1)")
                .params(UUID.randomUUID(), OPEN_LINK)
                .update();
        java.time.LocalDate today = tenantJobs.callAs(OPEN_LINK, reports::today);
        assertThat(tenantJobs.callAs(OPEN_LINK, reports::sendIfDue)).isEqualTo(EveningReportService.Outcome.QUEUED);
        String text = TestDatabase.owner()
                .sql("SELECT params->>'text' FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'")
                .param(OPEN_LINK)
                .query(String.class)
                .single();
        java.util.regex.Matcher link = java.util.regex.Pattern.compile("(\\S+)#link=([A-Za-z0-9_-]{43})(\\s|$)")
                .matcher(text);
        assertThat(link.find()).as("a link in %s", text).isTrue();
        String address = link.group(1);
        String token = link.group(2);
        assertThat(address)
                .as("the address names the page, nothing of the day")
                .endsWith("/staff/retail/evening-report")
                .doesNotContain("4,500")
                .doesNotContain("4500")
                .doesNotContain(today.toString());
        assertThat(text).contains("works for 7 days");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_links WHERE tenant_id = ? AND token_hash = ?"
                                + " AND business_date = ?")
                        .params(OPEN_LINK, EveningLinks.hash(token), java.sql.Date.valueOf(today))
                        .query(Long.class)
                        .single())
                .as("kept by its hash")
                .isEqualTo(1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_links WHERE token_hash = ?")
                        .param(token)
                        .query(Long.class)
                        .single())
                .as("never the token itself")
                .isZero();

        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_links WHERE tenant_id = ? AND opened_at IS NOT NULL")
                        .param(OPEN_LINK)
                        .query(Long.class)
                        .single())
                .as("not opened yet")
                .isZero();
        ResponseEntity<JsonNode> opened = open(api, token, ADMIN, "*");
        assertThat(opened.getStatusCode()).as("%s", opened.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(opened.getBody().get("business_date").asString()).isEqualTo(today.toString());
        // ADR-204 decision 3 (issue #1313): the opening is stamped on the link and audited with the day, never the
        // token.
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_links WHERE tenant_id = ? AND opened_at IS NOT NULL")
                        .param(OPEN_LINK)
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        List<String> audited = TestDatabase.owner()
                .sql(
                        "SELECT data::text FROM audit_log WHERE tenant_id = ? AND action = 'retail.evening_report.link_opened'")
                .param(OPEN_LINK)
                .query(String.class)
                .list();
        assertThat(audited)
                .singleElement()
                .satisfies(data -> assertThat(data)
                        .contains(today.toString())
                        .contains("\"number_key\"")
                        .doesNotContain(token)
                        .doesNotContain("700000044"));

        ResponseEntity<JsonNode> oneShop =
                open(api, token, ADMIN, t.headOffice().toString());
        assertThat(oneShop.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(oneShop.getBody().toString()).contains("evening_report_owner_only");
        assertThat(open(api, token, RetailTestSupport.SALES, "*").getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);

        TestDatabase.Fixture other = TestDatabase.tenant("retail-eve", false, true, OPEN_LINK_OTHER);
        ResponseEntity<JsonNode> elsewhere = open(new RetailTestSupport(http, other), token, ADMIN, "*");
        assertThat(elsewhere.getStatusCode()).as("another business").isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(elsewhere.getBody().toString()).contains("evening_link_unknown");
        String unknown = "A".repeat(43);
        assertThat(open(api, unknown, ADMIN, "*").getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        TestDatabase.owner()
                .sql("UPDATE retail_evening_links SET expires_at = TIMESTAMPTZ '2000-01-01 00:00Z' WHERE tenant_id = ?")
                .param(OPEN_LINK)
                .update();
        ResponseEntity<JsonNode> expired = open(api, token, ADMIN, "*");
        assertThat(expired.getStatusCode()).isEqualTo(HttpStatus.GONE);
        assertThat(expired.getBody().toString()).contains("evening_link_expired");

        // Issue #1314: a token that opens nothing is audited as refused (why, never the token), although the request
        // fails; the other business keeps its own.
        List<String> refused = TestDatabase.owner()
                .sql("SELECT data::text FROM audit_log WHERE tenant_id = ? AND action = ? ORDER BY created_at")
                .params(OPEN_LINK, EveningLinks.REFUSED)
                .query(String.class)
                .list();
        assertThat(refused).hasSize(2);
        assertThat(refused.get(0)).contains("unknown").doesNotContain(unknown);
        assertThat(refused.get(1))
                .contains("expired")
                .contains(today.toString())
                .doesNotContain(token);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ?")
                        .params(OPEN_LINK_OTHER, EveningLinks.REFUSED)
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        // Ten refusals in the window, and the next try is 429 without a look at the token.
        for (int i = refused.size(); i < EveningLinks.REFUSALS; i++) {
            assertThat(open(api, unknown, ADMIN, "*").getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        }
        ResponseEntity<JsonNode> tooMany = open(api, token, ADMIN, "*");
        assertThat(tooMany.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(tooMany.getBody().toString()).contains("evening_link_too_many");
    }

    /**
     * Issue #1314: each number on the list gets its own link, kept by the number's key, so the audit can say whose message
     * was opened; a send made again for the same day gives each number the same link and keeps one row per number.
     */
    @Test
    void eachNumberHasItsOwnLinkAndASendMadeAgainKeepsIt() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_LINK_EACH);
        sales(t);
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_settings (id, tenant_id, enabled, send_at, phones, version)"
                        + " VALUES (?, ?, true, '00:00', '{+256700000046,+256700000047}', 1)")
                .params(UUID.randomUUID(), OPEN_LINK_EACH)
                .update();
        java.time.LocalDate today = tenantJobs.callAs(OPEN_LINK_EACH, reports::today);
        assertThat(tenantJobs.callAs(OPEN_LINK_EACH, reports::sendIfDue))
                .isEqualTo(EveningReportService.Outcome.QUEUED);
        List<String> texts = TestDatabase.owner()
                .sql("SELECT params->>'text' FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'"
                        + " ORDER BY recipient")
                .param(OPEN_LINK_EACH)
                .query(String.class)
                .list();
        assertThat(texts).hasSize(2);
        java.util.regex.Pattern pattern = java.util.regex.Pattern.compile("#link=([A-Za-z0-9_-]{43})");
        List<String> tokens = texts.stream()
                .map(text -> {
                    java.util.regex.Matcher m = pattern.matcher(text);
                    assertThat(m.find()).as("a link in %s", text).isTrue();
                    return m.group(1);
                })
                .toList();
        assertThat(tokens.get(0)).isNotEqualTo(tokens.get(1));
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(DISTINCT number_key) FROM retail_evening_links WHERE tenant_id = ?"
                                + " AND number_key IS NOT NULL")
                        .param(OPEN_LINK_EACH)
                        .query(Long.class)
                        .single())
                .isEqualTo(2);

        // The send made again for the same day (a retry after a failure): the same links, still one row per number.
        java.util.Map<String, String> again = tenantJobs.callAs(
                OPEN_LINK_EACH,
                () -> new TransactionTemplate(transactions)
                        .execute(status -> links.make(today, List.of("+256700000046", "+256700000047"))));
        assertThat(again.values())
                .allSatisfy(url -> assertThat(tokens).contains(url.substring(url.indexOf("#link=") + 6)));
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_links WHERE tenant_id = ?")
                        .param(OPEN_LINK_EACH)
                        .query(Long.class)
                        .single())
                .isEqualTo(2);
    }

    /**
     * Issue #1313: a link that cannot be made costs the link, never the evening report. The message goes without the link
     * line, the failure is audited for the operator's monitor, and the day counts as sent.
     */
    @Test
    void theReportStillGoesWhenItsLinkCannotBeMade() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-eve", false, true, OPEN_NO_LINK);
        sales(t);
        TestDatabase.owner()
                .sql("INSERT INTO retail_evening_settings (id, tenant_id, enabled, send_at, phones, version)"
                        + " VALUES (?, ?, true, '00:00', '{+256700000045}', 1)")
                .params(UUID.randomUUID(), OPEN_NO_LINK)
                .update();
        // make() needs a transaction (MANDATORY) and the transaction proxy sits in front of the spy, so the stub is
        // recorded inside one.
        new TransactionTemplate(transactions)
                .executeWithoutResult(status -> doThrow(
                                new org.springframework.dao.DataAccessResourceFailureException("test: no link today"))
                        .when(links)
                        .make(any(), any()));
        try {
            assertThat(tenantJobs.callAs(OPEN_NO_LINK, reports::sendIfDue))
                    .isEqualTo(EveningReportService.Outcome.QUEUED);
        } finally {
            reset(links);
        }
        String text = TestDatabase.owner()
                .sql("SELECT params->>'text' FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'")
                .param(OPEN_NO_LINK)
                .query(String.class)
                .single();
        assertThat(text)
                .contains("evening report")
                .contains("UGX 4,500")
                .doesNotContain("#link=")
                .doesNotContain("Open this report");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ?")
                        .params(OPEN_NO_LINK, EveningReportService.LINK_FAILED)
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_evening_links WHERE tenant_id = ?")
                        .param(OPEN_NO_LINK)
                        .query(Long.class)
                        .single())
                .isZero();
        assertThat(tenantJobs.callAs(OPEN_NO_LINK, reports::sendIfDue))
                .as("the day counts as sent")
                .isEqualTo(EveningReportService.Outcome.DONE_TODAY);
    }

    static ResponseEntity<JsonNode> open(RetailTestSupport api, String token, String permissions, String branches) {
        return api.call(
                HttpMethod.POST, "/evening-report/link", Map.of("token", token), permissions, branches, Map.of());
    }

    static void user(TestDatabase.Fixture t, RetailTestSupport api) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', 'Test Owner', ?, 'active')")
                .params(api.userId(), t.tenantId(), "owner-" + api.userId() + "@example.test")
                .update();
    }

    /** The test owner as an administrator of the business, so the notices of a change reach them. */
    static void administrator(TestDatabase.Fixture t, RetailTestSupport api) {
        TestDatabase.owner()
                .sql("INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, branch_id, granted_by)"
                        + " VALUES (?, ?, ?, 'tenant_admin', NULL, ?)")
                .params(UUID.randomUUID(), t.tenantId(), api.userId(), api.userId())
                .update();
    }

    static Map<String, Object> body(boolean enabled, List<String> phones, String password) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("enabled", enabled);
        body.put("send_at", "21:30");
        body.put("phones", phones);
        body.put("branch_ids", null);
        body.put("ai_lines", true);
        body.put("password", password);
        return body;
    }

    static ResponseEntity<JsonNode> put(
            RetailTestSupport api, String etag, boolean enabled, List<String> phones, String password) {
        return api.call(
                HttpMethod.PUT,
                "/evening-report/settings",
                body(enabled, phones, password),
                OWNER,
                "*",
                Map.of("If-Match", etag));
    }

    ResponseEntity<byte[]> bytes(RetailTestSupport api, String path, String permissions, String branches) {
        return http.exchange(
                RetailTestSupport.BASE + path,
                HttpMethod.GET,
                new HttpEntity<>(api.headers(permissions, branches, Map.of())),
                byte[].class);
    }

    ResponseEntity<JsonNode> relay(HttpMethod method, String path, Object body, String token) {
        HttpHeaders h = new HttpHeaders();
        if (token != null) {
            h.add("X-Relay-Token", token);
        }
        h.setContentType(MediaType.APPLICATION_JSON);
        return http.exchange("/api/v1/channels/whatsapp" + path, method, new HttpEntity<>(body, h), JsonNode.class);
    }
}
