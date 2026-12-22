package com.rincoltech.bms.lending.watch.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Loans to watch on a real database (issue #1154, ADR-193; FR-INS-10, FR-INS-11). One business per family of checks,
 * each with a planted pattern and, beside it, loans that must stay quiet: borrowers starting to slip, a bad month of
 * loans, an officer's collections against the business's, cash receipts reversed and back dated, and the risky
 * patterns. A clean book gives the empty list; another business and a branch outside the caller's scope see nothing; a
 * caller without {@code lending.reports.portfolio} is refused. The weekly note goes through the AI assistant's gate,
 * counted in {@code ai_calls} with purpose {@code loan_watch}, with codes and never a name, phone, ID or loan number;
 * an answer with an invented number is dropped; with the assistant off nothing is read or sent. The recording stub stands
 * in for the provider. Every name, number and amount is fabricated; dates are counted back from the business date.
 */
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=3",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=loan-watch-test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=500000",
            "bms.ai.tenant-daily-cost-micro=50000000"
        })
class LoanWatchIT extends IntegrationTest {

    static final TestDatabase.Fixture SLIP = TestDatabase.tenant("watch-slip", true);
    static final TestDatabase.Fixture TREND = TestDatabase.tenant("watch-trend", true);
    static final TestDatabase.Fixture OFFICERS = TestDatabase.tenant("watch-officer", true);
    static final TestDatabase.Fixture CASH = TestDatabase.tenant("watch-cash", true);
    static final TestDatabase.Fixture RISK = TestDatabase.tenant("watch-risk", true);
    static final TestDatabase.Fixture CLEAN = TestDatabase.tenant("watch-clean", true);
    static final TestDatabase.Fixture AI = TestDatabase.tenant("watch-ai", true);
    static final TestDatabase.Fixture REFUSED = TestDatabase.tenant("watch-refused", true);
    static final TestDatabase.Fixture REJECTED = TestDatabase.tenant("watch-rejected", true);
    static final TestDatabase.Fixture REMADE = TestDatabase.tenant("watch-remade", true);
    static final TestDatabase.Fixture CAPPED = TestDatabase.tenant("watch-capped", true);
    static final TestDatabase.Fixture OFF = TestDatabase.tenant("watch-off", true);

    static final String READER = "lending.reports.portfolio";
    static final AtomicInteger SEQ = new AtomicInteger();

    /** Names and numbers no request to a model may carry. */
    static final String CANARY_OFFICER = "Canary Officer Zq";

    static final String CANARY_MEMBER = "Canary Borrower Zq";
    static final String CANARY_LOAN = "LNCANARY01";

    @DynamicPropertySource
    static void allowList(DynamicPropertyRegistry registry) {
        registry.add(
                "bms.ai.enabled-tenants",
                () -> AI.tenantId() + "," + REFUSED.tenantId() + "," + CAPPED.tenantId() + "," + REJECTED.tenantId()
                        + "," + REMADE.tenantId());
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    LlmClient llm;

    @Autowired
    AiSettings ai;

    @Autowired
    TenantJobs tenantJobs;

    @Autowired
    WeeklyNotes weeklyNotes;

    @Autowired
    BusinessClock clock;

    RecordingLlmClient recording;

    static LocalDate today;
    static boolean planted;
    static RuntimeException plantFailure;
    static UUID slipA;
    static UUID slipB;
    static UUID slipC;
    static UUID riskChain;
    static UUID riskAbove;
    static UUID riskNoGuarantor;
    static UUID riskMember;
    static UUID aiLoan;

    @BeforeEach
    void plantOnce() {
        recording = (RecordingLlmClient) llm;
        recording.reset();
        if (plantFailure != null) {
            throw new IllegalStateException("the fixtures failed to plant", plantFailure);
        }
        if (planted) {
            return;
        }
        // Planted once: a second attempt would repeat every unique key (loan_no, member_no, gl_periods,
        // entry_no).
        try {
            plantAll();
        } catch (RuntimeException e) {
            plantFailure = e;
            throw e;
        }
        planted = true;
    }

    void plantAll() {
        today = clock.today(ZoneId.of("Africa/Kampala"));
        plantSlipping();
        plantTrend();
        plantOfficers();
        plantCash();
        plantRisk();
        plantClean();
        aiLoan = plantFirstMiss(AI, CANARY_LOAN, CANARY_OFFICER, CANARY_MEMBER);
        plantFirstMiss(REFUSED, "LNREF0001", "Test Officer 21", "Test Borrower 21");
        plantFirstMiss(CAPPED, "LNCAP0001", "Test Officer 22", "Test Borrower 22");
        plantFirstMiss(REJECTED, "LNREJ0001", "Test Officer 23", "Test Borrower 23");
        plantFirstMiss(REMADE, "LNREM0001", "Test Officer 24", "Test Borrower 24");
        plantFirstMiss(OFF, "LNOFF0001", "Test Officer 23", "Test Borrower 23");
        for (TestDatabase.Fixture t : List.of(AI, REFUSED, CAPPED, REJECTED, REMADE)) {
            assistantOn(t);
        }
    }

    // ---- 1. Borrowers starting to slip
    // ---------------------------------------------------------------------------

    void plantSlipping() {
        TestDatabase.Fixture t = SLIP;
        UUID officer = user(t, "Test Officer 01");
        UUID product = product(t, "Slip Product", 100_000_000, false);
        // A: two instalments paid on time, then the latest missed; its last instalment is more than 30
        // days away.
        slipA = loan(t, product, t.headOffice(), officer, "LNSLIPA", "active", 75, 600_000);
        item(t, slipA, 1, -46, 100_000, 100_000, -46);
        item(t, slipA, 2, -32, 100_000, 100_000, -33);
        item(t, slipA, 3, -4, 100_000, 0, null);
        item(t, slipA, 4, 10, 100_000, 0, null);
        item(t, slipA, 5, 40, 100_000, 0, null);
        item(t, slipA, 6, 70, 100_000, 0, null);
        // B: paid on time, then 2 days late, then 5 days late.
        slipB = loan(t, product, t.headOffice(), officer, "LNSLIPB", "active", 64, 600_000);
        item(t, slipB, 1, -50, 100_000, 100_000, -50);
        item(t, slipB, 2, -36, 100_000, 100_000, -34);
        item(t, slipB, 3, -22, 100_000, 100_000, -17);
        item(t, slipB, 4, 8, 100_000, 0, null);
        item(t, slipB, 5, 38, 100_000, 0, null);
        item(t, slipB, 6, 68, 100_000, 0, null);
        // C: finishes in 10 days with 900,000 of 1,000,000 still owed.
        slipC = loan(t, product, t.headOffice(), officer, "LNSLIPC", "active", 60, 1_000_000);
        item(t, slipC, 1, -30, 100_000, 100_000, -30);
        item(t, slipC, 2, 10, 900_000, 0, null);
        // D: clean, its balance well under half of what was lent.
        UUID d = loan(t, product, t.headOffice(), officer, "LNSLIPD", "active", 44, 500_000);
        item(t, d, 1, -30, 100_000, 100_000, -30);
        item(t, d, 2, -16, 100_000, 100_000, -16);
        item(t, d, 3, -2, 100_000, 100_000, -2);
        item(t, d, 4, 12, 100_000, 0, null);
        item(t, d, 5, 26, 100_000, 0, null);
    }

    @Test
    void borrowersStartingToSlipAreFoundAndRankedByTheMoneyAtRisk() {
        JsonNode body = watch(SLIP, READER, "*");
        List<JsonNode> findings = list(body.get("findings"));
        assertThat(findings)
                .extracting(f -> f.get("kind").asString())
                .containsExactly("ending_with_balance", "first_miss", "paying_later");
        assertThat(findings)
                .extracting(f -> f.get("link_id").asString())
                .containsExactly(slipC.toString(), slipA.toString(), slipB.toString());
        assertThat(findings)
                .extracting(f -> f.get("at_risk_minor").asLong())
                .containsExactly(900_000L, 400_000L, 300_000L);
        JsonNode ending = findings.get(0);
        assertThat(ending.get("severity").asString()).isEqualTo("high");
        assertThat(ending.get("sentence").asString())
                .isEqualTo("Loan LNSLIPC is due to finish on " + Words.day(today.plusDays(10))
                        + " with UGX 900,000 still owed, 90% of the UGX 1,000,000 lent.");
        assertThat(findings.get(1).get("sentence").asString())
                .isEqualTo("Loan LNSLIPA paid its first 2 instalments on time, then missed the one due "
                        + Words.day(today.minusDays(4)) + ": UGX 100,000 unpaid. UGX 400,000 is still owed.");
        assertThat(findings.get(2).get("sentence").asString())
                .isEqualTo("Loan LNSLIPB paid its last three instalments later each time (on time, 2 days late and"
                        + " 5 days late). UGX 300,000 is still owed.");
        assertThat(findings)
                .allSatisfy(f -> assertThat(f.get("link_kind").asString()).isEqualTo("loan"));
        assertThat(body.toString()).doesNotContain("LNSLIPD");
        assertThat(body.get("more").asInt()).isZero();
        assertThat(body.get("currency").asString()).isEqualTo("UGX");
    }

    // ---- 2. Missed-payment trends
    // --------------------------------------------------------------------------------

    void plantTrend() {
        TestDatabase.Fixture t = TREND;
        UUID officer = user(t, "Test Officer 02");
        UUID bad = product(t, "Trend Product One", 100_000_000, false);
        UUID good = product(t, "Trend Product Two", 100_000_000, false);
        for (int i = 0; i < 4; i++) {
            UUID loan = loan(t, bad, t.headOffice(), officer, "LNTB" + i, "active", 45, 300_000);
            // Three of the four are behind; the fourth paid on time.
            item(t, loan, 1, -10, 100_000, i < 3 ? 0 : 100_000, i < 3 ? null : -10);
        }
        for (int i = 0; i < 10; i++) {
            UUID loan = loan(t, good, t.headOffice(), officer, "LNTG" + i, "active", 100, 300_000);
            item(t, loan, 1, -20, 100_000, 100_000, -20);
        }
    }

    @Test
    void aMonthOfLoansFarBehindTheBusinesssOwnNormIsAMissedPaymentTrend() {
        List<JsonNode> findings = list(watch(TREND, READER, "*").get("findings"));
        List<JsonNode> trends = findings.stream()
                .filter(f -> f.get("kind").asString().equals("vintage_arrears"))
                .toList();
        assertThat(trends).hasSize(1);
        JsonNode trend = trends.get(0);
        assertThat(trend.get("sentence").asString())
                .isEqualTo("Loans of Trend Product One at Head Office given out in "
                        + Words.month(today.minusDays(45).withDayOfMonth(1))
                        + ": 3 of 4 are behind on payments (75%), against 21% of all loans given out in the"
                        + " last 12 months. UGX 300,000 is owed on them.");
        assertThat(trend.get("severity").asString()).isEqualTo("high");
        assertThat(trend.get("check").asString()).isEqualTo("trend");
        assertThat(trend.get("link_kind").asString()).isEqualTo("insights");
        assertThat(trend.get("at_risk_minor").asLong()).isEqualTo(300_000L);
        assertThat(findings.toString()).doesNotContain("Trend Product Two");
    }

    // ---- 3. Officers: facts only
    // ---------------------------------------------------------------------------------

    void plantOfficers() {
        TestDatabase.Fixture t = OFFICERS;
        UUID low = user(t, "Test Officer Low");
        UUID good = user(t, "Test Officer Good");
        UUID product = product(t, "Officer Product", 100_000_000, false);
        for (int i = 0; i < 5; i++) {
            UUID loan = loan(t, product, t.headOffice(), good, "LNOG" + i, "active", 40, 300_000);
            item(t, loan, 1, -10, 100_000, 100_000, -10);
        }
        for (int i = 0; i < 4; i++) {
            UUID loan = loan(t, product, t.headOffice(), low, "LNOL" + i, "active", 40, 300_000);
            item(t, loan, 1, -10, 100_000, i == 0 ? 100_000 : 0, i == 0 ? -10 : null);
        }
        UUID writtenOff = loan(t, product, t.headOffice(), low, "LNOLW", "written_off", 40, 200_000);
        historic(t, writtenOff, "write_off", 200_000, today.minusDays(5));
    }

    @Test
    void anOfficerWellBelowTheBusinessIsDescribedWithFactsOnly() {
        List<JsonNode> findings = list(watch(OFFICERS, READER, "*").get("findings"));
        List<JsonNode> officers = findings.stream()
                .filter(f -> f.get("kind").asString().equals("officer_facts"))
                .toList();
        assertThat(officers).hasSize(1);
        assertThat(officers.get(0).get("sentence").asString())
                .isEqualTo("Test Officer Low collected UGX 100,000 of UGX 400,000 due in the last 4 weeks (25%;"
                        + " the business as a whole 67%). In the same 4 weeks 3 of their loans fell behind"
                        + " and 1 was written off (UGX 200,000).");
        assertThat(officers.get(0).get("at_risk_minor").asLong()).isEqualTo(300_000L);
        assertThat(findings.toString()).doesNotContain("Test Officer Good");
        for (String word : List.of("lazy", "careless", "fraud", "blame", "poor")) {
            assertThat(findings.toString().toLowerCase()).doesNotContain(word);
        }
    }

    // ---- 4. Cash discipline
    // --------------------------------------------------------------------------------------

    void plantCash() {
        TestDatabase.Fixture t = CASH;
        UUID officer = user(t, "Test Officer 04");
        UUID shortDays = user(t, "Test Cashier Short");
        UUID fine = user(t, "Test Cashier Fine");
        UUID late = user(t, "Test Cashier Late");
        UUID product = product(t, "Cash Product", 100_000_000, false);
        UUID loan = loan(t, product, t.headOffice(), officer, "LNCASH", "active", 60, 5_000_000);
        UUID entry = journal(t);
        for (int i = 0; i < 6; i++) {
            UUID receipt = receipt(t, loan, entry, 50_000, -20 + i, shortDays, -20 + i);
            if (i < 3) {
                reversal(t, loan, entry, receipt, 50_000, -19 + i);
            }
        }
        for (int i = 0; i < 10; i++) {
            receipt(t, loan, entry, 50_000, -20 + i, fine, -20 + i);
        }
        for (int i = 0; i < 3; i++) {
            // Dated twelve days ago, entered two days ago.
            receipt(t, loan, entry, 50_000, -12, late, -2);
        }
    }

    @Test
    void cashReceiptsReversedAndBackDatedAreNotedForThePersonWhoRecordedThem() {
        List<JsonNode> findings = list(watch(CASH, READER, "*").get("findings"));
        assertThat(findings.stream()
                        .filter(f -> f.get("check").asString().equals("cash"))
                        .map(f -> f.get("sentence").asString())
                        .toList())
                .containsExactlyInAnyOrder(
                        "Test Cashier Short recorded 6 cash payments in the last 4 weeks and 3 of them (UGX"
                                + " 150,000) were later reversed: 50%, against 16% across the business.",
                        "Test Cashier Late entered 3 cash payments (UGX 150,000) in the last 4 weeks dated 3"
                                + " or more days before the day they were entered, up to 10 days.");
        assertThat(findings.toString()).doesNotContain("Test Cashier Fine");
    }

    // ---- 5. Risky patterns
    // ---------------------------------------------------------------------------------------

    void plantRisk() {
        TestDatabase.Fixture t = RISK;
        UUID officer = user(t, "Test Officer 05");
        UUID plain = product(t, "Risk Product Plain", 100_000_000, false);
        UUID guarded = product(t, "Risk Product Guarded", 1_000_000, true);
        // A loan rescheduled twice: R1 to R2 to R3.
        UUID r1 = loan(t, plain, t.headOffice(), officer, "LNR1", "active", 200, 500_000);
        UUID r2 = loan(t, plain, t.headOffice(), officer, "LNR2", "active", 120, 500_000);
        riskChain = loan(t, plain, t.headOffice(), officer, "LNR3", "active", 50, 500_000);
        restructure(t, r1, r2, -120);
        restructure(t, r2, riskChain, -50);
        item(t, riskChain, 1, 40, 500_000, 0, null);
        // A member with two active loans.
        riskMember = member(t, t.headOffice(), "Test Borrower Two Loans");
        UUID s1 = loanOf(t, plain, t.headOffice(), officer, riskMember, "LNS1", "active", 30, 200_000);
        UUID s2 = loanOf(t, plain, t.headOffice(), officer, riskMember, "LNS2", "active", 20, 300_000);
        item(t, s1, 1, 40, 200_000, 0, null);
        item(t, s2, 1, 40, 300_000, 0, null);
        // Above the product's 1,000,000 limit, and without the guarantor the product asks for.
        riskAbove = loan(t, guarded, t.headOffice(), officer, "LNABOVE", "active", 20, 1_500_000);
        item(t, riskAbove, 1, 40, 1_500_000, 0, null);
        riskNoGuarantor = loan(t, guarded, t.headOffice(), officer, "LNNOGUAR", "active", 20, 800_000);
        item(t, riskNoGuarantor, 1, 40, 800_000, 0, null);
        // The same product with its guarantor: quiet. Guarantors go on a draft
        // (lending_loan_guarantors_guard).
        UUID guaranteed = loan(t, guarded, t.headOffice(), officer, "LNGUAR", "draft", 20, 700_000);
        guarantor(t, guaranteed);
        item(t, guaranteed, 1, 40, 700_000, 0, null);
    }

    @Test
    void riskyPatternsAreFoundAndTheLoansThatFollowTheRulesAreNot() {
        List<JsonNode> findings = list(watch(RISK, READER, "*").get("findings"));
        assertThat(findings.stream()
                        .filter(f -> f.get("check").asString().equals("risk"))
                        .map(f -> f.get("kind").asString() + " "
                                + f.get("link_id").asString())
                        .toList())
                .containsExactlyInAnyOrder(
                        "above_limit " + riskAbove,
                        "no_guarantor " + riskNoGuarantor,
                        "repeat_reschedules " + riskChain,
                        "several_loans " + riskMember);
        String text = findings.toString();
        assertThat(text)
                .contains("Loan LNABOVE was given out at UGX 1,500,000, above the UGX 1,000,000 limit of Risk"
                        + " Product Guarded. UGX 1,500,000 is still owed.")
                .contains("Loan LNNOGUAR has no guarantor recorded, although Risk Product Guarded asks for one.")
                .contains("Loan LNR3 has been rescheduled 2 times; UGX 500,000 is still owed.")
                .contains("Test Borrower Two Loans has 2 active loans at once, owing UGX 500,000 in all.")
                .doesNotContain("Loan LNGUAR ");
        JsonNode member = findings.stream()
                .filter(f -> f.get("kind").asString().equals("several_loans"))
                .findFirst()
                .orElseThrow();
        assertThat(member.get("link_kind").asString()).isEqualTo("member");
    }

    // ---- A clean book, scope and isolation
    // ------------------------------------------------------------------------

    void plantClean() {
        TestDatabase.Fixture t = CLEAN;
        UUID officer = user(t, "Test Officer 06");
        UUID cashier = user(t, "Test Cashier 06");
        UUID product = product(t, "Clean Product", 100_000_000, false);
        UUID entry = journal(t);
        for (int i = 0; i < 3; i++) {
            UUID loan = loan(t, product, t.headOffice(), officer, "LNCLEAN" + i, "active", 44, 300_000);
            item(t, loan, 1, -30, 100_000, 100_000, -30);
            item(t, loan, 2, -16, 100_000, 100_000, -16);
            item(t, loan, 3, 40, 100_000, 0, null);
            receipt(t, loan, entry, 100_000, -30, cashier, -30);
            receipt(t, loan, entry, 100_000, -16, cashier, -16);
        }
    }

    @Test
    void aCleanBookHasNothingToWatch() {
        JsonNode body = watch(CLEAN, READER, "*");
        assertThat(body.get("findings")).isEmpty();
        assertThat(body.get("more").asInt()).isZero();
        assertThat(body.get("note").isNull()).isTrue();
    }

    @Test
    void anotherBusinessAndABranchOutsideTheScopeSeeNothing() {
        // The clean business never sees the slipping business's loans.
        assertThat(watch(CLEAN, READER, "*").toString()).doesNotContain("LNSLIP");
        // A branch manager of the second branch only: every planted loan is at the head office.
        JsonNode branch = watch(SLIP, READER, SLIP.secondBranch().toString());
        assertThat(branch.get("findings")).isEmpty();
        assertThat(branch.get("note").isNull()).isTrue();
        // Without the permission, refused.
        ResponseEntity<JsonNode> refused = get(SLIP, "lending.loans.read", "*");
        assertThat(refused.getStatusCode().value()).isEqualTo(403);
    }

    // ---- The weekly note through the AI assistant's gate
    // ------------------------------------------------------------

    /** The first finding about a loan in other words, as a model may tell it: the same figures, each of the same thing. */
    private String retold(TestDatabase.Fixture t, String loanNo) {
        String sentence = list(watch(t, READER, "*").get("findings"))
                .get(0)
                .get("sentence")
                .asString();
        assertThat(sentence).contains("Loan " + loanNo).contains(" unpaid. ");
        return sentence.replace(" unpaid. ", " unpaid, and ");
    }

    @Test
    void theWeeklyNoteGoesThroughTheGateWithCodesOnlyAndIsShownWithNames() {
        long before = calls(AI);
        String told = retold(AI, CANARY_LOAN);
        recording.thenAnswer(new LlmClient.Result(
                "{\"lines\": [{\"finding\": 1, \"text\": \"" + told.replace(CANARY_LOAN, "L1") + "\"}]}",
                400,
                30,
                "stop"));
        assertThat(tenantJobs.callAs(AI.tenantId(), weeklyNotes::generate)).isEqualTo(WeeklyNotes.Outcome.STORED_MODEL);
        assertThat(calls(AI)).isEqualTo(before + 1);
        assertThat(recording.requests()).hasSize(1);
        LlmClient.Request sent = recording.requests().get(0);
        // The fixed instructions first, so a provider's cache serves them; the findings last.
        assertThat(sent.messages().get(0).role()).isEqualTo("system");
        assertThat(sent.messages().get(0).content()).isEqualTo(WatchWriter.INSTRUCTIONS);
        String all = sent.messages().stream().map(LlmClient.Message::content).reduce("", String::concat);
        assertThat(all).contains("Loan L1");
        assertThat(all)
                .doesNotContain(CANARY_LOAN)
                .doesNotContain(CANARY_OFFICER)
                .doesNotContain(CANARY_MEMBER)
                .doesNotContain("+2567")
                .doesNotContain("CMWTCH")
                .doesNotContain(aiLoan.toString());
        // The call is counted against the caps.
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'loan_watch'"
                                + " AND tokens_counted > 0")
                        .param(AI.tenantId())
                        .query(Long.class)
                        .single())
                .isGreaterThanOrEqualTo(1L);
        // The owner reads it with the real loan number, linked to the loan.
        JsonNode note = watch(AI, READER, "*").get("note");
        assertThat(note.get("lines")).hasSize(1);
        assertThat(note.get("lines").get(0).get("text").asString()).isEqualTo(told);
        assertThat(note.get("lines").get(0).get("link_id").asString()).isEqualTo(aiLoan.toString());
        // Nothing personal is stored: codes and tokens only.
        String stored = TestDatabase.owner()
                .sql("SELECT lines::text || codes::text FROM lending_watch_notes WHERE tenant_id = ?")
                .param(AI.tenantId())
                .query(String.class)
                .single();
        assertThat(stored)
                .doesNotContain(CANARY_LOAN)
                .doesNotContain(CANARY_OFFICER)
                .doesNotContain(CANARY_MEMBER);
        // The week is made once: a second run makes no call.
        assertThat(tenantJobs.callAs(AI.tenantId(), weeklyNotes::generate)).isEqualTo(WeeklyNotes.Outcome.EXISTS);
        assertThat(calls(AI)).isEqualTo(before + 1);
        // A branch manager never gets the all-branches note.
        assertThat(watch(AI, READER, AI.headOffice().toString()).get("note").isNull())
                .isTrue();
    }

    @Test
    void anAnswerWithAnInventedNumberIsDroppedButStillCounted() {
        recording.thenAnswer(new LlmClient.Result(
                "{\"lines\": [{\"finding\": 1, \"text\": \"Loan L1 owes UGX 999,999.\"}]}", 400, 30, "stop"));
        assertThat(tenantJobs.callAs(REFUSED.tenantId(), weeklyNotes::generate))
                .isEqualTo(WeeklyNotes.Outcome.STORED_FACTS);
        // Asked once more (issue #1371), and the rule that refused each answer is on its call's row.
        assertThat(calls(REFUSED)).isEqualTo(2L);
        assertThat(TestDatabase.owner()
                        .sql("SELECT refused_by FROM ai_calls WHERE tenant_id = ?")
                        .param(REFUSED.tenantId())
                        .query(String.class)
                        .list())
                .containsExactlyInAnyOrder("invented_number", "schema");
        assertThat(TestDatabase.owner()
                        .sql("SELECT reason FROM lending_watch_notes WHERE tenant_id = ?")
                        .param(REFUSED.tenantId())
                        .query(String.class)
                        .single())
                .isEqualTo("validation");
        JsonNode body = watch(REFUSED, READER, "*");
        assertThat(body.get("note").isNull()).isTrue();
        assertThat(list(body.get("findings")))
                .extracting(f -> f.get("kind").asString())
                .contains("first_miss");
    }

    /** Issue #1371: a week an earlier edition of the prompt and check refused is made again, once, whatever comes of it. */
    @Test
    void aWeekAnEarlierEditionRefusedIsMadeAgainOnce() {
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_watch_notes (tenant_id, week_of, source, reason, lines, codes, generated_at)
                    VALUES (?, ?, 'facts', 'validation', '[]'::jsonb, '{}'::jsonb, now())
                    """)
                .params(REMADE.tenantId(), WatchService.weekOf(today))
                .update();
        // Neither answer passes: the stub's own text twice.
        assertThat(tenantJobs.callAs(REMADE.tenantId(), weeklyNotes::generate))
                .isEqualTo(WeeklyNotes.Outcome.STORED_FACTS);
        assertThat(calls(REMADE)).isEqualTo(2L);
        for (int i = 0; i < 2; i++) {
            assertThat(tenantJobs.callAs(REMADE.tenantId(), weeklyNotes::generate))
                    .isEqualTo(WeeklyNotes.Outcome.EXISTS);
        }
        assertThat(calls(REMADE)).isEqualTo(2L);
    }

    /**
     * Issue #1363: a week stored as failed because the provider turned the call down is made again by the job, and calls
     * turned down never use up the two calls a day.
     */
    @Test
    void aWeekTheProviderTurnedDownIsMadeAgain() {
        for (int i = 0; i < 3; i++) {
            recording.thenFail(new com.rincoltech.bms.core.ai.LlmException(
                    com.rincoltech.bms.core.ai.LlmException.Kind.BAD_REQUEST, 400, 1));
            assertThat(tenantJobs.callAs(REJECTED.tenantId(), weeklyNotes::generate))
                    .isEqualTo(WeeklyNotes.Outcome.NOT_STORED);
        }
        LocalDate week = WatchService.weekOf(today);
        TestDatabase.owner().sql("""
                        INSERT INTO lending_watch_notes (tenant_id, week_of, source, reason, lines, codes, generated_at)
                        VALUES (?, ?, 'facts', 'bad_request', '[]'::jsonb, '{}'::jsonb, now())
                        """).params(REJECTED.tenantId(), week).update();
        recording.thenAnswer(new LlmClient.Result(
                "{\"lines\": [{\"finding\": 1, \"text\": \""
                        + retold(REJECTED, "LNREJ0001").replace("LNREJ0001", "L1") + "\"}]}",
                400,
                30,
                "stop"));
        assertThat(tenantJobs.callAs(REJECTED.tenantId(), weeklyNotes::generate))
                .isEqualTo(WeeklyNotes.Outcome.STORED_MODEL);
        assertThat(TestDatabase.owner()
                        .sql("SELECT source FROM lending_watch_notes WHERE tenant_id = ?")
                        .param(REJECTED.tenantId())
                        .query(String.class)
                        .list())
                .containsExactly("model");
        assertThat(tenantJobs.callAs(REJECTED.tenantId(), weeklyNotes::generate))
                .isEqualTo(WeeklyNotes.Outcome.EXISTS);
    }

    @Test
    void aBusinessOverItsDailyCapMakesNoCallAndKeepsTheSentences() {
        UUID admin = user(CAPPED, "Test Admin 22");
        CurrentPrincipal.set(Principal.uniform(admin, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            int version =
                    TenantContext.callAs(CAPPED.tenantId(), () -> ai.status().version());
            TenantContext.callAs(CAPPED.tenantId(), () -> ai.setCaps(1L, null, version));
        } finally {
            CurrentPrincipal.clear();
        }
        assertThat(tenantJobs.callAs(CAPPED.tenantId(), weeklyNotes::generate))
                .isEqualTo(WeeklyNotes.Outcome.STORED_FACTS);
        assertThat(recording.requests()).isEmpty();
        assertThat(TestDatabase.owner()
                        .sql("SELECT reason FROM ai_calls WHERE tenant_id = ? AND purpose = 'loan_watch'")
                        .param(CAPPED.tenantId())
                        .query(String.class)
                        .list())
                .containsExactly("tenant_token_cap");
        assertThat(list(watch(CAPPED, READER, "*").get("findings"))).isNotEmpty();
    }

    @Test
    void withTheAssistantOffNothingIsSentOrStored() {
        assertThat(tenantJobs.callAs(OFF.tenantId(), weeklyNotes::generate)).isEqualTo(WeeklyNotes.Outcome.OFF);
        assertThat(recording.requests()).isEmpty();
        assertThat(calls(OFF)).isZero();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM lending_watch_notes WHERE tenant_id = ?")
                        .param(OFF.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
        JsonNode body = watch(OFF, READER, "*");
        assertThat(body.get("note").isNull()).isTrue();
        assertThat(list(body.get("findings"))).isNotEmpty();
    }

    // ---- Helpers
    // ---------------------------------------------------------------------------------------------------

    UUID plantFirstMiss(TestDatabase.Fixture t, String loanNo, String officerName, String memberName) {
        UUID officer = user(t, officerName);
        UUID product = product(t, "Note Product", 100_000_000, false);
        UUID member = member(t, t.headOffice(), memberName);
        UUID loan = loanOf(t, product, t.headOffice(), officer, member, loanNo, "active", 75, 600_000);
        item(t, loan, 1, -46, 100_000, 100_000, -46);
        item(t, loan, 2, -32, 100_000, 100_000, -33);
        item(t, loan, 3, -4, 100_000, 0, null);
        item(t, loan, 4, 40, 100_000, 0, null);
        item(t, loan, 5, 70, 100_000, 0, null);
        item(t, loan, 6, 100, 100_000, 0, null);
        return loan;
    }

    void assistantOn(TestDatabase.Fixture t) {
        UUID admin = user(t, "Test Admin " + SEQ.incrementAndGet());
        CurrentPrincipal.set(Principal.uniform(admin, "staff", Set.of("core.settings.manage"), true, Set.of()));
        try {
            int version = TenantContext.callAs(t.tenantId(), () -> ai.status().version());
            TenantContext.callAs(t.tenantId(), () -> ai.enable("ack-v1", version));
        } finally {
            CurrentPrincipal.clear();
        }
    }

    ResponseEntity<JsonNode> get(TestDatabase.Fixture t, String permissions, String branches) {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        h.add("X-Dev-User-Id", UUID.randomUUID().toString());
        h.add("X-Dev-Permissions", permissions);
        h.add("X-Dev-Branch-Ids", branches);
        return http.exchange("/api/v1/lending/watch", HttpMethod.GET, new HttpEntity<>(h), JsonNode.class);
    }

    JsonNode watch(TestDatabase.Fixture t, String permissions, String branches) {
        ResponseEntity<JsonNode> r = get(t, permissions, branches);
        assertThat(r.getStatusCode().value()).as("%s", r.getBody()).isEqualTo(200);
        return r.getBody();
    }

    static List<JsonNode> list(JsonNode array) {
        List<JsonNode> out = new ArrayList<>();
        array.forEach(out::add);
        return out;
    }

    static long calls(TestDatabase.Fixture t) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ? AND purpose = 'loan_watch'")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    static UUID user(TestDatabase.Fixture t, String name) {
        UUID id = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', ?, ?, 'active')")
                .params(id, t.tenantId(), name, "staff-" + id + "@example.test")
                .update();
        return id;
    }

    static UUID product(TestDatabase.Fixture t, String name, long max, boolean guarantor) {
        UUID product = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO lending_loan_products (id, tenant_id, code, name, status) VALUES (?, ?,"
                        + " ?, ?, 'active')")
                .params(product, t.tenantId(), "W" + SEQ.incrementAndGet(), name)
                .update();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_loan_product_versions (id, tenant_id, product_id, version_no, currency,
                        interest_method, interest_rate_bp, rate_unit, term_unit, min_term_count, max_term_count,
                        default_term_count, repayment_pattern, min_principal_minor, max_principal_minor,
                        requires_guarantor, created_by)
                    VALUES (?, ?, ?, 1, 'UGX', 'flat', 1000, 'per_term', 'month', 1, 1, 1, 'bullet', 1000, ?, ?, ?)
                    """)
                .params(UUID.randomUUID(), t.tenantId(), product, max, guarantor, UUID.randomUUID())
                .update();
        return product;
    }

    static UUID member(TestDatabase.Fixture t, UUID branch, String name) {
        UUID member = UUID.randomUUID();
        int n = SEQ.incrementAndGet();
        // A national id is CM or CF and twelve letters or digits (chapter 6, lending_members).
        String nin = "CMWTCH" + String.format("%08d", n);
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_members (id, tenant_id, branch_id, member_no, full_name, phone_e164, id_type,
                                                 national_id, currency, kyc_status, status, source)
                    VALUES (?, ?, ?, ?, ?, ?, 'nin', ?, 'UGX', 'incomplete', 'active', 'staff')
                    """)
                .params(
                        member,
                        t.tenantId(),
                        branch,
                        "MW" + n,
                        name,
                        "+2567000" + String.format("%05d", n % 100_000),
                        nin)
                .update();
        return member;
    }

    static UUID loan(
            TestDatabase.Fixture t,
            UUID product,
            UUID branch,
            UUID officer,
            String no,
            String status,
            int disbursedDaysAgo,
            long lent) {
        UUID member = member(t, branch, "Test Borrower " + no);
        return loanOf(t, product, branch, officer, member, no, status, disbursedDaysAgo, lent);
    }

    static UUID loanOf(
            TestDatabase.Fixture t,
            UUID product,
            UUID branch,
            UUID officer,
            UUID member,
            String no,
            String status,
            int disbursedDaysAgo,
            long lent) {
        UUID loan = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_loans (id, tenant_id, branch_id, loan_no, member_id, product_version_id,
                        officer_user_id, status, channel, purpose_category, currency, requested_principal_minor,
                        requested_term_count, term_unit, interest_method, interest_rate_bp, rate_unit, repayment_pattern,
                        disbursed_on, principal_disbursed_minor, principal_outstanding_minor, written_off_on)
                    SELECT ?, ?, ?, ?, ?, v.id, ?, ?, 'staff', 'business', 'UGX', ?, 1, 'month', 'flat', 1000,
                           'per_term', 'bullet', ?, ?, ?, CAST(? AS date)
                      FROM lending_loan_product_versions v WHERE v.product_id = ?
                    """)
                .params(
                        loan,
                        t.tenantId(),
                        branch,
                        no,
                        member,
                        officer,
                        status,
                        lent,
                        Date.valueOf(today.minusDays(disbursedDaysAgo)),
                        lent,
                        lent,
                        status.equals("written_off") ? Date.valueOf(today.minusDays(5)) : null,
                        product)
                .update();
        return loan;
    }

    /** One instalment, all principal; a status as the servicing would leave it. Days are counted from today. */
    static void item(TestDatabase.Fixture t, UUID loan, int no, int dueIn, long due, long paid, Integer paidIn) {
        LocalDate dueDate = today.plusDays(dueIn);
        String status;
        if (paid >= due) {
            status = "paid";
        } else if (!dueDate.isBefore(today)) {
            status = "pending";
        } else {
            status = paid > 0 ? "partially_paid" : "overdue";
        }
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_schedule_items (id, tenant_id, loan_id, item_no, due_date, principal_due_minor,
                                                        principal_paid_minor, status, paid_on)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """)
                .params(
                        UUID.randomUUID(),
                        t.tenantId(),
                        loan,
                        no,
                        Date.valueOf(dueDate),
                        due,
                        paid,
                        status,
                        paidIn == null ? null : Date.valueOf(today.plusDays(paidIn)))
                .update();
    }

    /** One balanced fixture journal entry the planted receipts point at, in one statement for the deferred check. */
    static UUID journal(TestDatabase.Fixture t) {
        UUID period = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO gl_periods (id, tenant_id, year, month, status) VALUES (?, ?, ?, ?," + " 'open')")
                .params(period, t.tenantId(), today.getYear(), today.getMonthValue())
                .update();
        UUID entry = UUID.randomUUID();
        TestDatabase.owner()
                .sql("WITH e AS (INSERT INTO journal_entries (id, tenant_id, branch_id, entry_no,"
                        + " entry_date, period_id, reference, source_module, source_type) VALUES (?, ?, ?,"
                        + " 'JE99999998', ?, ?, 'WATCH-FIXTURE', 'test', 'fixture') RETURNING id) INSERT"
                        + " INTO journal_lines (id, tenant_id, entry_id, line_no, account_id, debit,"
                        + " credit, currency) SELECT ?, ?, e.id, 1, ?, 1000, 0, 'UGX' FROM e UNION ALL"
                        + " SELECT ?, ?, e.id, 2, ?, 0, 1000, 'UGX' FROM e")
                .params(
                        entry,
                        t.tenantId(),
                        t.headOffice(),
                        Date.valueOf(today),
                        period,
                        UUID.randomUUID(),
                        t.tenantId(),
                        t.account("cash_on_hand"),
                        UUID.randomUUID(),
                        t.tenantId(),
                        t.account("loans_receivable"))
                .update();
        return entry;
    }

    /** A cash repayment dated {@code valueIn} days from today and entered at noon {@code enteredIn} days from today. */
    static UUID receipt(
            TestDatabase.Fixture t, UUID loan, UUID entry, long amount, int valueIn, UUID by, int enteredIn) {
        UUID id = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_loan_transactions (id, tenant_id, branch_id, loan_id, txn_type, amount_minor,
                        currency, value_date, payment_method_key, journal_entry_id, source, recorded_by, created_at)
                    VALUES (?, ?, ?, ?, 'repayment', ?, 'UGX', ?, 'cash', ?, 'staff', ?, ?)
                    """)
                .params(
                        id,
                        t.tenantId(),
                        t.headOffice(),
                        loan,
                        amount,
                        Date.valueOf(today.plusDays(valueIn)),
                        entry,
                        by,
                        Timestamp.from(today.plusDays(enteredIn)
                                .atTime(12, 0)
                                .atZone(ZoneId.of("Africa/Kampala"))
                                .toInstant()))
                .update();
        return id;
    }

    static void reversal(TestDatabase.Fixture t, UUID loan, UUID entry, UUID original, long amount, int valueIn) {
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_loan_transactions (id, tenant_id, branch_id, loan_id, txn_type, amount_minor,
                        currency, value_date, reverses_txn_id, journal_entry_id, source)
                    VALUES (?, ?, ?, ?, 'reversal', ?, 'UGX', ?, ?, ?, 'staff')
                    """)
                .params(
                        UUID.randomUUID(),
                        t.tenantId(),
                        t.headOffice(),
                        loan,
                        amount,
                        Date.valueOf(today.plusDays(valueIn)),
                        original,
                        entry)
                .update();
    }

    /** A transaction from a paper register (no journal), such as a write-off of a written-off loan. */
    static void historic(TestDatabase.Fixture t, UUID loan, String type, long amount, LocalDate on) {
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_loan_transactions (id, tenant_id, branch_id, loan_id, txn_type, amount_minor,
                        currency, value_date, source, is_historic)
                    VALUES (?, ?, ?, ?, ?, ?, 'UGX', ?, 'staff', true)
                    """)
                .params(UUID.randomUUID(), t.tenantId(), t.headOffice(), loan, type, amount, Date.valueOf(on))
                .update();
    }

    /** {@code from} was moved into {@code to} on the day {@code daysIn} from today. */
    static void restructure(TestDatabase.Fixture t, UUID from, UUID to, int daysIn) {
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET restructured_from_loan_id = ? WHERE id = ?")
                .params(from, to)
                .update();
        TestDatabase.owner()
                .sql("""
                    UPDATE lending_loans SET status = 'restructured', restructured_to_loan_id = ?, restructured_on = ?,
                           restructure_kind = 'restructure'
                     WHERE id = ?
                    """)
                .params(to, Date.valueOf(today.plusDays(daysIn)), from)
                .update();
    }

    /** A guarantor on a draft loan, then the loan moves to active, as disbursement would leave it. */
    static void guarantor(TestDatabase.Fixture t, UUID loan) {
        UUID member = member(t, t.headOffice(), "Test Guarantor " + SEQ.incrementAndGet());
        TestDatabase.owner()
                .sql("""
                    INSERT INTO lending_loan_guarantors (id, tenant_id, loan_id, guarantor_member_id,
                                                         guaranteed_amount_minor, status)
                    VALUES (?, ?, ?, ?, 700000, 'active')
                    """)
                .params(UUID.randomUUID(), t.tenantId(), loan, member)
                .update();
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET status = 'active' WHERE id = ? AND status = 'draft'")
                .param(loan)
                .update();
    }
}
