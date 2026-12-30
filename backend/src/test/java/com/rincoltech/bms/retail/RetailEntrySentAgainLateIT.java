package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Role;
import com.rincoltech.bms.testsupport.KeyOwnership;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import tools.jackson.databind.JsonNode;

/**
 * An entry of the phone that was sent, got no answer and is sent again after its Idempotency-Key was purged (issue #1740).
 * Each kind of entry is recorded, its key is forgotten as the nightly job does after 7 days, and the same request is sent
 * again: it is answered with the entry already recorded and nothing is written a second time. Fabricated names and amounts.
 */
class RetailEntrySentAgainLateIT extends IntegrationTest {

    /** A seller with the till, at the head office only, without the owner's right to an entry older than 7 days. */
    static final String SELLER = RetailTestSupport.SALES + "," + CashbookTestSupport.CASHBOOK_SALES;

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;
    UUID[] expenseItem;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("sent-again-late", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("LATE-1", 600, 1_000);
        cb.api.importedBalance(hq, product, "100");
        expenseItem = cb.categoryWithItem("Test Transport", "Test Fuel", false);
    }

    static Map<String, Object> body(Object... pairs) {
        Map<String, Object> b = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            b.put((String) pairs[i], pairs[i + 1]);
        }
        return b;
    }

    /** The offline block of an entry made {@code ago} before now, the phone last online an hour before that. */
    static Map<String, Object> offline(Duration ago) {
        Instant at = Instant.now().minus(ago);
        return Map.of(
                "occurred_at",
                at.toString(),
                "online_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    static final Duration EIGHT_DAYS = Duration.ofDays(8);

    Map<String, Object> expense(Duration ago) {
        return body(
                "branch_id",
                hq,
                "category_id",
                expenseItem[0],
                "item_id",
                expenseItem[1],
                "amount_minor",
                2_000,
                "offline",
                offline(ago));
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    long rows(String table) {
        return count("SELECT count(*) FROM " + table + " WHERE tenant_id = ?", t.tenantId());
    }

    /** Every record, movement and ledger entry this class can write, by table: equal before and after a second send. */
    Map<String, Long> written() {
        Map<String, Long> all = new LinkedHashMap<>();
        for (String table : List.of(
                "retail_expenses",
                "retail_cash_bankings",
                "retail_cash_withdrawals",
                "retail_usage_reports",
                "retail_transfers",
                "retail_purchases",
                "retail_daily_savings",
                "retail_sale_payments",
                "retail_account_payments",
                "retail_advances",
                "retail_advance_repayments",
                "retail_price_history",
                "retail_products",
                "retail_sales",
                "retail_categories",
                "retail_units",
                "retail_cash_parties",
                "retail_suppliers",
                "retail_customers",
                "retail_stocktakes",
                "retail_stock_movements",
                "journal_entries",
                "approval_requests")) {
            all.put(table, rows(table));
        }
        return all;
    }

    BigDecimal balance(UUID productId) {
        return TestDatabase.owner()
                .sql("SELECT qty FROM retail_stock_balances WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .params(t.tenantId(), hq, productId)
                .query(BigDecimal.class)
                .single();
    }

    /** The statement of V203 that copies the keys still held when it is deployed. */
    static final String COPY = copyOfHeldKeys();

    static String copyOfHeldKeys() {
        try (InputStream in = RetailEntrySentAgainLateIT.class.getResourceAsStream(
                "/db/migration/V203__entries_sent_again_after_seven_days.sql")) {
            String sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            int from = sql.indexOf("WITH held AS");
            return sql.substring(from, sql.indexOf(';', from));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    List<Map<String, Object>> kept(Connection c) {
        return JdbcClient.create(new SingleConnectionDataSource(c, true))
                .sql("SELECT key, principal_id, method, path, record_id, sent::text AS sent, detail::text AS detail"
                        + " FROM recorded_entries"
                        + " WHERE tenant_id = ? ORDER BY key")
                .param(t.tenantId())
                .query()
                .listOfRows();
    }

    /** Which record a key became; what it said is kept in another form for a key the migration copies. */
    static List<Map<String, Object>> records(List<Map<String, Object>> kept) {
        return kept.stream()
                .map(row -> {
                    Map<String, Object> record = new LinkedHashMap<>(row);
                    record.keySet().removeAll(Set.of("sent", "detail"));
                    return record;
                })
                .toList();
    }

    /**
     * The migration finds the record of every held key as the application itself keeps it: the rows of this business are taken
     * away, copied again from the stored answers and compared, and the whole is rolled back. Answers with the copied rows.
     */
    List<Map<String, Object>> theMigrationKeepsTheSame() {
        try (Connection c = TestDatabase.ownerDataSource().getConnection();
                Statement s = c.createStatement()) {
            c.setAutoCommit(false);
            List<Map<String, Object>> written = kept(c);
            s.execute("SET LOCAL bms.allow_mutation = 'on'");
            // Only entries whose stored answer is still held can be copied.
            s.executeUpdate("DELETE FROM recorded_entries r WHERE tenant_id = '" + t.tenantId() + "' AND EXISTS"
                    + " (SELECT 1 FROM idempotency_keys k WHERE k.tenant_id = r.tenant_id AND k.key = r.key)");
            s.executeUpdate(COPY);
            List<Map<String, Object>> copied = kept(c);
            assertThat(records(copied)).isEqualTo(records(written)).isNotEmpty();
            c.rollback();
            return copied;
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    /** From here on the keys are known as the migration copies them, for an entry recorded in the 7 days before it ran. */
    void asCopied(List<Map<String, Object>> copied) {
        try (Connection c = TestDatabase.ownerDataSource().getConnection();
                Statement s = c.createStatement()) {
            c.setAutoCommit(false);
            s.execute("SET LOCAL bms.allow_mutation = 'on'");
            JdbcClient jdbc = JdbcClient.create(new SingleConnectionDataSource(c, true));
            for (Map<String, Object> row : copied) {
                jdbc.sql("UPDATE recorded_entries SET sent = CAST(? AS jsonb), detail = CAST(? AS jsonb)"
                                + " WHERE tenant_id = ? AND key = ?")
                        .params(row.get("sent"), row.get("detail"), t.tenantId(), row.get("key"))
                        .update();
            }
            c.commit();
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    /** What the nightly job does to a key past its 7 days (CoreJobs, core.idempotency-key-purge). */
    List<Map<String, Object>> sevenDaysPass() {
        List<Map<String, Object>> copied = theMigrationKeepsTheSame();
        forgetKeys();
        return copied;
    }

    void forgetKeys() {
        TestDatabase.owner()
                .sql("UPDATE idempotency_keys SET expires_at = now() - interval '1 second' WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
        TestDatabase.owner()
                .sql("DELETE FROM idempotency_keys WHERE tenant_id = ? AND expires_at < now()")
                .param(t.tenantId())
                .update();
    }

    ResponseEntity<JsonNode> post(String path, Object body, String key) {
        return cb.api.postKeyed(path, body, ALL, "*", key);
    }

    static void ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    /** The id of the record an answer names: a sale payment's answer holds it one level down, a Quick add names its item. */
    static String recordOf(JsonNode answer) {
        JsonNode named = answer.has("payment") ? answer.get("payment") : answer;
        return named.path(named.has("id") ? "id" : "product_id").asString();
    }

    /** Sends the entry, lets 7 days pass and sends it again: the same record, said to be answered again, nothing written. */
    void onceHoweverLate(SoftAssertions softly, String path, Map<String, Object> body, Map<String, String> headers) {
        Map<String, String> with = new LinkedHashMap<>(headers);
        with.put("Idempotency-Key", CashbookTestSupport.key());
        ResponseEntity<JsonNode> first = cb.api.call(HttpMethod.POST, path, body, ALL, "*", with);
        ok(first);
        Map<String, Long> before = written();
        List<Map<String, Object>> copied = sevenDaysPass();
        sentAgain(softly, path, body, with, first, before);
        asCopied(copied);
        sentAgain(softly, path, body, with, first, before);
    }

    private void sentAgain(
            SoftAssertions softly,
            String path,
            Map<String, Object> body,
            Map<String, String> with,
            ResponseEntity<JsonNode> first,
            Map<String, Long> before) {
        ResponseEntity<JsonNode> again = cb.api.call(HttpMethod.POST, path, body, ALL, "*", with);

        softly.assertThat(again.getStatusCode())
                .as("%s sent again: %s", path, again.getBody())
                .isEqualTo(first.getStatusCode());
        softly.assertThat(again.getHeaders().getFirst("Idempotent-Replayed"))
                .as("%s sent again", path)
                .isEqualTo("true");
        softly.assertThat(recordOf(again.getBody()))
                .as("%s: the record of the second answer", path)
                .isEqualTo(recordOf(first.getBody()));
        // The phone shows these beside the entry, so a difference with what it holds is seen.
        for (String shown :
                List.of("amount_minor", "principal_minor", "total_minor", "business_date", "purchased_on", "paid_on")) {
            softly.assertThat(again.getBody().get(shown))
                    .as("%s: %s of the second answer", path, shown)
                    .isEqualTo(first.getBody().get(shown));
        }
        // Somebody else's request with the same key is refused, with nothing of the record told (issue #852).
        ResponseEntity<JsonNode> theirs =
                new RetailTestSupport(http, t).call(HttpMethod.POST, path, body, ALL, "*", with);
        softly.assertThatCode(() -> KeyOwnership.refused(theirs, first, path, body))
                .as("%s sent by somebody else", path)
                .doesNotThrowAnyException();
        softly.assertThat(written()).as("%s: rows written", path).isEqualTo(before);
    }

    void onceHoweverLate(SoftAssertions softly, String path, Map<String, Object> body) {
        onceHoweverLate(softly, path, body, Map.of());
    }

    @Test
    void anEntryOfTheTillOrTheStoreIsRecordedOnceHoweverLateItIsSentAgain() {
        SoftAssertions softly = new SoftAssertions();
        onceHoweverLate(softly, "/expenses", expense(EIGHT_DAYS));
        onceHoweverLate(
                softly,
                "/bankings",
                body(
                        "branch_id",
                        hq,
                        "amount_minor",
                        3_000,
                        "reference",
                        "Test slip 01",
                        "offline",
                        offline(EIGHT_DAYS)));
        onceHoweverLate(
                softly,
                "/withdrawals",
                body(
                        "branch_id",
                        hq,
                        "amount_minor",
                        1_000,
                        "purpose",
                        "Test purpose",
                        "offline",
                        offline(EIGHT_DAYS)));
        onceHoweverLate(
                softly,
                "/usage",
                body(
                        "branch_id",
                        hq,
                        "kind",
                        "damaged",
                        "reason",
                        "Test damage",
                        "lines",
                        List.of(Map.of("product_id", product, "qty", "1")),
                        "offline",
                        offline(EIGHT_DAYS)));
        onceHoweverLate(
                softly,
                "/transfers",
                body(
                        "from_branch_id",
                        hq,
                        "to_branch_id",
                        t.secondBranch(),
                        "lines",
                        List.of(Map.of("product_id", product, "qty", "2")),
                        "offline",
                        offline(EIGHT_DAYS)));
        onceHoweverLate(
                softly,
                "/purchases",
                body(
                        "purchased_on",
                        LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(body(
                                "product_id",
                                product,
                                "cost_minor",
                                600,
                                "sell_minor",
                                1_000,
                                "qty_by_branch",
                                List.of(Map.of("branch_id", hq, "qty", "3")))),
                        "offline",
                        offline(EIGHT_DAYS)));
        softly.assertAll();
    }

    /** The temporary id of a new item stops the item from being made twice; its opening stock needs the entry's own id. */
    @Test
    void theStockOfAQuickAddIsAddedOnceHoweverLateItIsSentAgain() {
        SoftAssertions softly = new SoftAssertions();
        onceHoweverLate(
                softly,
                "/quick-add",
                body(
                        "description",
                        "Test Item 1740",
                        "cost_minor",
                        600,
                        "sell_minor",
                        1_000,
                        "qty",
                        "5",
                        "branch_id",
                        hq,
                        "client_ref",
                        UUID.randomUUID().toString(),
                        "offline",
                        offline(EIGHT_DAYS)));
        softly.assertAll();
        assertThat(count("SELECT count(*) FROM retail_stock_balances WHERE tenant_id = ? AND qty = 5", t.tenantId()))
                .isEqualTo(1);
    }

    @Test
    void savingsAreRecordedOnceHoweverLateTheyAreSentAgain() {
        Map<String, Object> offline = offline(EIGHT_DAYS);
        LocalDate day =
                LocalDate.ofInstant(Instant.parse((String) offline.get("occurred_at")), BusinessClock.DEFAULT_ZONE);
        ok(cb.sale(hq, "cash", product, "10", day));
        JsonNode suggestion = cb.get("/savings/suggestion?branch_id=" + hq + "&date=" + day, ALL)
                .getBody();
        SoftAssertions softly = new SoftAssertions();
        onceHoweverLate(
                softly,
                "/savings",
                body(
                        "branch_id",
                        hq,
                        "suggestion_token",
                        suggestion.get("suggestion_token").asString(),
                        "offline",
                        offline));
        softly.assertAll();
    }

    /** The owner lets salespeople record savings (ADR-115). */
    void salespeopleSaveWithTheAmount() {
        UUID owner = Api.staff(t, Api.email("late-owner"), new Role("tenant_admin", null));
        TestDatabase.owner()
                .sql("UPDATE users SET is_owner = true WHERE id = ?")
                .param(owner)
                .update();
        HttpHeaders h = cb.api.headers("core.settings.manage,core.settings.read", "*", Map.of());
        h.set("X-Dev-User-Id", owner.toString());
        int version = http.exchange("/api/v1/settings", HttpMethod.GET, new HttpEntity<>(h), JsonNode.class)
                .getBody()
                .get("version")
                .asInt();
        h.add("If-Match", "\"" + version + "\"");
        ResponseEntity<JsonNode> r = http.exchange(
                "/api/v1/settings",
                HttpMethod.PATCH,
                new HttpEntity<>(Map.of("salespeople_see_savings_amount", true), h),
                JsonNode.class);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    /** The sales staff route has a path of its own, so its own row; what the seller reads back is what a seller may read. */
    @Test
    void savingsOfTheSalesStaffAreRecordedOnceHoweverLateTheyAreSentAgain() {
        salespeopleSaveWithTheAmount();
        Map<String, Object> offline = offline(Duration.ZERO);
        LocalDate day =
                LocalDate.ofInstant(Instant.parse((String) offline.get("occurred_at")), BusinessClock.DEFAULT_ZONE);
        ok(cb.sale(hq, "cash", product, "10", day));
        String seller = RetailTestSupport.SALES;
        RetailTestSupport phone = new RetailTestSupport(http, t);
        ResponseEntity<JsonNode> suggestion = phone.call(
                HttpMethod.GET,
                "/savings/sales-staff/suggestion?branch_id=" + hq + "&date=" + day,
                null,
                seller,
                hq.toString(),
                Map.of());
        ok(suggestion);
        Map<String, Object> savings = body(
                "branch_id",
                hq,
                "suggestion_token",
                suggestion.getBody().get("suggestion_token").asString(),
                "offline",
                offline);
        String key = CashbookTestSupport.key();
        ResponseEntity<JsonNode> first = phone.postKeyed("/savings/sales-staff", savings, seller, hq.toString(), key);
        ok(first);
        Map<String, Long> before = written();
        sevenDaysPass();

        ResponseEntity<JsonNode> again = phone.postKeyed("/savings/sales-staff", savings, seller, hq.toString(), key);

        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        // Nothing more than the first answer showed: a seller never reads the profit.
        assertThat(again.getBody()).isEqualTo(first.getBody());
        KeyOwnership.refused(
                new RetailTestSupport(http, t).postKeyed("/savings/sales-staff", savings, seller, hq.toString(), key),
                first,
                savings);
        assertThat(written()).isEqualTo(before);
    }

    @Test
    void aPaymentAPriceAndAnAdvanceAreRecordedOnceHoweverLateTheyAreSentAgain() {
        String settings = "core.settings.manage";
        String etag =
                cb.api.get("/settings/capabilities", settings).getHeaders().getETag();
        ok(cb.api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("customer_accounts", true),
                settings,
                "*",
                Map.of("If-Match", etag)));
        UUID buyer = RetailTestSupport.id(cb.api.post("/customers", Map.of("name", "Test Buyer 1740"), ALL));
        String soldOn = LocalDate.now(BusinessClock.DEFAULT_ZONE).minusDays(10).toString();
        // Enough stays owed after the first payment for a second one, so only the entry's own id can stop it.
        ResponseEntity<JsonNode> sale = post(
                "/sales",
                body(
                        "branch_id",
                        hq,
                        "sale_date",
                        soldOn,
                        "payment_method",
                        "credit",
                        "customer_id",
                        buyer,
                        "lines",
                        List.of(Map.of("product_id", product, "qty", "9"))),
                CashbookTestSupport.key());
        ok(sale);
        SoftAssertions softly = new SoftAssertions();
        onceHoweverLate(
                softly,
                "/sales/" + RetailTestSupport.id(sale) + "/payments",
                body("amount_minor", 1_000, "method", "cash", "offline", offline(EIGHT_DAYS)));
        Map<String, Object> onAccount =
                body("branch_id", hq, "amount_minor", 1_500, "method", "mobile_money", "offline", offline(EIGHT_DAYS));
        onceHoweverLate(softly, "/customers/" + buyer + "/payments", onAccount);
        ResponseEntity<JsonNode> receipt =
                post("/customers/" + buyer + "/payments", onAccount, CashbookTestSupport.key());
        ok(receipt);
        onceHoweverLate(
                softly,
                "/customers/" + buyer + "/payments/" + RetailTestSupport.id(receipt) + "/reverse",
                body("reason", "Entered by mistake"));

        String version = cb.api.get("/products/" + product, ALL).getHeaders().getETag();
        onceHoweverLate(
                softly,
                "/products/" + product + "/prices",
                body("sell_minor", 1_200, "reason", "Test new price"),
                Map.of("If-Match", version));

        UUID borrower = cb.party("Test Borrower 1740", "owner");
        Map<String, Object> advance = body(
                "branch_id",
                hq,
                "party_id",
                borrower,
                "principal_minor",
                50_000,
                "offline",
                offline(Duration.ofDays(9)));
        onceHoweverLate(softly, "/advances", advance);
        ResponseEntity<JsonNode> given = post("/advances", advance, CashbookTestSupport.key());
        ok(given);
        onceHoweverLate(
                softly,
                "/advances/" + RetailTestSupport.id(given) + "/repayments",
                body("branch_id", hq, "amount_minor", 20_000, "method", "cash", "offline", offline(EIGHT_DAYS)));
        softly.assertAll();
    }

    /** The list adds stock to an item already listed, adds a new item and skips a third row, whose stock must stay in sight. */
    @Test
    void aListOfItemsAddsItsStockOnceAndStillSaysWhichRowWasSkipped() {
        String first = "description,category,unit,qty,cost_price,sell_price\n"
                + "Test Listed Rice,Test Food,Piece,5,4000,5000\nTest Listed Soap,Test Food,Piece,5,2000,2500\n";
        ok(post("/products/import?dry_run=false", Map.of("csv", first, "branch_id", hq), CashbookTestSupport.key()));
        String list = "description,category,unit,qty,cost_price,sell_price,stock_only\n"
                + "Test Listed Rice,Test Food,Piece,8,,,yes\nTest Listed Cup,Test Home,Piece,3,500,800,\n"
                + "Test Listed Soap,Test Food,Piece,24,2000,2500,\n";
        String key = CashbookTestSupport.key();
        Map<String, Object> body = Map.of("csv", list, "branch_id", hq);
        ResponseEntity<JsonNode> sent = post("/products/import?dry_run=false", body, key);
        ok(sent);
        assertThat(outcomes(sent)).containsExactly("stock", "added", "skipped");
        Map<String, Long> before = written();
        List<Map<String, Object>> copied = sevenDaysPass();

        SoftAssertions softly = new SoftAssertions();
        for (boolean asCopied : List.of(false, true)) {
            if (asCopied) {
                asCopied(copied);
            }
            for (String other : List.of(
                    list.replace("Piece,8,", "Piece,80,"),
                    list.replace("Piece,24,", "Piece,25,"),
                    list + "Test Listed Plate,Test Home,Piece,2,500,800,\n",
                    list.substring(0, list.indexOf("Test Listed Soap")))) {
                refusedAsAnother(
                        softly,
                        "/products/import, copied " + asCopied,
                        post("/products/import?dry_run=false", Map.of("csv", other, "branch_id", hq), key));
            }
            ResponseEntity<JsonNode> again = post("/products/import?dry_run=false", body, key);
            softly.assertThat(again.getStatusCode())
                    .as("copied %s: %s", asCopied, again.getBody())
                    .isEqualTo(HttpStatus.OK);
            softly.assertThat(again.getHeaders().getFirst("Idempotent-Replayed"))
                    .isEqualTo("true");
            softly.assertThat(outcomes(again)).containsExactly("stock", "added", "skipped");
            softly.assertThat(written()).isEqualTo(before);
        }
        softly.assertAll();
        KeyOwnership.refused(
                new RetailTestSupport(http, t).postKeyed("/products/import?dry_run=false", body, ALL, "*", key),
                sent,
                body);
    }

    static List<String> outcomes(ResponseEntity<JsonNode> r) {
        List<String> all = new ArrayList<>();
        r.getBody().path("rows").forEach(row -> all.add(row.get("outcome").asString()));
        return all;
    }

    /** What a seller recorded the same day is answered 8 days later too, though a new entry of that age is the owner's only. */
    @Test
    void aSellersEntryRecordedInTimeIsAnsweredAfterSevenDaysToo() {
        String key = CashbookTestSupport.key();
        ResponseEntity<JsonNode> first =
                cb.api.postKeyed("/expenses", expense(Duration.ofMinutes(1)), SELLER, hq.toString(), key);
        ok(first);
        sevenDaysPass();
        ResponseEntity<JsonNode> again = cb.api.postKeyed("/expenses", expense(EIGHT_DAYS), SELLER, hq.toString(), key);
        ok(again);
        assertThat(RetailTestSupport.id(again)).isEqualTo(RetailTestSupport.id(first));
        assertThat(rows("retail_expenses")).isEqualTo(1);
    }

    /** An entry that never reached the server is judged as before: the owner's is recorded on its own day, a seller's refused. */
    @Test
    void anEntryThatNeverReachedTheServerIsJudgedAsBefore() {
        ResponseEntity<JsonNode> sellers =
                cb.api.postKeyed("/expenses", expense(EIGHT_DAYS), SELLER, hq.toString(), CashbookTestSupport.key());
        assertThat(sellers.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(rows("retail_expenses")).isZero();
        ResponseEntity<JsonNode> owners = post("/expenses", expense(Duration.ofDays(20)), CashbookTestSupport.key());
        ok(owners);
        assertThat(owners.getHeaders().getFirst("Idempotent-Replayed")).isNull();
        assertThat(rows("retail_expenses")).isEqualTo(1);
    }

    @Test
    void anEntryVoidedSinceIsAnsweredAsVoidedAndNotRecordedAgain() {
        String key = CashbookTestSupport.key();
        Map<String, Object> entry = expense(EIGHT_DAYS);
        UUID id = RetailTestSupport.id(post("/expenses", entry, key));
        ok(cb.voidIt("/expenses/" + id, "Test mistake", ALL));
        sevenDaysPass();

        ResponseEntity<JsonNode> again = post("/expenses", entry, key);

        ok(again);
        assertThat(rows("retail_expenses")).isEqualTo(1);
        assertThat(RetailTestSupport.id(again)).isEqualTo(id);
        assertThat(again.getBody().get("voided").asBoolean()).isTrue();
    }

    /** Usage undone since is answered as undone, so the phone never shows it as standing. */
    @Test
    void usageUndoneSinceIsAnsweredAsUndone() {
        String key = CashbookTestSupport.key();
        Map<String, Object> usage = body(
                "branch_id",
                hq,
                "kind",
                "damaged",
                "reason",
                "Test damage",
                "lines",
                List.of(Map.of("product_id", product, "qty", "4")),
                "offline",
                offline(Duration.ZERO));
        ResponseEntity<JsonNode> first = post("/usage", usage, key);
        ok(first);
        ok(post(
                "/usage/" + RetailTestSupport.id(first) + "/undo",
                Map.of("reason", "Test mistake"),
                CashbookTestSupport.key()));
        sevenDaysPass();

        ResponseEntity<JsonNode> again = post("/usage", usage, key);

        ok(again);
        assertThat(recordOf(again.getBody())).isEqualTo(recordOf(first.getBody()));
        assertThat(again.getBody().get("undone").asBoolean()).isTrue();
        assertThat(again.getBody().get("lines")).isEqualTo(first.getBody().get("lines"));
        assertThat(balance(product)).isEqualByComparingTo("100");
    }

    // ------------------------------------------------------------------------------- another entry under the same key

    static void refusedAsAnother(SoftAssertions softly, String what, ResponseEntity<JsonNode> answer) {
        softly.assertThat(answer.getStatusCode())
                .as("%s: %s", what, answer.getBody())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        softly.assertThat(answer.getBody().path("code").asString()).as(what).isEqualTo("idempotency_key_reused");
    }

    static Map<String, Object> with(Map<String, Object> entry, String field, Object value) {
        Map<String, Object> changed = new LinkedHashMap<>(entry);
        changed.put(field, value);
        return changed;
    }

    /**
     * A form whose answer was lost keeps its key, and the person may change it before saving again. More than 7 days later each
     * change is refused as another entry, as it is inside them, and nothing is written; the entry as it was first sent is
     * still answered. The same for a key the migration copied.
     */
    void refusedWhenChanged(
            SoftAssertions softly, String path, Map<String, Object> entry, List<Map<String, Object>> changes) {
        String key = CashbookTestSupport.key();
        ResponseEntity<JsonNode> first = post(path, entry, key);
        ok(first);
        for (Map<String, Object> changed : changes) {
            refusedAsAnother(softly, path + " inside the 7 days " + changed, post(path, changed, key));
        }
        Map<String, Long> before = written();
        List<Map<String, Object>> copied = sevenDaysPass();
        for (boolean asCopied : List.of(false, true)) {
            if (asCopied) {
                asCopied(copied);
            }
            for (Map<String, Object> changed : changes) {
                refusedAsAnother(
                        softly, path + (asCopied ? " copied " : " after 7 days ") + changed, post(path, changed, key));
            }
            ResponseEntity<JsonNode> same = post(path, entry, key);
            softly.assertThat(same.getStatusCode())
                    .as("%s unchanged, copied %s: %s", path, asCopied, same.getBody())
                    .isEqualTo(first.getStatusCode());
            softly.assertThat(recordOf(same.getBody())).as(path).isEqualTo(recordOf(first.getBody()));
        }
        softly.assertThat(written()).as("%s: rows written", path).isEqualTo(before);
    }

    @Test
    void anEntryWithAnotherAmountDayOrShopIsRefusedHoweverLate() {
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        SoftAssertions softly = new SoftAssertions();
        Map<String, Object> expense = expense(EIGHT_DAYS);
        expense.remove("offline");
        expense.put("business_date", today.minusDays(2).toString());
        expense.put("date_reason", "Test reason");
        refusedWhenChanged(
                softly,
                "/expenses",
                expense,
                List.of(
                        with(expense, "amount_minor", 20_000),
                        with(expense, "business_date", today.minusDays(3).toString()),
                        with(expense, "business_date", today.minusDays(1).toString())));
        Map<String, Object> banking = body(
                "branch_id",
                hq,
                "amount_minor",
                3_000,
                "business_date",
                today.minusDays(2).toString(),
                "date_reason",
                "Test reason");
        refusedWhenChanged(
                softly,
                "/bankings",
                banking,
                List.of(
                        with(banking, "amount_minor", 30_000),
                        with(banking, "business_date", today.minusDays(1).toString()),
                        with(banking, "branch_id", t.secondBranch())));
        softly.assertAll();
    }

    static Map<String, Object> without(Map<String, Object> entry, String field) {
        Map<String, Object> changed = new LinkedHashMap<>(entry);
        changed.remove(field);
        return changed;
    }

    /** The phone leaves "paid from" out for shop cash, so a change to it is a field that is gone. */
    @Test
    void anExpensePaidFromTheBankThenFromShopCashIsRefusedHoweverLate() {
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        ok(post(
                "/bankings",
                body(
                        "branch_id",
                        hq,
                        "amount_minor",
                        30_000,
                        "business_date",
                        today.minusDays(3).toString(),
                        "date_reason",
                        "Test reason"),
                CashbookTestSupport.key()));
        Map<String, Object> bank = expense(EIGHT_DAYS);
        bank.remove("offline");
        bank.put("business_date", today.minusDays(1).toString());
        bank.put("date_reason", "Test reason");
        bank.put("paid_from", "bank");
        SoftAssertions softly = new SoftAssertions();
        refusedWhenChanged(softly, "/expenses", bank, List.of(without(bank, "paid_from")));
        Map<String, Object> shopCash = without(bank, "paid_from");
        refusedWhenChanged(softly, "/expenses", shopCash, List.of(with(shopCash, "paid_from", "bank")));
        softly.assertAll();
    }

    /** A list bought with cash, then sent as stock the shop already had. */
    @Test
    void aListWhosePaymentWasTakenAwayIsRefusedHoweverLate() {
        Map<String, Object> list = body(
                "csv",
                "description,category,unit,qty,cost_price,sell_price\nTest Paid Rice,Test Food,Piece,5,4000,5000\n",
                "branch_id",
                hq,
                "paid_from",
                "cash");
        String key = CashbookTestSupport.key();
        ok(post("/products/import?dry_run=false", list, key));
        Map<String, Long> before = written();
        forgetKeys();
        SoftAssertions softly = new SoftAssertions();
        refusedAsAnother(softly, "not paid", post("/products/import?dry_run=false", without(list, "paid_from"), key));
        ResponseEntity<JsonNode> same = post("/products/import?dry_run=false", list, key);
        softly.assertThat(same.getStatusCode()).as("%s", same.getBody()).isEqualTo(HttpStatus.OK);
        softly.assertThat(written()).isEqualTo(before);
        softly.assertAll();
    }

    /** The day a person takes away again, for an entry of today, is a change too. */
    @Test
    void anEntryWhoseDayWasTakenAwayIsRefusedHoweverLate() {
        Map<String, Object> entry = expense(EIGHT_DAYS);
        entry.remove("offline");
        entry.put(
                "business_date",
                LocalDate.now(BusinessClock.DEFAULT_ZONE).minusDays(2).toString());
        entry.put("date_reason", "Test reason");
        String key = CashbookTestSupport.key();
        ok(post("/expenses", entry, key));
        forgetKeys();
        entry.remove("business_date");
        SoftAssertions softly = new SoftAssertions();
        refusedAsAnother(softly, "the day taken away", post("/expenses", entry, key));
        softly.assertAll();
        assertThat(rows("retail_expenses")).isEqualTo(1);
    }

    @Test
    void anEntryWithAnotherQuantityOrItemIsRefusedHoweverLate() {
        UUID other = cb.api.product("LATE-3", 600, 1_000);
        cb.api.importedBalance(hq, other, "100");
        SoftAssertions softly = new SoftAssertions();
        Map<String, Object> usage = body(
                "branch_id",
                hq,
                "kind",
                "damaged",
                "reason",
                "Test damage",
                "lines",
                List.of(Map.of("product_id", product, "qty", "1.5")),
                "offline",
                offline(EIGHT_DAYS));
        refusedWhenChanged(
                softly,
                "/usage",
                usage,
                List.of(
                        with(usage, "lines", List.of(Map.of("product_id", product, "qty", "15"))),
                        with(usage, "lines", List.of(Map.of("product_id", other, "qty", "1.5"))),
                        with(usage, "kind", "used")));
        Map<String, Object> transfer = body(
                "from_branch_id",
                hq,
                "to_branch_id",
                t.secondBranch(),
                "lines",
                List.of(Map.of("product_id", product, "qty", "2"), Map.of("product_id", other, "qty", "3")),
                "offline",
                offline(EIGHT_DAYS));
        refusedWhenChanged(
                softly,
                "/transfers",
                transfer,
                List.of(with(
                        transfer,
                        "lines",
                        List.of(Map.of("product_id", product, "qty", "3"), Map.of("product_id", other, "qty", "3")))));
        Map<String, Object> delivery = delivery("3");
        refusedWhenChanged(
                softly,
                "/purchases",
                delivery,
                List.of(
                        with(delivery, "lines", delivery("30").get("lines")),
                        with(delivery, "payment_method", "mobile_money")));
        Map<String, Object> added = body(
                "description",
                "Test Item 1740",
                "cost_minor",
                600,
                "sell_minor",
                1_000,
                "qty",
                "5",
                "branch_id",
                hq,
                "client_ref",
                UUID.randomUUID().toString(),
                "offline",
                offline(EIGHT_DAYS));
        refusedWhenChanged(
                softly,
                "/quick-add",
                added,
                List.of(
                        with(added, "qty", "50"),
                        with(added, "branch_id", t.secondBranch()),
                        with(added, "paid_from", "cash")));
        UUID counted = uncounted();
        Map<String, Object> count = countOf(counted, "90", EIGHT_DAYS);
        refusedWhenChanged(
                softly,
                "/stocktakes",
                count,
                List.of(with(count, "lines", countOf(counted, "9", EIGHT_DAYS).get("lines"))));
        softly.assertAll();
    }

    Map<String, Object> delivery(String qty) {
        return body(
                "purchased_on",
                LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                "payment_method",
                "cash",
                "lines",
                List.of(body(
                        "product_id",
                        product,
                        "cost_minor",
                        600,
                        "sell_minor",
                        1_000,
                        "qty_by_branch",
                        List.of(Map.of("branch_id", hq, "qty", qty)))),
                "offline",
                offline(EIGHT_DAYS));
    }

    /** Compared is what was sent, never the record as it is now: a price changed again since is still the same entry sent again. */
    @Test
    void anEntryWhoseRecordWasChangedSinceIsStillTheSameEntry() {
        String prices = "/products/" + product + "/prices";
        String version = cb.api.get("/products/" + product, ALL).getHeaders().getETag();
        Map<String, Object> entry = body("sell_minor", 1_200, "reason", "Test new price");
        Map<String, String> headers = Map.of("If-Match", version, "Idempotency-Key", CashbookTestSupport.key());
        ResponseEntity<JsonNode> first = cb.api.call(HttpMethod.POST, prices, entry, ALL, "*", headers);
        ok(first);
        ok(cb.api.call(
                HttpMethod.POST,
                prices,
                body("sell_minor", 1_300, "reason", "Test newer price"),
                ALL,
                "*",
                Map.of("If-Match", first.getHeaders().getETag(), "Idempotency-Key", CashbookTestSupport.key())));
        List<Map<String, Object>> copied = sevenDaysPass();
        SoftAssertions softly = new SoftAssertions();
        for (boolean asCopied : List.of(false, true)) {
            if (asCopied) {
                asCopied(copied);
            }
            ResponseEntity<JsonNode> again = cb.api.call(HttpMethod.POST, prices, entry, ALL, "*", headers);
            softly.assertThat(again.getStatusCode().is2xxSuccessful())
                    .as("copied %s: %s", asCopied, again.getBody())
                    .isTrue();
            softly.assertThat(again.getBody().path("sell_minor").asLong())
                    .as("the price as it is now")
                    .isEqualTo(1_300);
            refusedAsAnother(
                    softly,
                    "another price, copied " + asCopied,
                    cb.api.call(HttpMethod.POST, prices, with(entry, "sell_minor", 1_250), ALL, "*", headers));
        }
        softly.assertAll();
    }

    /** Two sends of one key at the same moment, before it is recorded and again after 7 days: one record, one row of its key. */
    @Test
    void oneKeySentTwiceAtOnceIsRecordedOnce() throws Exception {
        String key = CashbookTestSupport.key();
        Map<String, Object> entry = expense(EIGHT_DAYS);
        Set<String> records = new LinkedHashSet<>();
        for (int fresh : List.of(1, 0)) {
            List<ResponseEntity<JsonNode>> answers = new ArrayList<>();
            try (ExecutorService two = Executors.newFixedThreadPool(2)) {
                CyclicBarrier together = new CyclicBarrier(2);
                Callable<ResponseEntity<JsonNode>> send = () -> {
                    together.await();
                    return post("/expenses", entry, key);
                };
                for (Future<ResponseEntity<JsonNode>> answer : two.invokeAll(List.of(send, send))) {
                    answers.add(answer.get());
                }
            }
            answers.forEach(RetailEntrySentAgainLateIT::ok);
            answers.forEach(a -> records.add(recordOf(a.getBody())));
            assertThat(answers.stream()
                            .filter(a -> a.getHeaders().getFirst("Idempotent-Replayed") == null)
                            .count())
                    .as("answers that recorded the entry")
                    .isEqualTo(fresh);
            sevenDaysPass();
        }
        assertThat(records).hasSize(1);
        assertThat(rows("retail_expenses")).isEqualTo(1);
        assertThat(rows("recorded_entries")).isEqualTo(1);
    }

    /** A first try that failed left nothing of its key, so the same entry sent again is recorded, once. */
    @Test
    void anEntryWhoseFirstTryWasRolledBackIsRecordedWhenItIsSentAgain() {
        String key = CashbookTestSupport.key();
        Map<String, Object> move = body(
                "from_branch_id",
                hq,
                "to_branch_id",
                t.secondBranch(),
                "lines",
                List.of(Map.of("product_id", product, "qty", "150")));
        ResponseEntity<JsonNode> refused = post("/transfers", move, key);
        assertThat(refused.getBody().path("code").asString())
                .as("%s", refused.getBody())
                .isEqualTo("insufficient_stock");
        assertThat(rows("recorded_entries")).isZero();
        assertThat(rows("retail_transfers")).isZero();
        ok(post("/purchases", delivery("100"), CashbookTestSupport.key()));

        ResponseEntity<JsonNode> recorded = post("/transfers", move, key);

        ok(recorded);
        assertThat(recorded.getHeaders().getFirst("Idempotent-Replayed")).isNull();
        sevenDaysPass();
        ResponseEntity<JsonNode> again = post("/transfers", move, key);
        ok(again);
        assertThat(recordOf(again.getBody())).isEqualTo(recordOf(recorded.getBody()));
        assertThat(rows("retail_transfers")).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM recorded_entries WHERE tenant_id = ? AND key = ?", t.tenantId(), key))
                .isEqualTo(1);
    }

    /** One id, one entry: sent to another route after 7 days it is refused, as it is before. */
    @Test
    void theKeyOfAnEntryIsRefusedOnAnotherRouteAfterSevenDays() {
        String key = CashbookTestSupport.key();
        ok(post("/expenses", expense(EIGHT_DAYS), key));
        sevenDaysPass();
        ResponseEntity<JsonNode> other =
                post("/withdrawals", body("branch_id", hq, "amount_minor", 2_000, "purpose", "Test purpose"), key);
        assertThat(other.getStatusCode()).as("%s", other.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(other.getBody().get("code").asString()).isEqualTo("idempotency_key_reused");
        assertThat(rows("retail_cash_withdrawals")).isZero();
    }

    @Test
    void theKeyOfSomeoneElsesEntryStaysRefusedAfterSevenDays() {
        String key = CashbookTestSupport.key();
        Map<String, Object> entry = expense(EIGHT_DAYS);
        ok(post("/expenses", entry, key));
        sevenDaysPass();

        ResponseEntity<JsonNode> theirs = new RetailTestSupport(http, t).postKeyed("/expenses", entry, ALL, "*", key);

        assertThat(rows("retail_expenses")).isEqualTo(1);
        assertThat(theirs.getStatusCode()).as("%s", theirs.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(theirs.getBody().get("code").asString()).isEqualTo("idempotency_key_other_user");
    }

    /** An expense that waits for approval is asked for once; approved since, the answer is the expense it became. */
    @Test
    void anExpenseThatWaitsForApprovalIsAskedForOnceHoweverLateItIsSentAgain() {
        TestDatabase.owner()
                .sql("INSERT INTO tenant_settings (id, tenant_id) VALUES (?, ?) ON CONFLICT (tenant_id) DO NOTHING")
                .params(UUID.randomUUID(), t.tenantId())
                .update();
        TestDatabase.owner().sql("""
                        UPDATE tenant_settings SET settings = settings
                               || jsonb_build_object('approval_switches', jsonb_build_object('retail_expense', true))
                               || jsonb_build_object('approval_thresholds_minor', jsonb_build_object('retail_expense', 1000))
                         WHERE tenant_id = ?
                        """).param(t.tenantId()).update();
        String key = CashbookTestSupport.key();
        Map<String, Object> entry = expense(EIGHT_DAYS);
        ResponseEntity<JsonNode> asked = post("/expenses", entry, key);
        assertThat(asked.getStatusCode()).as("%s", asked.getBody()).isEqualTo(HttpStatus.ACCEPTED);
        String approval = asked.getBody().get("approval_id").asString();
        sevenDaysPass();

        ResponseEntity<JsonNode> again = post("/expenses", entry, key);
        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.ACCEPTED);
        assertThat(rows("approval_requests")).as("approvals asked for").isEqualTo(1);
        assertThat(again.getBody().get("approval_id").asString()).isEqualTo(approval);

        ResponseEntity<JsonNode> approved = http.exchange(
                "/api/v1/approvals/" + approval + "/approve",
                HttpMethod.POST,
                new HttpEntity<>(
                        Map.of("note", "Checked"),
                        new RetailTestSupport(http, t)
                                .headers("core.settings.manage,core.approvals.read", "*", Map.of())),
                JsonNode.class);
        ok(approved);
        sevenDaysPass();
        ResponseEntity<JsonNode> after = post("/expenses", entry, key);
        assertThat(after.getStatusCode()).as("%s", after.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(after.getBody().get("id").asString())
                .isEqualTo(approved.getBody().get("subject_id").asString());
        assertThat(rows("retail_expenses")).isEqualTo(1);
        assertThat(rows("approval_requests")).isEqualTo(1);
    }

    /** The kinds that rest on an id of their own (the table of ADR-249): a sale, and a record made under a temporary id. */
    @Test
    void aSaleAndARecordWithATemporaryIdAreThereOnceWithNothingKeptOfTheirKey() {
        UUID category = cb.api.category("Test Shelf 1740");
        UUID unit = cb.api.unit("u-1740");
        Map<String, Map<String, Object>> sent = new LinkedHashMap<>();
        Map<String, Object> sale = body(
                "branch_id",
                hq,
                "payment_method",
                "cash",
                "lines",
                List.of(Map.of("product_id", product, "qty", "2")),
                "client_sale_id",
                UUID.randomUUID());
        sent.put("/sales", sale);
        sent.put(
                "/products",
                body(
                        "description",
                        "Test Lamp 1740",
                        "category_id",
                        category,
                        "unit_id",
                        unit,
                        "cost_minor",
                        600,
                        "sell_minor",
                        1_000));
        sent.put("/categories", body("name", "Test Ropes 1740"));
        sent.put("/units", body("name", "u-1740-coil"));
        sent.put("/cash-parties", body("name", "Test Porter 1740", "kind", "other"));
        sent.put("/suppliers", body("name", "Test Depot 1740"));
        sent.put("/customers", body("name", "Test Client 1740"));
        SoftAssertions softly = new SoftAssertions();
        long kept = rows("recorded_entries");
        sent.forEach((path, body) -> {
            if (body != sale) {
                body.put("client_ref", UUID.randomUUID());
            }
            String key = CashbookTestSupport.key();
            ResponseEntity<JsonNode> first = post(path, body, key);
            ok(first);
            Map<String, Long> before = written();
            forgetKeys();
            ResponseEntity<JsonNode> again = post(path, body, key);
            softly.assertThat(again.getStatusCode().is2xxSuccessful())
                    .as("%s sent again: %s", path, again.getBody())
                    .isTrue();
            softly.assertThat(again.getBody().path("id").asString())
                    .as("%s: the record of the second answer", path)
                    .isEqualTo(first.getBody().path("id").asString());
            softly.assertThat(written()).as("%s: rows written", path).isEqualTo(before);
        });
        softly.assertThat(rows("recorded_entries")).isEqualTo(kept);
        softly.assertAll();
    }

    // ------------------------------------------------------------------------------- the stock count

    /** An item with no stock of anybody else's, which would refuse a count made before it (409 stock_changed_since_count). */
    UUID uncounted() {
        return cb.api.product("LATE-2", 600, 1_000);
    }

    Map<String, Object> countOf(UUID item, String qty, Duration ago) {
        return body(
                "branch_id",
                hq,
                "lines",
                List.of(Map.of("product_id", item, "counted_qty", qty)),
                "commit",
                true,
                "acknowledged",
                List.of(item),
                "offline",
                offline(ago));
    }

    @Test
    void aStockCountIsRecordedOnceHoweverLateItIsSentAgain() {
        UUID counted = uncounted();
        SoftAssertions softly = new SoftAssertions();
        onceHoweverLate(softly, "/stocktakes", countOf(counted, "90", EIGHT_DAYS));
        softly.assertAll();
    }

    /** What the counter recorded after the count was saved stays: the count sent again never sets the stock back. */
    @Test
    void aStockCountSentAgainLateNeverUndoesWhatItsCounterRecordedSince() {
        UUID counted = uncounted();
        String key = CashbookTestSupport.key();
        Map<String, Object> count = countOf(counted, "90", EIGHT_DAYS);
        ok(post("/stocktakes", count, key));
        ok(post(
                "/usage",
                body(
                        "branch_id",
                        hq,
                        "kind",
                        "damaged",
                        "reason",
                        "Test damage",
                        "lines",
                        List.of(Map.of("product_id", counted, "qty", "4"))),
                CashbookTestSupport.key()));
        assertThat(balance(counted)).isEqualByComparingTo("86");
        sevenDaysPass();

        ResponseEntity<JsonNode> again = post("/stocktakes", count, key);

        assertThat(balance(counted)).as("after %s", again.getBody()).isEqualByComparingTo("86");
        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(rows("retail_stocktakes")).isEqualTo(1);
    }

    /** A count that waits for the owner is there once, so its difference is applied once. */
    @Test
    void aStockCountThatWaitsForTheOwnerWaitsOnceAndIsAppliedOnce() {
        UUID counted = uncounted();
        RetailTestSupport counter = new RetailTestSupport(http, t);
        String mayCount = "retail.stocktake.count,retail.stock.read";
        String key = CashbookTestSupport.key();
        Map<String, Object> count = countOf(counted, "90", Duration.ZERO);
        ResponseEntity<JsonNode> first = counter.postKeyed("/stocktakes", count, mayCount, hq.toString(), key);
        ok(first);
        assertThat(first.getBody().get("status").asString()).isEqualTo("waiting");
        sevenDaysPass();
        ResponseEntity<JsonNode> again = counter.postKeyed("/stocktakes", count, mayCount, hq.toString(), key);
        ok(again);

        Set<UUID> waiting = new LinkedHashSet<>(List.of(RetailTestSupport.id(first), RetailTestSupport.id(again)));
        List<HttpStatus> approvals = new ArrayList<>();
        for (UUID id : waiting) {
            approvals.add(HttpStatus.valueOf(post(
                            "/stocktakes/" + id + "/commit",
                            Map.of("acknowledged", List.of(counted)),
                            CashbookTestSupport.key())
                    .getStatusCode()
                    .value()));
        }
        SoftAssertions softly = new SoftAssertions();
        softly.assertThat(waiting).as("counts waiting for the owner").hasSize(1);
        softly.assertThat(balance(counted)).as("approved: %s", approvals).isEqualByComparingTo("90");
        softly.assertAll();
    }
}
