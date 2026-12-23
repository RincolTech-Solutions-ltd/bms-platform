package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiNotice;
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
import com.rincoltech.bms.lending.loans.LoanFixtures;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Made-up loan books built through the staff routes, day by day with the clock on that day (issue #1377), for the tests of what the
 * assistant tells of them.
 */
public abstract class LendingBookFixtures extends LoanFixtures {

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

    /** The assistant on or off, under the notice of now. */
    void assistant(boolean on) {
        assistant(on, AiNotice.forModules(true, false).acceptedAs());
    }

    /** @param accepted the notice the business's administrator accepted, as it is stored; null for none ever */
    void assistant(boolean on, String accepted) {
        TestDatabase.owner().sql("""
                        UPDATE tenant_settings
                           SET settings = settings || jsonb_build_object('module_groups',
                                   coalesce(settings->'module_groups', '{}'::jsonb)
                                   || jsonb_build_object('ai', jsonb_build_object('enabled', ?::boolean,
                                       'acknowledged_text_version', ?::text)))
                         WHERE tenant_id = ?
                        """).params(on, accepted, t.tenantId()).update();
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
}
