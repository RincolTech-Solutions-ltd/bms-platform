package com.rincoltech.bms.lending.insights;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.core.ledger.LedgerPosting;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.lending.insights.GoldenModel.Alloc;
import com.rincoltech.bms.lending.insights.GoldenModel.Pos;
import com.rincoltech.bms.lending.insights.GoldenModel.Txn;
import com.rincoltech.bms.lending.seed.internal.LendingSeeder;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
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
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * How my lending is doing (issue #1256, ADR-199, FR-INS-12 to FR-INS-15, FR-AIA-13) on the fabricated lending year of the
 * insights golden tests, with the clock pinned at 2026-10-08 (Kampala). Every figure is checked against the raw rows summed
 * with plain loops ({@link GoldenModel}), none of the code under test: the grouped interest, fees and penalties equal the
 * allocation rows of the repayments, PAR30 the principal of the loans more than 30 days late, and write-offs and expenses
 * are taken off the net. One business never sees another's; without {@code lending.reports.portfolio} every route is
 * refused; a person of one branch sees that branch as "yours". The explainer goes through the AI gate with figures only,
 * no member's name, phone or ID number and no loan number, is kept for the same figures, and falls back to our own choice
 * when an answer is not a choice of what was offered. The recording stub stands in for the provider.
 */
@Import(LendingPerformanceIT.FixedClock.class)
@TestPropertySource(
        properties = {
            "bms.ai.provider=recording",
            "bms.ai.model=lending-explain-test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=500000",
            "bms.ai.tenant-daily-cost-micro=50000000"
        })
class LendingPerformanceIT extends IntegrationTest {

    static final Instant NOW = Instant.parse("2026-10-08T10:00:00Z");
    static final LocalDate TODAY = LocalDate.of(2026, 10, 8);
    static final String PERF = "/api/v1/lending/performance";
    static final String READER = "lending.reports.portfolio";

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock fixedClock() {
            return Clock.fixed(NOW, ZoneOffset.UTC);
        }
    }

    static final TestDatabase.Fixture A = TestDatabase.tenant("lendperf", true);
    static final TestDatabase.Fixture OTHER = TestDatabase.tenant("lendperf-b", true);

    @DynamicPropertySource
    static void allowList(DynamicPropertyRegistry registry) {
        registry.add("bms.ai.enabled-tenants", () -> A.tenantId().toString());
    }

    static GoldenModel model;

    @Autowired
    TestRestTemplate http;

    @Autowired
    LendingSeeder seeder;

    @Autowired
    TenantJobs tenantJobs;

    @Autowired
    LedgerPosting ledger;

    @Autowired
    PlatformTransactionManager txManager;

    @Autowired
    LlmClient llm;

    @Autowired
    AiSettings ai;

    final UUID owner = UUID.randomUUID();

    @BeforeEach
    void seededOnce() {
        ((RecordingLlmClient) llm).reset();
        user(A, owner);
        if (model != null) {
            return;
        }
        seeder.seed(A.slug(), new LendingSeeder.Options(true, 1));
        model = GoldenModel.load(A.tenantId());
    }

    static void user(TestDatabase.Fixture t, UUID id) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', 'Test Staff 01', ?, 'active') ON CONFLICT DO NOTHING")
                .params(id, t.tenantId(), "staff-" + id + "@example.test")
                .update();
    }

    HttpHeaders as(TestDatabase.Fixture t, UUID user, String permissions, String branches) {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        h.add("X-Dev-User-Id", user.toString());
        h.add("X-Dev-Permissions", permissions);
        h.add("X-Dev-Branch-Ids", branches);
        return h;
    }

    JsonNode get(String path) {
        return get(A, path, READER, "*");
    }

    JsonNode get(TestDatabase.Fixture t, String path, String permissions, String branches) {
        ResponseEntity<JsonNode> r = http.exchange(
                PERF + path, HttpMethod.GET, new HttpEntity<>(as(t, owner, permissions, branches)), JsonNode.class);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    ResponseEntity<JsonNode> explain(LocalDate from, LocalDate to) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("from", from.toString());
        body.put("to", to.toString());
        return http.exchange(
                PERF + "/explain", HttpMethod.POST, new HttpEntity<>(body, as(A, owner, READER, "*")), JsonNode.class);
    }

    // ---- The golden recomputation ---------------------------------------------------------------

    static boolean in(LocalDate d, LocalDate from, LocalDate to) {
        return !d.isBefore(from) && !d.isAfter(to);
    }

    /** Interest, fees, penalties, recovered, written off and cash collected of a range, from the raw rows. */
    static long[] golden(LocalDate from, LocalDate to, Predicate<UUID> branch) {
        long[] out = new long[6];
        for (Alloc a : model.allocs) {
            Txn t = model.txns.get(a.appliesTo());
            if (t == null || !t.type().equals("repayment") || !in(t.valueDate(), from, to)) {
                continue;
            }
            if (!branch.test(model.loans.get(t.loan()).branch())) {
                continue;
            }
            switch (a.component()) {
                case "interest" -> out[0] += a.amount();
                case "fee" -> out[1] += a.amount();
                case "penalty" -> out[2] += a.amount();
                default -> {}
            }
        }
        for (Txn t : model.txns.values()) {
            if (model.reversed.contains(t.id())
                    || !in(t.valueDate(), from, to)
                    || !branch.test(model.loans.get(t.loan()).branch())) {
                continue;
            }
            switch (t.type()) {
                case "fee_upfront" -> out[1] += t.amount();
                case "recovery" -> {
                    out[3] += t.amount();
                    out[5] += t.amount();
                }
                case "write_off" -> out[4] += t.amount();
                case "repayment" -> out[5] += t.amount();
                default -> {}
            }
        }
        return out;
    }

    /** The expenses of a range as the ledger holds them: expense accounts but write-offs, entries not from retail. */
    static long expenses(TestDatabase.Fixture t, LocalDate from, LocalDate to) {
        return TestDatabase.owner()
                .sql("""
                    SELECT coalesce(sum(l.debit - l.credit), 0)
                      FROM journal_lines l
                      JOIN journal_entries e ON e.id = l.entry_id
                      JOIN gl_accounts a ON a.id = l.account_id
                     WHERE e.tenant_id = ? AND a.account_type = 'expense'
                       AND a.system_key IS DISTINCT FROM 'loan_write_off_expense'
                       AND e.source_module <> 'retail' AND e.entry_date BETWEEN ? AND ?
                    """)
                .params(t.tenantId(), from, to)
                .query(Long.class)
                .single();
    }

    static void sameAsGolden(JsonNode row, LocalDate from, LocalDate to) {
        long[] g = golden(from, to, b -> true);
        String where = from + " to " + to;
        assertThat(row.get("interest_minor").asLong()).as("interest " + where).isEqualTo(g[0]);
        assertThat(row.get("fees_minor").asLong()).as("fees " + where).isEqualTo(g[1]);
        assertThat(row.get("penalties_minor").asLong()).as("penalties " + where).isEqualTo(g[2]);
        assertThat(row.get("recovered_minor").asLong()).as("recovered " + where).isEqualTo(g[3]);
        assertThat(row.get("written_off_minor").asLong())
                .as("written off " + where)
                .isEqualTo(g[4]);
        assertThat(row.get("collected_minor").asLong()).as("collected " + where).isEqualTo(g[5]);
        assertThat(row.get("gross_minor").asLong()).isEqualTo(g[0] + g[1] + g[2]);
        assertThat(row.get("net_minor").asLong())
                .as("net " + where)
                .isEqualTo(g[0]
                        + g[1]
                        + g[2]
                        + g[3]
                        - g[4]
                        - row.get("expenses_minor").asLong());
    }

    // ---- The drill ----------------------------------------------------------------------------

    @Test
    void frIns13_eachMonthOfTheYearEqualsTheRepaymentRowsOfThatMonth() {
        JsonNode months = get("/periods?grain=month&from=2026-01-01&to=2026-12-31");

        assertThat(months.get("to").asString()).isEqualTo(TODAY.toString());
        // January to October: no month after today.
        assertThat(months.get("rows")).hasSize(10);
        long interest = 0;
        for (JsonNode row : months.get("rows")) {
            LocalDate start = LocalDate.parse(row.get("start").asString());
            LocalDate end = LocalDate.parse(row.get("end").asString());
            sameAsGolden(row, start, end);
            assertThat(row.get("expenses_minor").asLong()).isEqualTo(expenses(A, start, end));
            interest += row.get("interest_minor").asLong();
        }
        assertThat(interest).as("the year collected some interest").isPositive();
        sameAsGolden(months.get("total"), LocalDate.of(2026, 1, 1), TODAY);
    }

    @Test
    void frIns13_theDaysOfAWeekAddUpToTheWeekAndTheYearsStartAtTheFirstRecord() {
        // The week from Monday 28 September 2026: its days in Kampala dates, then the week as one row
        // of September's
        // weeks.
        JsonNode days = get("/periods?grain=day&from=2026-09-28&to=2026-10-04");
        assertThat(days.get("rows")).hasSize(7);
        long dayInterest = 0;
        for (JsonNode d : days.get("rows")) {
            assertThat(d.get("start").asString()).isEqualTo(d.get("end").asString());
            sameAsGolden(
                    d,
                    LocalDate.parse(d.get("start").asString()),
                    LocalDate.parse(d.get("end").asString()));
            dayInterest += d.get("interest_minor").asLong();
        }
        JsonNode weeks = get("/periods?grain=week&from=2026-09-01&to=2026-09-30");
        JsonNode last = weeks.get("rows").get(weeks.get("rows").size() - 1);
        // The week is clipped to September: it starts on its Monday and ends on the 30th.
        assertThat(last.get("start").asString()).isEqualTo("2026-09-28");
        assertThat(last.get("end").asString()).isEqualTo("2026-09-30");
        assertThat(weeks.get("rows").get(0).get("start").asString()).isEqualTo("2026-09-01");

        JsonNode years = get("/periods?grain=year");
        LocalDate first = model.txns.values().stream()
                .map(Txn::valueDate)
                .min(LocalDate::compareTo)
                .orElseThrow();
        assertThat(years.get("rows").get(0).get("start").asString())
                .isEqualTo(first.withDayOfYear(1).toString());
        assertThat(years.get("rows")
                        .get(years.get("rows").size() - 1)
                        .get("end")
                        .asString())
                .isEqualTo(TODAY.toString());
        assertThat(dayInterest).isEqualTo(golden(LocalDate.of(2026, 9, 28), LocalDate.of(2026, 10, 4), b -> true)[0]);
    }

    @Test
    void frIns13_aGrainOutsideTheFourIsRefused() {
        ResponseEntity<JsonNode> r = http.exchange(
                PERF + "/periods?grain=quarter",
                HttpMethod.GET,
                new HttpEntity<>(as(A, owner, READER, "*")),
                JsonNode.class);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("invalid_grain");
    }

    // ---- The cards ----------------------------------------------------------------------------

    @Test
    void frIns12_theCardsHoldTheLivePositionsAndPar30() {
        JsonNode cards = get("/cards");
        List<Pos> live = model.live(TODAY, l -> true);

        JsonNode all = cards.get("together");
        assertThat(cards.get("together_label").asString()).isEqualTo("all");
        assertThat(all.get("principal_outstanding_minor").asLong()).isEqualTo(GoldenModel.po(live));
        assertThat(all.get("par30_minor").asLong()).isEqualTo(GoldenModel.parAmount(live, 30));
        long io = live.stream().mapToLong(Pos::io).sum();
        assertThat(all.get("interest_expected_minor").asLong()).isEqualTo(io);
        assertThat(all.get("to_collect_minor").asLong()).isEqualTo(GoldenModel.po(live) + io);
        assertThat(all.get("active_loans").asLong()).isEqualTo(live.size());
        long borrowers = live.stream()
                .map(p -> model.loans.get(p.loan()).member())
                .distinct()
                .count();
        assertThat(all.get("active_borrowers").asLong()).isEqualTo(borrowers);
        if (GoldenModel.po(live) > 0) {
            assertThat(all.get("par30_bp").asLong())
                    .isEqualTo(Math.floorDiv(
                            GoldenModel.parAmount(live, 30) * 20_000L + GoldenModel.po(live),
                            GoldenModel.po(live) * 2L));
        }
        assertThat(all.get("collected_this_month_minor").asLong())
                .isEqualTo(golden(TODAY.withDayOfMonth(1), TODAY, b -> true)[5]);

        // The branch cards add up to the together card.
        long branchPo = 0;
        for (JsonNode b : cards.get("branches")) {
            branchPo += b.get("principal_outstanding_minor").asLong();
            assertThat(b.get("name").asString()).isNotBlank();
        }
        if (cards.get("branches").size() > 0) {
            assertThat(branchPo)
                    .isEqualTo(all.get("principal_outstanding_minor").asLong());
        }
    }

    @Test
    void frIns12_aPersonOfOneBranchSeesThatBranchAsYours() {
        UUID branch = model.loans.values().iterator().next().branch();
        JsonNode cards = get(A, "/cards", READER, branch.toString());
        List<Pos> live = model.live(TODAY, l -> l.branch().equals(branch));

        assertThat(cards.get("together_label").asString()).isEqualTo("yours");
        assertThat(cards.get("branches")).isEmpty();
        assertThat(cards.get("together").get("principal_outstanding_minor").asLong())
                .isEqualTo(GoldenModel.po(live));
        JsonNode months = get(A, "/periods?grain=month&from=2026-01-01&to=2026-12-31", READER, branch.toString());
        assertThat(months.get("total").get("interest_minor").asLong())
                .isEqualTo(golden(LocalDate.of(2026, 1, 1), TODAY, branch::equals)[0]);
    }

    // ---- The statement ----------------------------------------------------------------------

    @Test
    void frIns14_writeOffsAndTheLendingsExpensesAreTakenOffAndTheShopsAreNot() {
        LocalDate from = LocalDate.of(2026, 10, 1);
        JsonNode before = get("/statement?from=" + from + "&to=" + TODAY).get("figures");

        post(A, "core", "operating_expenses", 50_000, LocalDate.of(2026, 10, 5));
        post(A, "retail", "operating_expenses", 30_000, LocalDate.of(2026, 10, 5));
        JsonNode statement = get("/statement?from=" + from + "&to=" + TODAY);
        JsonNode after = statement.get("figures");

        assertThat(after.get("expenses_minor").asLong())
                .isEqualTo(before.get("expenses_minor").asLong() + 50_000)
                .isEqualTo(expenses(A, from, TODAY));
        assertThat(after.get("net_minor").asLong())
                .isEqualTo(before.get("net_minor").asLong() - 50_000);
        sameAsGolden(after, from, TODAY);
        assertThat(statement.get("expense_kinds").toString()).contains("Operating expenses");
        long arrears =
                model.live(TODAY, l -> true).stream().mapToLong(Pos::arrears).sum();
        assertThat(statement.get("arrears_now_minor").asLong()).isEqualTo(arrears);

        // The whole history: every write-off of the book is taken off.
        JsonNode all = get("/statement").get("figures");
        long writtenOff = model.txns.values().stream()
                .filter(t -> t.type().equals("write_off") && !model.reversed.contains(t.id()))
                .mapToLong(Txn::amount)
                .sum();
        assertThat(all.get("written_off_minor").asLong()).isEqualTo(writtenOff);
        assertThat(all.get("net_minor").asLong())
                .isEqualTo(all.get("gross_minor").asLong()
                        + all.get("recovered_minor").asLong()
                        - writtenOff
                        - all.get("expenses_minor").asLong());
    }

    /** Posts a fabricated expense from cash, as the module named would. */
    void post(TestDatabase.Fixture t, String module, String key, long amount, LocalDate on) {
        post(t, module, account(t, key), amount, on);
    }

    /** Posts a fabricated expense from cash to the expense account given, as the module named would. */
    void post(TestDatabase.Fixture t, String module, UUID expense, long amount, LocalDate on) {
        UUID cash = account(t, "cash_on_hand");
        tenantJobs.callAs(
                t.tenantId(),
                () -> new TransactionTemplate(txManager)
                        .execute(s -> ledger.post(new LedgerPosting.EntryRequest(
                                t.headOffice(),
                                on,
                                "EXP-TEST-" + UUID.randomUUID().toString().substring(0, 8),
                                "Test expense",
                                module,
                                "test_expense",
                                null,
                                null,
                                List.of(
                                        LedgerPosting.Line.debit(expense, Money.of(amount, "UGX")),
                                        LedgerPosting.Line.credit(cash, Money.of(amount, "UGX")))))));
    }

    static UUID account(TestDatabase.Fixture t, String key) {
        return TestDatabase.owner()
                .sql("SELECT id FROM gl_accounts WHERE tenant_id = ? AND system_key = ?")
                .params(t.tenantId(), key)
                .query(UUID.class)
                .single();
    }

    // ---- Isolation and permission ------------------------------------------------------------

    @Test
    void frIns12_anotherBusinessSeesNoneOfThisBook() {
        JsonNode cards = get(OTHER, "/cards", READER, "*");
        assertThat(cards.get("together").get("active_loans").asLong()).isZero();
        assertThat(cards.get("together").get("principal_outstanding_minor").asLong())
                .isZero();
        JsonNode total = get(OTHER, "/periods?grain=month&from=2026-01-01&to=2026-12-31", READER, "*")
                .get("total");
        assertThat(total.get("interest_minor").asLong()).isZero();
        assertThat(total.get("collected_minor").asLong()).isZero();
        assertThat(get(OTHER, "/statement", READER, "*")
                        .get("arrears_now_minor")
                        .asLong())
                .isZero();
    }

    @Test
    void frIns12_withoutTheLendingReportsReadEveryRouteIsRefused() {
        String others = "lending.insights.read,lending.reports.collections,lending.loans.read,lending.advisor.use";
        for (String path : List.of("/cards", "/periods?grain=year", "/statement")) {
            ResponseEntity<JsonNode> r = http.exchange(
                    PERF + path, HttpMethod.GET, new HttpEntity<>(as(A, owner, others, "*")), JsonNode.class);
            assertThat(r.getStatusCode()).as(path).isEqualTo(HttpStatus.FORBIDDEN);
        }
        Map<String, Object> body = Map.of("from", "2026-10-01", "to", "2026-10-08");
        ResponseEntity<JsonNode> r = http.exchange(
                PERF + "/explain", HttpMethod.POST, new HttpEntity<>(body, as(A, owner, others, "*")), JsonNode.class);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    // ---- The explainer ----------------------------------------------------------------------

    void assistantOn() {
        UUID admin = UUID.randomUUID();
        user(A, admin);
        CurrentPrincipal.set(Principal.uniform(admin, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            int version = TenantContext.callAs(A.tenantId(), () -> ai.status().version());
            if (!TenantContext.callAs(A.tenantId(), () -> ai.status().enabled())) {
                TenantContext.callAs(A.tenantId(), () -> ai.enable("ack-v1", version));
            }
        } finally {
            CurrentPrincipal.clear();
        }
    }

    static long calls(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'lending_explain'")
                .params(t.tenantId())
                .query(Long.class)
                .single();
    }

    /** A choice of three points every period has. */
    static final String CHOICE = "{\"points\": ["
            + "{\"point\": \"cash_collected\", \"reasons\": [], \"step\": \"check_instalments_due\"},"
            + " {\"point\": \"net_income\", \"reasons\": [], \"step\": \"none\"},"
            + " {\"point\": \"arrears\", \"reasons\": [], \"step\": \"none\"}]}";

    String sent() {
        StringBuilder out = new StringBuilder();
        for (LlmClient.Request r : ((RecordingLlmClient) llm).requests()) {
            for (LlmClient.Message m : r.messages()) {
                out.append(m.content()).append('\n');
            }
        }
        return out.toString();
    }

    @Test
    void frAia13_theExplainerSendsFiguresOnlyThroughTheGateAndKeepsTheAnswerForTheSameFigures() {
        assistantOn();
        RecordingLlmClient recording = (RecordingLlmClient) llm;
        recording.thenAnswer(new LlmClient.Result(CHOICE, 400, 60, "stop"));
        long before = calls(A);

        ResponseEntity<JsonNode> first = explain(LocalDate.of(2026, 9, 1), LocalDate.of(2026, 9, 30));

        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(first.getBody().get("source").asString()).isEqualTo("ai");
        // Our own sentences: net income first, then the order chosen.
        assertThat(first.getBody().get("sentences")).hasSize(3);
        assertThat(first.getBody().get("sentences").get(0).asString())
                .matches("(Net income|The net loss|The period made a net loss).*");
        assertThat(first.getBody().get("sentences").get(1).asString())
                .startsWith("Cash collected ")
                .endsWith("Next, look at the instalments due in the coming weeks.");
        assertThat(first.getBody().get("compared_from").asString()).isEqualTo("2026-08-01");
        assertThat(first.getBody().get("compared_to").asString()).isEqualTo("2026-08-31");
        assertThat(calls(A)).isEqualTo(before + 1);
        // The fixed instructions first, the figures after them; never a member, a phone, an ID number
        // or a loan number.
        LlmClient.Request request = recording.requests().get(0);
        assertThat(request.messages().get(0).role()).isEqualTo("system");
        assertThat(request.messages().get(1).content()).startsWith("Period: 1 Sep 2026 to 30 Sep 2026.");
        String sent = sent();
        List<String> personal = new ArrayList<>();
        TestDatabase.owner()
                .sql("SELECT full_name, phone_e164, national_id, member_no FROM lending_members WHERE"
                        + " tenant_id = ?")
                .param(A.tenantId())
                .query((rs, n) -> {
                    for (int i = 1; i <= 4; i++) {
                        if (rs.getString(i) != null) {
                            personal.add(rs.getString(i));
                        }
                    }
                    return 0;
                })
                .list();
        TestDatabase.owner()
                .sql("SELECT loan_no FROM lending_loans WHERE tenant_id = ?")
                .param(A.tenantId())
                .query(String.class)
                .list()
                .forEach(personal::add);
        // And no staff name: the officers are letters.
        TestDatabase.owner()
                .sql("SELECT full_name FROM users WHERE tenant_id = ? AND full_name IS NOT NULL")
                .param(A.tenantId())
                .query(String.class)
                .list()
                .forEach(personal::add);
        assertThat(personal).isNotEmpty();
        for (String p : personal) {
            assertThat(sent).doesNotContain(p);
        }
        assertThat(sent).doesNotContainPattern("\\d{6,}");

        // The same figures again: the kept answer, no second call.
        ResponseEntity<JsonNode> again = explain(LocalDate.of(2026, 9, 1), LocalDate.of(2026, 9, 30));
        assertThat(again.getBody().get("kept").asBoolean()).isTrue();
        assertThat(again.getBody().get("sentences")).isEqualTo(first.getBody().get("sentences"));
        assertThat(calls(A)).isEqualTo(before + 1);
        assertThat(recording.requests()).hasSize(1);
    }

    @Test
    void frAia13_anExpenseAccountNamedLikeAPersonNeverReachesTheProvider() {
        // The business names its own accounts: a name like this one is free text and may name a member of staff.
        String name = "Salary - Grace Nakato";
        UUID account = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO gl_accounts (id, tenant_id, code, name, account_type, normal_balance, currency, is_postable)
                        VALUES (?, ?, ?, ?, 'expense', 'debit', 'UGX', true)
                        """)
                .params(account, A.tenantId(), "T" + account.toString().substring(0, 8), name)
                .update();
        post(A, "core", account, 50_000_000, LocalDate.of(2026, 7, 10));
        assistantOn();
        RecordingLlmClient recording = (RecordingLlmClient) llm;
        recording.thenAnswer(new LlmClient.Result(CHOICE, 400, 60, "stop"));

        ResponseEntity<JsonNode> r = explain(LocalDate.of(2026, 7, 1), LocalDate.of(2026, 7, 31));

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(recording.requests()).hasSize(1);
        String sent = sent();
        assertThat(sent).doesNotContain(name).doesNotContain("Grace").doesNotContain("Nakato");
        // The screen still names the account by its own name, with its 50,000,000 among the July expenses.
        JsonNode statement = get("/statement?from=2026-07-01&to=2026-07-31");
        long total = 0;
        long named = 0;
        for (JsonNode kind : statement.get("expense_kinds")) {
            total += kind.get("amount_minor").asLong();
            if (kind.get("name").asString().equals(name)) {
                named += kind.get("amount_minor").asLong();
            }
        }
        assertThat(named).isEqualTo(50_000_000);
        long july = statement.get("figures").get("expenses_minor").asLong();
        assertThat(total).isEqualTo(july);
        // And what was sent holds that same total, this account's money in it.
        assertThat(sent.lines().filter(l -> l.startsWith("expenses: ")))
                .singleElement()
                .asString()
                .contains(Money.display(july, "UGX"));
    }

    @Test
    void frAia17_anAnswerInTheModelsOwnWordsIsNeverShown() {
        assistantOn();
        ((RecordingLlmClient) llm)
                .thenAnswer(new LlmClient.Result(
                        "{\"sentences\": [\"Net income was UGX 987,654,321.\", \"Arrears fell.\","
                                + " \"Lending grew.\"]}",
                        400,
                        60,
                        "stop"));

        JsonNode r =
                explain(LocalDate.of(2026, 8, 1), LocalDate.of(2026, 8, 31)).getBody();

        assertThat(r.get("source").asString()).isEqualTo("template");
        assertThat(r.get("reason").asString()).isEqualTo("unavailable");
        assertThat(r.get("sentences").size()).isBetween(3, 5);
        assertThat(r.get("sentences").get(0).asString())
                .matches("(Net income|The net loss|The period made a net loss).*");
        assertThat(r.toString()).doesNotContain("987,654,321").doesNotContain("Lending grew");
    }

    @Test
    void frAia13_withTheAssistantOffTheTemplateIsShownAndNothingIsSent() {
        Map<String, Object> body = Map.of("from", "2026-10-01", "to", "2026-10-08");
        ResponseEntity<JsonNode> r = http.exchange(
                PERF + "/explain",
                HttpMethod.POST,
                new HttpEntity<>(body, as(OTHER, owner, READER, "*")),
                JsonNode.class);

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("source").asString()).isEqualTo("template");
        assertThat(r.getBody().get("reason").asString()).isEqualTo("off");
        assertThat(((RecordingLlmClient) llm).requests()).isEmpty();
        assertThat(calls(OTHER)).isZero();
    }
}
