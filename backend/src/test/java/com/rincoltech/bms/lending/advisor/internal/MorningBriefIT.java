package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.insights.InsightsSnapshots;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Asked;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Lent;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Paid;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import com.rincoltech.bms.lending.insights.internal.MorningSamples;
import com.rincoltech.bms.lending.loans.LoanFixtures;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * The morning brief over real books (issue #1377, ADR-215). Each of the made-up businesses of {@link MorningSamples} is built
 * through the staff routes, day by day with the clock on that day: applications, decisions, money out, repayments, an
 * investment. The brief the route answers must be word for word the one the unit test holds the code to.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=4",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=lending-morning-brief-test-model",
            // Every business may switch the assistant on: each test makes its own.
            "bms.ai.enabled-tenants=*"
        })
class MorningBriefIT extends LoanFixtures {

    static final String BRIEF = "/api/v1/lending/advisor/brief";
    static final String OWNER =
            "lending.advisor.use,lending.insights.read,lending.insights.all_officers,lending.members.read,"
                    + "lending.loans.read,lending.loans.approve,lending.investments.read";

    @Autowired
    MovableClock clock;

    @Autowired
    LlmClient llm;

    @Autowired
    TenantJobs tenantJobs;

    @Autowired
    InsightsSnapshots snapshots;

    @Autowired
    PlatformTransactionManager transactions;

    final UUID owner = UUID.randomUUID();
    final UUID appraiser = UUID.randomUUID();
    final UUID manager = UUID.randomUUID();
    final UUID cashier = UUID.randomUUID();
    final Map<String, String> products = new HashMap<>();

    @BeforeEach
    void assistantOn() {
        ((RecordingLlmClient) llm).reset();
        TestDatabase.owner()
                .sql("INSERT INTO tenant_settings (id, tenant_id) VALUES (?, ?) ON CONFLICT (tenant_id) DO NOTHING")
                .params(UUID.randomUUID(), t.tenantId())
                .update();
        assistant(true);
    }

    @AfterEach
    void clockBack() {
        clock.set(MovableClockConfig.BEFORE_MIDNIGHT);
    }

    void assistant(boolean on) {
        TestDatabase.owner().sql("""
                        UPDATE tenant_settings
                           SET settings = settings || jsonb_build_object('module_groups',
                                   coalesce(settings->'module_groups', '{}'::jsonb)
                                   || jsonb_build_object('ai', jsonb_build_object('enabled', ?::boolean)))
                         WHERE tenant_id = ?
                        """).params(on, t.tenantId()).update();
    }

    /** Eight in the morning of the day, in Kampala. */
    void on(LocalDate day) {
        clock.set(day.atTime(8, 0).atZone(BusinessClock.DEFAULT_ZONE).toInstant());
    }

    // ---- A book through the staff routes
    // -------------------------------------------------------------------------------

    JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
        return r.getBody();
    }

    HttpHeaders keyed(UUID user, String perms) {
        HttpHeaders h = as(user, perms, "*", null);
        h.add("Idempotency-Key", "test-" + UUID.randomUUID());
        return h;
    }

    String product(Lent l) {
        return products.computeIfAbsent(l.pattern() + "-" + l.rateBp(), k -> {
            boolean weekly = l.pattern() == Pattern.WEEKLY;
            Map<String, Object> terms = new LinkedHashMap<>();
            terms.put("interest_method", "flat");
            terms.put("interest_rate_bp", l.rateBp());
            terms.put("rate_unit", weekly ? "per_week" : "per_month");
            terms.put("term_unit", weekly ? "week" : "month");
            terms.put("min_term_count", 1);
            terms.put("max_term_count", 24);
            terms.put("default_term_count", 1);
            terms.put("repayment_pattern", l.pattern() == Pattern.ONCE ? "bullet" : "instalments");
            if (l.pattern() != Pattern.ONCE) {
                terms.put("instalment_frequency", weekly ? "weekly" : "monthly");
            }
            terms.put("min_principal_minor", 50_000);
            terms.put("max_principal_minor", 50_000_000);
            terms.put("fees", List.of());
            return ok(send(
                            HttpMethod.POST,
                            "/api/v1/lending/loan-products",
                            as(UUID.randomUUID(), adminPerms, "*", null),
                            Map.of("code", "MB" + products.size(), "name", "Test " + k, "terms", terms)))
                    .get("id")
                    .asString();
        });
    }

    /** An application taken to {@code step} today: submitted, appraised or approved. */
    String application(int borrower, UUID branch, String productId, long principal, int term, String step) {
        String member = member(MadeUpBook.borrower(borrower), "07000000%02d".formatted(borrower), branch, true);
        String loan = ok(apply(member, productId, principal, term)).get("id").asString();
        ok(asOfficer(HttpMethod.POST, LOANS + "/" + loan + "/submit", "\"1\"", null));
        if (!step.equals("submitted")) {
            ok(send(
                    HttpMethod.POST,
                    LOANS + "/" + loan + "/appraisals",
                    as(appraiser, officerPerms, "*", "\"2\""),
                    Map.of("declared_monthly_income_minor", 50_000_000)));
        }
        if (step.equals("approved")) {
            ok(send(
                    HttpMethod.POST,
                    LOANS + "/" + loan + "/decision",
                    as(manager, managerPerms, "*", "\"3\""),
                    Map.of("decision", "approve")));
        }
        // The database's own clock dates these two; the test's clock is on another day.
        Timestamp now = Timestamp.from(clock.instant());
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET created_at = ?, submitted_at = ? WHERE id = ?::uuid")
                .params(now, now, loan)
                .update();
        return loan;
    }

    void approve(JsonNode requested) {
        ok(send(
                HttpMethod.POST,
                "/api/v1/approvals/" + requested.get("approval_request_id").asString() + "/approve",
                as(manager, managerPerms, "*", null),
                Map.of("note", "Checked")));
    }

    String lend(Lent l, UUID branch) {
        String loan = application(l.borrower(), branch, product(l), l.principal(), l.count(), "approved");
        approve(ok(send(
                HttpMethod.POST,
                LOANS + "/" + loan + "/disbursements",
                keyed(cashier, permissionsOf("cashier")),
                Map.of("disbursement_date", l.on().toString(), "payment_method_key", "cash"))));
        return loan;
    }

    /** One thing that happens on a day. */
    record Event(LocalDate day, int order, Runnable what) {}

    void build(MadeUpBook b, UUID branch) {
        List<Event> events = new ArrayList<>();
        Map<Integer, String> ids = new HashMap<>();
        for (int n = 0; n < b.loans.size(); n++) {
            Lent l = b.loans.get(n);
            int key = n;
            events.add(new Event(l.on(), n, () -> ids.put(key, lend(l, branch))));
            for (Paid p : l.paid()) {
                events.add(new Event(
                        p.on(),
                        1000 + n,
                        () -> ok(send(
                                HttpMethod.POST,
                                LOANS + "/" + ids.get(key) + "/repayments",
                                keyed(cashier, permissionsOf("cashier")),
                                Map.of(
                                        "amount_minor", p.minor(),
                                        "value_date", p.on().toString(),
                                        "payment_method_key", "cash")))));
            }
        }
        Lent plain = MadeUpBook.loan(0, 1, 500, Pattern.MONTHLY, 1, b.today);
        for (Asked a : b.asked) {
            events.add(new Event(
                    a.sentOn(), 2000, () -> application(a.borrower(), branch, product(plain), a.minor(), 6, a.step())));
        }
        // Twelve months each: one ends in six days, the others ended before today.
        if (b.investorsMinor > 0) {
            events.add(new Event(b.today.minusYears(1).plusDays(6), 0, () -> invest(b.investorsMinor, 1, branch)));
        }
        for (MadeUpBook.Ended e : b.ended) {
            int n = 2 + b.ended.indexOf(e);
            events.add(new Event(e.on().minusYears(1), n, () -> invest(e.minor(), n, branch)));
        }
        events.sort(java.util.Comparator.comparing(Event::day).thenComparing(Event::order));
        for (Event e : events) {
            on(e.day());
            e.what().run();
        }
        // The night the brief looks back to.
        LocalDate monthAgo = b.today.minusMonths(1);
        tenantJobs.callAs(
                t.tenantId(),
                () -> new TransactionTemplate(transactions).execute(s -> snapshots.backfill(monthAgo, monthAgo)));
        on(b.today);
    }

    /** Twelve months at 12% a year, paid at the end: {@code worth} is 1.12 times what was put in. */
    void invest(long worth, int n, UUID branch) {
        Map<String, Object> terms = new LinkedHashMap<>();
        terms.put("product_type", "fixed_term");
        terms.put("allowed_terms_months", List.of(12));
        terms.put("return_rate_bp", 1200);
        terms.put("return_method", "flat");
        terms.put("payout_frequency", "at_maturity");
        terms.put("min_amount_minor", 100_000);
        terms.put("max_amount_minor", 50_000_000);
        terms.put("early_withdrawal_allowed", false);
        String product = ok(send(
                        HttpMethod.POST,
                        "/api/v1/lending/investment-products",
                        as(UUID.randomUUID(), adminPerms, "*", null),
                        Map.of("code", "MBI" + n, "name", "Test Deposit", "terms", terms)))
                .get("id")
                .asString();
        String investment = ok(send(
                        HttpMethod.POST,
                        "/api/v1/lending/investments",
                        as(officer, officerPerms, "*", null),
                        Map.of(
                                "member_id",
                                member(
                                        "Test Investor %02d".formatted(n),
                                        "07000000%02d".formatted(50 + n),
                                        branch,
                                        true),
                                "product_id",
                                product,
                                "amount_minor",
                                worth * 100 / 112,
                                "term_months",
                                12)))
                .get("id")
                .asString();
        approve(ok(send(
                HttpMethod.POST,
                "/api/v1/lending/investments/" + investment + "/funding",
                keyed(cashier, permissionsOf("cashier")),
                Map.of(
                        "value_date",
                                clock.instant()
                                        .atZone(BusinessClock.DEFAULT_ZONE)
                                        .toLocalDate()
                                        .toString(),
                        "payment_method_key", "cash",
                        "external_reference", "TEST-FUND"))));
    }

    // ---- The brief as the owner gets it
    // --------------------------------------------------------------------------------

    ResponseEntity<JsonNode> brief(String permissions, String branches) {
        return send(HttpMethod.GET, BRIEF, as(owner, permissions, branches, null), null);
    }

    static String told(String name, JsonNode brief) {
        StringBuilder out = new StringBuilder(name);
        for (JsonNode p : brief.get("points")) {
            out.append("\n")
                    .append(p.get("happening").asString())
                    .append(" ")
                    .append(p.get("why").asString());
            out.append(" [").append(p.get("action").asString()).append("]");
        }
        if (!brief.get("summary").asString().isEmpty()) {
            out.append("\n").append(brief.get("summary").asString());
        }
        return out.toString();
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10})
    void aBookBuiltThroughTheRealServicesReadsAsTheSample(int n) {
        MadeUpBook b = MorningSamples.all().get(n);
        build(b, t.headOffice());

        ResponseEntity<JsonNode> r = brief(OWNER, "*");

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getHeaders().getCacheControl()).contains("no-store");
        assertThat(told(b.name, r.getBody())).isEqualTo(MorningSampleTexts.ALL.get(n));
        assertThat(r.getBody().get("label").asString()).isEqualTo("Your morning brief");
        assertThat(r.getBody().get("note").asString()).isEqualTo(BriefReadService.NOTE);
        // No AI is asked and no call is on record.
        assertThat(((RecordingLlmClient) llm).requests()).isEmpty();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
        // Each row list a point opens holds the money the point tells of.
        for (JsonNode p : r.getBody().get("points")) {
            JsonNode link = p.get("link");
            if (!link.get("screen").asString().equals("rows")) {
                continue;
            }
            JsonNode rows = rows(link);
            if (link.get("params").has("max_dpd")) {
                // A narrower list, told by its number of loans: "2 of them fell behind yesterday."
                assertThat(rows.get("rows"))
                        .hasSize(Integer.parseInt(p.get("why").asString().split(" ")[0]));
            } else {
                assertThat(total(link, rows)).as("%s", p).isEqualTo(firstAmount(p, link));
            }
        }
    }

    /** The amount the rows add up to: what is told first, or the "of it" of a narrower list. */
    static long firstAmount(JsonNode p, JsonNode link) {
        String text = p.get("code").asString().equals("late")
                        && link.get("params").get("min_dpd").asString().equals("91")
                ? p.get("why").asString()
                : p.get("happening").asString();
        var m = java.util.regex.Pattern.compile("UGX ([0-9,]+)").matcher(text);
        assertThat(m.find()).isTrue();
        return Long.parseLong(m.group(1).replace(",", ""));
    }

    JsonNode rows(JsonNode link) {
        StringBuilder path = new StringBuilder(
                "/api/v1/lending/insights/tables/" + link.get("table").asString() + "?from="
                        + link.get("from").asString() + "&to=" + link.get("to").asString());
        link.get("params")
                .properties()
                .forEach(e -> path.append("&")
                        .append(e.getKey())
                        .append("=")
                        .append(e.getValue().asString()));
        return ok(send(HttpMethod.GET, path.toString(), as(owner, OWNER, "*", null), null));
    }

    static long total(JsonNode link, JsonNode table) {
        String column = switch (link.get("table").asString()) {
            case "arrears" -> "arrears_minor";
            case "loans_by_status" -> "principal_minor";
            default -> "unpaid_minor";
        };
        int at = -1;
        for (int i = 0; i < table.get("columns").size(); i++) {
            at = table.get("columns").get(i).get("key").asString().equals(column) ? i : at;
        }
        long total = 0;
        for (JsonNode row : table.get("rows")) {
            total += Long.parseLong(row.get(at).asString());
        }
        return total;
    }

    /** Names, branches and doors: each person gets what they may already see, and nothing where the assistant is off. */
    @Test
    void theBriefShowsAPersonOnlyWhatTheyMaySee() {
        build(MorningSamples.all().getFirst(), t.headOffice());

        String named = brief(OWNER, "*").getBody().toString();
        assertThat(named).contains("Test Borrower 01");
        // Without lending.members.read a loan is told by its number.
        String unnamed =
                brief(OWNER.replace("lending.members.read,", ""), "*").getBody().toString();
        assertThat(unnamed).doesNotContain("Test Borrower").contains("on loan LN0");
        // Without lending.loans.read no point opens a loan, and without lending.loans.approve nobody is told to decide.
        JsonNode reader = brief("lending.advisor.use,lending.insights.read,lending.insights.all_officers", "*")
                .getBody();
        for (JsonNode p : reader.get("points")) {
            assertThat(p.get("link").get("screen").asString()).isEqualTo("rows");
            assertThat(p.get("action").asString()).doesNotStartWith("Decide");
        }
        // A person of the other branch sees none of these loans, and is told what the brief covers.
        JsonNode other = brief(OWNER, t.secondBranch().toString()).getBody();
        assertThat(other.get("points")).isEmpty();
        assertThat(other.get("summary").asString()).isEqualTo("No loan is running and no application is waiting.");
        assertThat(other.get("note").asString()).endsWith("It covers the branches you can see.");
        // Without lending.insights.all_officers, only their own loans: the officer has them all, this person none.
        JsonNode own = brief("lending.advisor.use,lending.insights.read", "*").getBody();
        assertThat(own.get("points")).isEmpty();
        assertThat(own.get("note").asString()).endsWith("It covers the loans you are the officer for.");
        ResponseEntity<JsonNode> mine =
                send(HttpMethod.GET, BRIEF, as(officer, "lending.advisor.use,lending.insights.read", "*", null), null);
        assertThat(mine.getBody().get("points")).hasSize(3);

        assertThat(brief("lending.insights.read", "*").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(brief("lending.advisor.use", "*").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assistant(false);
        assertThat(brief(OWNER, "*").getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
    }

    /** What the release before stored for today stays in its table and is not shown. */
    @Test
    void aBriefStoredInTheOldWordsIsNotShown() {
        build(MorningSamples.all().get(1), t.headOffice());
        TestDatabase.owner()
                .sql("""
                        INSERT INTO lending_ai_briefs (tenant_id, brief_date, source, summary, points, chips, facts_as_of,
                                                       generated_at, model)
                        VALUES (?, ?, 'model', 'Advisory summary of a fabricated day.',
                                '[{"text": "High priority. PAR 1 (19.0 percent).", "facts": []}]'::jsonb, '[]'::jsonb, ?, now(), 'm')
                        """)
                .params(t.tenantId(), Date.valueOf(MorningSamples.TODAY), Date.valueOf(MorningSamples.TODAY))
                .update();

        JsonNode body = brief(OWNER, "*").getBody();

        assertThat(body.toString())
                .doesNotContain("priority")
                .doesNotContain("PAR")
                .doesNotContain("Advisory summary");
        assertThat(told(MorningSamples.all().get(1).name, body)).isEqualTo(MorningSampleTexts.ALL.get(1));
    }

    /** Issue #1377, the review: nobody is told to decide on an application they sent in, or in a branch where they may not. */
    @Test
    void nobodyIsToldToDecideOnTheirOwnApplicationOrWhereTheyMayNot() {
        build(MorningSamples.all().getFirst(), t.headOffice());

        JsonNode decider = point(brief(OWNER, "*").getBody(), "decide");
        assertThat(decider.get("action").asString()).isEqualTo("Decide on the first one");
        assertThat(decider.get("link").get("screen").asString()).isEqualTo("loan");
        String first = decider.get("link").get("loan_id").asString();
        assertThat(ok(asOfficer(HttpMethod.GET, LOANS + "/" + first, null, null))
                        .get("requested_principal_minor")
                        .asLong())
                .isEqualTo(1_000_000);
        for (UUID own : List.of(officer, appraiser)) {
            JsonNode body =
                    send(HttpMethod.GET, BRIEF, as(own, OWNER, "*", null), null).getBody();
            assertThat(point(body, "decide").get("action").asString()).isEqualTo("Ask for a decision");
        }
        String noRight = OWNER.replace("lending.loans.approve,", "");
        assertThat(point(brief(noRight, "*").getBody(), "decide").get("action").asString())
                .isEqualTo("Ask for a decision");
    }

    /** Issue #1401: the late total of the brief and of Home's Lending card, for one branch, the other, and all of them. */
    @Test
    void theBriefAndTheHomeCardCountTheSameBranches() {
        LocalDate today = MorningSamples.TODAY;
        LocalDate lent = today.minusDays(50);
        on(lent);
        lend(MadeUpBook.loan(1, 1_000_000, 500, Pattern.MONTHLY, 1, lent), t.headOffice());
        lend(MadeUpBook.loan(2, 400_000, 500, Pattern.MONTHLY, 1, lent), t.secondBranch());
        on(today);

        long here = late("?branch_id=" + t.headOffice());
        long there = late("?branch_id=" + t.secondBranch());
        long all = late("");

        assertThat(here).isEqualTo(1_050_000);
        assertThat(there).isEqualTo(420_000);
        assertThat(all).isEqualTo(here + there);
        assertThat(brief("?branch_id=" + t.secondBranch()).get("note").asString())
                .endsWith("It covers only the branch chosen.");
        assertThat(brief("").get("note").asString()).isEqualTo(BriefReadService.NOTE);
        assertThat(brief("").get("covers").get("every").asBoolean()).isTrue();
        assertThat(brief("?branch_id=" + t.secondBranch())
                        .get("covers")
                        .get("count")
                        .asInt())
                .isEqualTo(1);
        // A loan officer's card says the loans are their own.
        assertThat(ok(send(HttpMethod.GET, LOANS + "/summary", as(owner, OWNER, "*", null), null))
                        .get("covers")
                        .get("people")
                        .asString())
                .isEqualTo("own");
    }

    JsonNode brief(String query) {
        return ok(send(HttpMethod.GET, BRIEF + query, as(owner, OWNER, "*", null), null));
    }

    /** The late total both say. */
    long late(String query) {
        JsonNode point = point(brief(query), "late");
        var told = java.util.regex.Pattern.compile("UGX ([0-9,]+)")
                .matcher(point.get("happening").asString());
        assertThat(told.find()).isTrue();
        long minor = Long.parseLong(told.group(1).replace(",", ""));
        assertThat(ok(send(
                                HttpMethod.GET,
                                LOANS + "/summary" + query,
                                as(owner, OWNER + ",lending.collections.all_officers", "*", null),
                                null))
                        .get("in_arrears_minor")
                        .asLong())
                .isEqualTo(minor);
        return minor;
    }

    static JsonNode point(JsonNode brief, String code) {
        for (JsonNode p : brief.get("points")) {
            if (p.get("code").asString().equals(code)) {
                return p;
            }
        }
        throw new AssertionError("no point " + code + " in " + brief);
    }
}
