package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiNotice;
import com.rincoltech.bms.core.ai.AssistantModel;
import com.rincoltech.bms.core.ai.AssistantModel.Call;
import com.rincoltech.bms.core.ai.AssistantModel.Found;
import com.rincoltech.bms.core.ai.AssistantModel.Message;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.AssistantModel.Usage;
import com.rincoltech.bms.core.ai.LlmException;
import com.rincoltech.bms.core.ai.ScriptedAssistantModel;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import com.rincoltech.bms.testsupport.WithoutIds;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Ask your business over a real book (issue #1393, ADR-220; FR-AIA-18 to FR-AIA-22): what the lookups say of a book built through the
 * staff routes is word for word what they say of the same book in memory, which {@link AskLookupsTest} reads back; and who may ask,
 * what leaves, what is kept and where it stops.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=4",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=ask-business-test-model",
            "bms.ai.price-input-micro-per-million=100000",
            "bms.ai.price-output-micro-per-million=500000",
            "bms.ai.enabled-tenants=*",
            "bms.ask.tenants=*",
            "bms.ask.questions-per-day=3"
        })
class AskBusinessIT extends LendingBookFixtures {

    static final String ASK = "/api/v1/lending/advisor/ask";
    static final String OWNER =
            "lending.advisor.use,lending.insights.read,lending.insights.all_officers,lending.members.read,"
                    + "lending.loans.read,lending.savings.read,lending.investments.read,lending.reports.portfolio";
    static final LocalDate TODAY = MadeUpLender.TODAY;

    @Autowired
    AssistantModel model;

    @Autowired
    AskBusinessService service;

    @Autowired
    com.rincoltech.bms.core.ai.AiSettings aiSettings;

    private final JsonMapper mapper = JsonMapper.builder().build();

    ScriptedAssistantModel script() {
        return (ScriptedAssistantModel) model;
    }

    @BeforeEach
    void quiet() {
        script().reset();
        // A question is kept with the person who asked it, so they are people of the business.
        for (UUID person : List.of(owner, manager)) {
            TestDatabase.owner()
                    .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                            + " VALUES (?, ?, 'staff', 'Test Staff 01', ?, 'active') ON CONFLICT DO NOTHING")
                    .params(person, t.tenantId(), "staff-" + person + "@example.test")
                    .update();
        }
    }

    // ---- A scripted model -------------------------------------------------------------------------------------------

    private Reply reply(List<Call> calls, String answer) {
        return new Reply(calls, answer, false, false, mapper.createArrayNode(), new Usage(700, 5000, 0, 60));
    }

    /** The model asks for these lookups; a code in an input is read from what it was told, as a model would. */
    private void looksUp(String... nameAndInput) {
        script().then(r -> {
            List<Call> calls = new ArrayList<>();
            for (int i = 0; i < nameAndInput.length; i += 2) {
                calls.add(new Call("call" + i, nameAndInput[i], mapper.readTree(nameAndInput[i + 1])));
            }
            return reply(calls, "");
        });
    }

    private void answers(String json) {
        script().then(r -> reply(List.of(), json));
    }

    /** Everything that was sent in the last request, but the fixed instructions. */
    private String sent() {
        return String.join("\n", script().requests().getLast().texts());
    }

    private static List<String> found(Request r) {
        return r.messages().stream()
                .map(Message::found)
                .flatMap(List::stream)
                .map(Found::text)
                .toList();
    }

    // ---- Asking -----------------------------------------------------------------------------------------------------

    ResponseEntity<String> post(UUID user, String permissions, String branches, Map<String, Object> body) {
        HttpHeaders h = as(user, permissions, branches, null);
        h.setContentType(MediaType.APPLICATION_JSON);
        h.setAccept(
                List.of(MediaType.TEXT_EVENT_STREAM, MediaType.APPLICATION_JSON, MediaType.APPLICATION_PROBLEM_JSON));
        return http.exchange(ASK, HttpMethod.POST, new HttpEntity<>(body, h), String.class);
    }

    /** The data of the events of a stream, by name. */
    List<JsonNode> events(String stream, String name) {
        return java.util.Arrays.stream(stream.split("\n\n"))
                .filter(e -> e.startsWith("event: " + name + "\n"))
                .map(e -> mapper.readTree(e.substring(e.indexOf("data: ") + 6)))
                .toList();
    }

    JsonNode ask(String question) {
        return ask(Map.of("question", question));
    }

    JsonNode ask(Map<String, Object> body) {
        ResponseEntity<String> r = post(owner, OWNER, "*", body);
        assertThat(r.getStatusCode()).as(r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getHeaders().getContentType().isCompatibleWith(MediaType.TEXT_EVENT_STREAM))
                .isTrue();
        assertThat(r.getHeaders().getCacheControl()).contains("no-store");
        List<JsonNode> answers = events(r.getBody(), "answer");
        assertThat(answers).as(r.getBody()).hasSize(1);
        return answers.getFirst();
    }

    static List<String> lines(JsonNode answer) {
        List<String> out = new ArrayList<>();
        answer.get("lines").forEach(l -> {
            out.add(l.get("text").asString());
            l.get("rows").forEach(r -> out.add(r.get("text").asString()));
        });
        return out;
    }

    /** Six loans: on time, late, stopped, never paid, paid off and new. */
    static MadeUpBook book() {
        return new MadeUpBook("ask", TODAY)
                .lent(MadeUpBook.loan(1, 1_200_000, 1000, Pattern.MONTHLY, 4, LocalDate.of(2026, 10, 5))
                        .paidOnTime(2))
                .lent(MadeUpBook.loan(2, 800_000, 1000, Pattern.MONTHLY, 4, LocalDate.of(2026, 9, 14))
                        .paidOnTime(1)
                        .and(LocalDate.of(2026, 11, 20), 100_000))
                .lent(MadeUpBook.loan(3, 600_000, 1000, Pattern.MONTHLY, 3, LocalDate.of(2026, 11, 2)))
                .lent(MadeUpBook.loan(4, 500_000, 1000, Pattern.MONTHLY, 2, LocalDate.of(2026, 9, 21))
                        .paidOnTime(2))
                .lent(MadeUpBook.loan(5, 900_000, 1000, Pattern.MONTHLY, 6, LocalDate.of(2026, 12, 7)))
                .asked(6, "submitted", 450_000, 4)
                .asked(7, "approved", 700_000, 2);
    }

    /** The same book in memory, with the names the staff routes gave it. */
    MadeUpLender inMemory(MadeUpBook b, String branchName) {
        MadeUpLender m = new MadeUpLender("ask");
        UUID place = m.branch(branchName);
        UUID who = m.officer("the officer");
        m.feeBp = 0;
        m.completeSince = b.loans.stream()
                .map(MadeUpBook.Lent::on)
                .min(LocalDate::compareTo)
                .orElseThrow();
        for (MadeUpBook.Lent l : b.loans) {
            m.lend(m.member(MadeUpBook.borrower(l.borrower()), place), who, l);
        }
        for (MadeUpBook.Asked a : b.asked) {
            m.asked.add(new com.rincoltech.bms.lending.insights.LoanRecords.Asked(
                    UUID.randomUUID(),
                    m.member(MadeUpBook.borrower(a.borrower()), place),
                    place,
                    a.step(),
                    a.minor(),
                    a.sentOn()));
        }
        return m;
    }

    @Test
    void frAia19_theRealLookupsSayWhatTheBookInMemorySays() {
        MadeUpBook b = book();
        build(b, t.headOffice());
        String[] all = {
            "late_loans",
            "{}",
            "who_owes",
            "{}",
            "payments_due",
            "{\"when\": \"next_30_days\"}",
            "payments_received",
            "{\"when\": \"last_30_days\"}",
            "loans_given",
            "{\"when\": \"last_90_days\"}",
            "loans_paid_off",
            "{}",
            "loans_ending",
            "{\"days\": 60}",
            "loan_applications",
            "{}"
        };
        String[] more = {
            "income",
            "{\"when\": \"last_month\"}",
            "months",
            "{\"measure\": \"collected\", \"months\": 3}",
            "cash_ahead",
            "{\"days\": 30, \"amount\": 5000000}",
            "promises",
            "{}",
            "savings_and_investors",
            "{}",
            "one_borrower",
            "{\"member\": \"M2\"}"
        };
        looksUp(all);
        looksUp(more);
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");

        ask("How is Test Borrower 02 paying?");

        List<String> real = found(script().requests().getLast());
        MadeUpLender memory = inMemory(b, "whatever");
        AskCodes codes = new AskCodes();
        List<String> expected = new ArrayList<>();
        AskLookups lookups = new AskLookups(memory, memory, memory, p -> true, codes::type);
        ScriptedAssistantModel same = new ScriptedAssistantModel("memory");
        // The engine itself, over the book in memory, with the same script.
        script().reset();
        looksUp(all);
        looksUp(more);
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        AskQuestion.Cleaned q =
                AskQuestion.clean("How is Test Borrower 02 paying?", memory.directory(), codes, Map.of());
        new AskEngine(lookups, codes, mapper, x -> {}).ask(new Direct(), q.sent(), List.of());
        expected.addAll(found(script().requests().getLast()));
        assertThat(same.requests()).isEmpty();

        assertThat(real).hasSameSizeAs(expected);
        for (int i = 0; i < real.size(); i++) {
            assertThat(real.get(i)).isEqualTo(expected.get(i));
        }
    }

    /** A question with no allowance, straight to the scripted model. */
    private final class Direct implements com.rincoltech.bms.core.ai.AssistantQuestions.Question {
        @Override
        public UUID id() {
            return UUID.randomUUID();
        }

        @Override
        public String refused() {
            return null;
        }

        @Override
        public Reply turn(Request request) throws com.rincoltech.bms.core.ai.AssistantQuestions.Stopped {
            try {
                return model.turn(request, 5);
            } catch (LlmException e) {
                throw new com.rincoltech.bms.core.ai.AssistantQuestions.Stopped(
                        e.kind().reason());
            }
        }

        @Override
        public void close(String outcome, String reason, List<String> lookups, List<String> said) {}
    }

    @Test
    void frAia18_namesNeverLeaveAndComeBackOnTheScreen() {
        build(book(), t.headOffice());
        looksUp("late_loans", "{}");
        answers("{\"lines\": [\"a1\", \"a4\"], \"step\": \"do_a1\", \"cannot\": \"none\"}");

        JsonNode a = ask("Which customers should I call, is Test Borrower 03 one, or 0700000003?");

        assertThat(a.get("kind").asString()).isEqualTo("answered");
        assertThat(a.toString()).contains("Test Borrower");
        assertThat(a.get("step").get("link").get("screen").asString()).isEqualTo("loan");
        assertThat(a.get("figure").asString()).isEqualTo("UGX 720,000 late");
        assertThat(a.get("next")).hasSize(2);
        assertThat(a.get("covers").asString()).isEqualTo("All your branches");
        for (Request r : script().requests()) {
            String all = String.join("\n", r.texts());
            assertThat(all)
                    .doesNotContain("Test Borrower")
                    .doesNotContain("Borrower 0")
                    .doesNotContain("0700000003")
                    .doesNotContain("LN0");
        }
        assertThat(sent()).contains("M1").contains(AskQuestion.TAKEN_OUT);
        // What is kept of it: counts and closed words.
        Map<String, Object> row = TestDatabase.owner()
                .sql("SELECT * FROM ai_questions WHERE tenant_id = ?")
                .param(t.tenantId())
                .query()
                .singleRow();
        assertThat(row.toString()).doesNotContain("Borrower").doesNotContain("customers");
        assertThat(row.get("outcome")).isEqualTo("answered");
        assertThat(((Number) row.get("turns")).intValue()).isEqualTo(2);
        assertThat(((Number) row.get("tokens")).intValue()).isEqualTo(2 * 5760);
        // Two turns of 700 in, 5000 from the cache at a tenth, 60 out.
        assertThat(((Number) row.get("cost_micro")).longValue()).isEqualTo(2 * 150L);
        // Nothing of it in the other uses' log, so neither uses up the other's day.
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM ai_calls WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
    }

    @Test
    void frAia20_anAnswerThatNamesNoLineOfOursIsAskedForOnceMoreThenThePlainLinesShow() {
        build(book(), t.headOffice());
        looksUp("late_loans", "{}");
        answers("{\"lines\": [\"z9\"], \"step\": \"\", \"cannot\": \"none\"}");
        answers("Everyone has paid.");

        JsonNode a = ask("who is late");

        assertThat(a.get("kind").asString()).isEqualTo("plain");
        assertThat(a.get("reason").asString()).isEqualTo("not_json");
        assertThat(a.get("before").asString()).isEqualTo(AskShown.PLAIN);
        assertThat(lines(a)).singleElement().asString().contains("running loans are late");
        assertThat(a.toString()).doesNotContain("Everyone has paid");
    }

    @Test
    void frAia20_aFailureOfTheProviderIsSaidPlainlyAndTakesNoQuestion() {
        JsonNode a = ask("who is late");
        assertThat(a.get("kind").asString()).isEqualTo("failed");
        assertThat(a.get("before").asString()).isEqualTo(AskShown.FAILED);
        assertThat(a.get("left").asInt()).isEqualTo(3);
    }

    @Test
    void frAia21_aPersonAsksOnlyAboutWhatTheyMaySee() {
        build(book(), t.headOffice());
        // Another branch only: nothing of this book.
        looksUp("late_loans", "{}", "who_owes", "{}");
        answers("{\"lines\": [\"a1\", \"b1\"], \"step\": \"\", \"cannot\": \"none\"}");
        JsonNode a = events(
                        post(owner, OWNER, t.secondBranch().toString(), Map.of("question", "who is late"))
                                .getBody(),
                        "answer")
                .getFirst();
        assertThat(lines(a)).hasSize(2).allMatch(l -> l.startsWith("At "));
        assertThat(lines(a).getFirst()).endsWith(", there is no running loan now, so none is late.");
        assertThat(lines(a).getLast()).endsWith(", nobody owes you anything on a loan now.");

        // Without the insights figures there is nothing to look up, and nothing is asked.
        script().reset();
        JsonNode none = events(
                        post(owner, "lending.advisor.use", "*", Map.of("question", "who is late"))
                                .getBody(),
                        "answer")
                .getFirst();
        assertThat(none.get("kind").asString()).isEqualTo("not_allowed");
        assertThat(script().requests()).isEmpty();

        // Without the assistant's own permission, the door is shut.
        assertThat(post(owner, OWNER.replace("lending.advisor.use,", ""), "*", Map.of("question", "who is late"))
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);

        // Without the lending reports, income is not told.
        looksUp("income", "{}");
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        JsonNode income = events(
                        post(
                                        owner,
                                        OWNER.replace(",lending.reports.portfolio", ""),
                                        "*",
                                        Map.of("question", "my income"))
                                .getBody(),
                        "answer")
                .getFirst();
        assertThat(lines(income)).containsExactly("You do not have access to income and expenses. Ask your manager.");
    }

    @Test
    void frAia22_aFollowUpKeepsItsCodesAndIsNobodyElses() {
        build(book(), t.headOffice());
        looksUp("one_borrower", "{\"member\": \"M1\"}");
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        JsonNode first = ask("how is Test Borrower 03 doing");
        String conversation = first.get("conversation_id").asString();

        looksUp("one_borrower", "{\"member\": \"M1\"}");
        answers("{\"lines\": [\"a2\"], \"step\": \"\", \"cannot\": \"none\"}");
        JsonNode second = ask(Map.of("question", "what should I tell him", "conversation_id", conversation));
        assertThat(second.get("conversation_id").asString()).isEqualTo(conversation);
        assertThat(lines(second)).singleElement().asString().contains("Test Borrower 03");
        assertThat(sent()).contains("Earlier in this conversation").contains("how is M1 doing");

        // Another person with the same id begins a conversation of their own and learns nothing of this one.
        looksUp("one_borrower", "{\"member\": \"M1\"}");
        answers("{\"lines\": [], \"step\": \"\", \"cannot\": \"whom\"}");
        JsonNode other = events(
                        post(manager, OWNER, "*", Map.of("question", "and him", "conversation_id", conversation))
                                .getBody(),
                        "answer")
                .getFirst();
        assertThat(other.get("conversation_id").asString()).isNotEqualTo(conversation);
        assertThat(script().requests().getLast().texts().getFirst()).doesNotContain("Earlier in this conversation");
        assertThat(sent()).contains("There is no member with that code");
    }

    @Test
    void frAia22_theDayHoldsSoManyQuestionsAndSaysSo() {
        for (int i = 0; i < 3; i++) {
            looksUp("late_loans", "{}");
            answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
            assertThat(ask("who is late").get("left").asInt()).isEqualTo(2 - i);
        }
        script().reset();
        JsonNode a = ask("who is late");
        assertThat(a.get("kind").asString()).isEqualTo("refused");
        assertThat(a.get("reason").asString()).isEqualTo("daily_limit");
        assertThat(a.get("before").asString()).contains("used all its questions for today");
        assertThat(script().requests()).isEmpty();
        JsonNode status =
                send(HttpMethod.GET, ASK, as(owner, OWNER, "*", null), null).getBody();
        assertThat(status.get("on").asBoolean()).isFalse();
        assertThat(status.get("reason").asString()).isEqualTo("daily_limit");
    }

    @Test
    void frAia22_offIsSaidPlainlyAndNothingIsSent() {
        assistant(false);
        JsonNode a = ask("who is late");
        assertThat(a.get("kind").asString()).isEqualTo("refused");
        assertThat(a.get("reason").asString()).isEqualTo("off");
        assertThat(a.get("link").get("screen").asString()).isEqualTo("insights");
        assertThat(script().requests()).isEmpty();
    }

    /**
     * Issue #1465: a business that is offered this (here every one is) may ask only once its own administrator has accepted the
     * notice that tells of it. Until then nothing is sent for it, its other uses go on, and the screen is told what waits.
     */
    @Test
    void frAia22_onlyAfterTheBusinessAcceptedTheNoticeThatTellsOfIt() {
        for (String accepted : new String[] {
            "advisor-1+0123456789ab",
            "assistant-2-lending+ccae311771b6",
            "assistant-2-both+1644fd17c259",
            AiNotice.forModules(false, true).acceptedAs()
        }) {
            assistant(true, accepted);
            JsonNode a = ask("who is late");
            assertThat(a.get("kind").asString()).as(accepted).isEqualTo("refused");
            assertThat(a.get("reason").asString()).as(accepted).isEqualTo("off");
            assertThat(status().get("on").asBoolean()).as(accepted).isFalse();
            assertThat(status().get("reason").asString()).as(accepted).isEqualTo("off");
            assertThat(status().get("notice").asBoolean()).as(accepted).isTrue();
            // The assistant itself is on as before, for the uses it was accepted for.
            assertThat((boolean) tenantJobs.callAs(t.tenantId(), aiSettings::active))
                    .isTrue();
        }
        assertThat(script().requests()).isEmpty();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM ai_questions WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
        // Never switched on: the same line leads to the notice. Read once and switched off: they have decided.
        assistant(false, null);
        assertThat(status().get("notice").asBoolean()).isTrue();
        assistant(false, "assistant-2-lending+ccae311771b6");
        assertThat(status().get("notice").asBoolean()).isFalse();

        assistant(true, AiNotice.forModules(true, false).acceptedAs());
        assertThat(status().get("on").asBoolean()).isTrue();
        assertThat(status().get("notice").asBoolean()).isFalse();
        looksUp("late_loans", "{}");
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        assertThat(ask("who is late").get("kind").asString()).isEqualTo("answered");
    }

    /** The whole way, through the settings route: the acceptance of the administrator of this business opens it, and of no other. */
    @Test
    void frAia22_theAdministratorsOwnAcceptanceOpensIt() {
        assistant(true, "assistant-2-lending+ccae311771b6");
        String settings = "/api/v1/lending/advisor/settings";
        String admin = "lending.advisor.configure,core.settings.manage";
        ResponseEntity<JsonNode> read = send(HttpMethod.GET, settings, as(owner, admin, "*", null), null);
        String version =
                read.getBody().get("acknowledgement").get("text_version").asString();
        assertThat(version).isEqualTo("assistant-3-lending");
        ResponseEntity<JsonNode> old = send(
                HttpMethod.PUT,
                settings,
                as(owner, admin, "*", read.getHeaders().getETag()),
                Map.of("enabled", true, "acknowledged_text_version", "assistant-2-lending"));
        assertThat(old.getStatusCode().value()).isEqualTo(422);
        assertThat(status().get("on").asBoolean()).isFalse();
        ok(send(
                HttpMethod.PUT,
                settings,
                as(owner, admin, "*", read.getHeaders().getETag()),
                Map.of("enabled", true, "acknowledged_text_version", version)));
        assertThat(status().get("on").asBoolean()).isTrue();
    }

    private JsonNode status() {
        return ok(send(HttpMethod.GET, ASK, as(owner, OWNER, "*", null), null));
    }

    /** A person who leaves before the first word reaches them holds nothing of the day. */
    @Test
    void frAia22_aPersonWhoLeavesAtOnceHoldsNoQuestion() {
        // The controller tells the service that a write failed by throwing, so the service itself is asked here.
        TestDatabase.owner()
                .sql("DELETE FROM ai_questions WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        com.rincoltech.bms.kernel.TenantContext.callAs(t.tenantId(), () -> {
                            com.rincoltech.bms.kernel.CurrentPrincipal.set(com.rincoltech.bms.kernel.Principal.uniform(
                                    owner, "staff", java.util.Set.of(OWNER.split(",")), true, java.util.Set.of()));
                            try {
                                return service.ask(new AskApi.AskRequest("who is late", null, null, null), x -> {
                                    throw new AskEngine.Left();
                                });
                            } finally {
                                com.rincoltech.bms.kernel.CurrentPrincipal.clear();
                            }
                        }))
                .isInstanceOf(AskEngine.Left.class);
        Map<String, Object> row = TestDatabase.owner()
                .sql("SELECT outcome, tokens, cost_micro FROM ai_questions WHERE tenant_id = ?")
                .param(t.tenantId())
                .query()
                .singleRow();
        assertThat(row.get("outcome")).isEqualTo("stopped");
        assertThat(((Number) row.get("tokens")).intValue()).isZero();
        assertThat(((Number) row.get("cost_micro")).intValue()).isZero();
    }

    @Test
    void frAia18_aNameThatFitsSeveralIsChosenAndOtherLanguagesAreNotSent() {
        String one = member("Veska Mosengo", "0700000041", t.headOffice(), true);
        member("Veska Harrowen", "0700000042", t.headOffice(), true);
        JsonNode a = ask("how is Veska doing");
        assertThat(a.get("kind").asString()).isEqualTo("choose");
        assertThat(a.get("choice").get("options")).hasSize(2);
        // An order to change something is answered at once, whoever is meant.
        JsonNode order = ask("write off the loan of Veska");
        assertThat(order.get("kind").asString()).isEqualTo("cannot");
        assertThat(order.get("before").asString())
                .startsWith("I can look things up for you, but I cannot change a record");
        assertThat(order.get("choice").isNull()).isTrue();
        assertThat(script().requests()).isEmpty();
        looksUp("one_borrower", "{\"member\": \"M1\"}");
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        JsonNode picked = ask(Map.of("question", "how is Veska doing", "chosen", Map.of("word", "veska", "id", one)));
        assertThat(lines(picked)).containsExactly("Veska Mosengo has no running loan now.");
        script().reset();
        JsonNode l = ask("Ssente mmeka ezitannasasulwa, era ani asinga okubanjibwa?");
        assertThat(l.get("kind").asString()).isEqualTo("language");
        assertThat(l.get("before").asString()).isEqualTo(AskBusinessService.LANGUAGE);
        assertThat(script().requests()).isEmpty();
    }

    /** A number nobody has after a name: "Do you mean", and no word of the other person's debt, nor a message to copy. */
    @Test
    void frAia18_aNumberNobodyHasIsAskedAbout() {
        String okot = member("Oskri 77", "0700000061", t.headOffice(), true);
        JsonNode a = ask("what should I say to Oskri 45");
        assertThat(a.get("kind").asString()).isEqualTo("choose");
        assertThat(a.get("before").asString()).isEqualTo("Do you mean Oskri 77?");
        assertThat(a.get("choice").get("options")).hasSize(1);
        assertThat(a.get("choice").get("options").get(0).get("id").asString()).isEqualTo(okot);
        assertThat(a.get("lines")).isEmpty();
        assertThat(script().requests()).isEmpty();
    }

    /** The number to call: for whoever may see it in the loan's branch, never for the model, and in no other line. */
    @Test
    void frAia23_aPersonToCallHasTheirNumberOnlyForWhoMaySeeIt() {
        build(book(), t.headOffice());
        for (boolean may : new boolean[] {true, false}) {
            script().reset();
            looksUp("late_loans", "{}");
            callsFirst();
            ResponseEntity<String> r = post(
                    owner,
                    may ? OWNER + ",lending.members.contact" : OWNER,
                    "*",
                    Map.of("question", "who should I call"));
            JsonNode a = events(r.getBody(), "answer").getFirst();
            JsonNode rows = a.get("lines").get(1).get("rows");
            assertThat(a.get("lines").get(1).get("call").asBoolean()).isTrue();
            assertThat(rows).isNotEmpty();
            rows.forEach(row -> {
                if (may) {
                    assertThat(row.get("call").get("phone").asString()).startsWith("+256");
                    assertThat(row.get("text").asString())
                            .startsWith(row.get("call").get("name").asString() + ":");
                } else {
                    assertThat(row.get("call").isNull()).isTrue();
                }
            });
            if (!may) {
                assertThat(r.getBody()).doesNotContain("+256");
            }
            for (Request sent : script().requests()) {
                assertThat(WithoutIds.in(String.join("\n", sent.texts())))
                        .doesNotContain("+256")
                        .doesNotContain("07000");
            }
        }
    }

    /** The plain answer and then the people to call, whichever number that line has. */
    private void callsFirst() {
        script().then(r -> {
            String call = found(r).getFirst()
                    .lines()
                    .filter(l -> l.contains("Call these first") || l.contains("Call first"))
                    .findFirst()
                    .orElseThrow();
            java.util.regex.Matcher m =
                    java.util.regex.Pattern.compile("\\ba\\d+\\b").matcher(call);
            assertThat(m.find()).isTrue();
            return reply(
                    List.of(), "{\"lines\": [\"a1\", \"" + m.group() + "\"], \"step\": \"\", \"cannot\": \"none\"}");
        });
    }

    /**
     * Issue #1435: payments typed in weeks after they were made. The snapshot of that night still holds the loan as late, and set
     * against today it said that late money had fallen when it had risen.
     */
    @Test
    void frAia19_lateMoneyOfAPastDayCountsPaymentsRecordedLater() {
        build(book(), t.headOffice());
        // Made on 21 November, the day before anybody looked, and recorded a month later.
        ok(send(
                HttpMethod.POST,
                LOANS + "/" + runningLoanOf(2) + "/repayments",
                keyed(cashier, permissionsOf("cashier")),
                Map.of("amount_minor", 180_000, "value_date", "2026-11-21", "payment_method_key", "cash")));
        assertThat(TestDatabase.owner()
                        .sql("SELECT sum(arrears_minor) FROM lending_loan_daily_snapshots"
                                + " WHERE tenant_id = ? AND business_date = '2026-11-23'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .as("what had been recorded that night")
                .isEqualTo(180_000);
        looksUp("late_loans", "{}");
        script().then(r -> {
            String change = found(r).getFirst()
                    .lines()
                    .filter(l -> l.contains("Late money is"))
                    .findFirst()
                    .orElseThrow();
            return reply(
                    List.of(),
                    "{\"lines\": [\"" + change.substring(0, change.indexOf(':'))
                            + "\"], \"step\": \"\", \"cannot\": \"none\"}");
        });
        assertThat(lines(ask("is late money growing")))
                .containsExactly("Late money is UGX 540,000 today, UGX 540,000 more than on 23 November.");
    }

    /** Issue #1457: one closed loan that was paid, and one that runs with nothing paid on it, of one person. */
    @Test
    void frAia19_whatWasPaidOnAClosedLoanIsNeverToldOfTheRunningOne() {
        build(book(), t.headOffice());
        UUID person = TestDatabase.owner()
                .sql("SELECT member_id FROM lending_loans WHERE id = ?")
                .param(runningLoanOf(3))
                .query(UUID.class)
                .single();
        assertThat(TestDatabase.owner()
                        .sql("UPDATE lending_loans SET member_id = ? WHERE tenant_id = ? AND status = 'closed'")
                        .params(person, t.tenantId())
                        .update())
                .isEqualTo(1);
        looksUp("one_borrower", "{\"member\": \"M1\"}");
        script().then(r -> {
            String numbers = found(r).getFirst()
                    .lines()
                    .filter(l -> l.contains("paid") || l.contains("No payment"))
                    .map(l -> "\"" + l.substring(0, l.indexOf(':')) + "\"")
                    .collect(java.util.stream.Collectors.joining(", "));
            return reply(List.of(), "{\"lines\": [" + numbers + "], \"step\": \"\", \"cannot\": \"none\"}");
        });
        assertThat(lines(ask("what should I say to Test Borrower 03")))
                .containsExactly(
                        "No payment is recorded yet on the loan Test Borrower 03 has now.",
                        "Another loan, now closed: UGX 600,000 paid, the last payment on 21 November.",
                        "They have not fully paid the 1 instalment that fell due on the loan they have now, going by BMS.",
                        "They paid 2 instalments on time and none late on other loans, going by BMS.",
                        "They have paid off 1 loan in BMS, UGX 500,000 lent in all.");
        JsonNode status = ok(send(HttpMethod.GET, "/api/v1/lending/advisor/ask", as(owner, OWNER, "*", null), null));
        assertThat(status.get("used").asInt()).isEqualTo(1);
        assertThat(status.get("left").asInt()).isEqualTo(2);
    }

    private UUID runningLoanOf(int borrower) {
        return TestDatabase.owner()
                .sql("SELECT l.id FROM lending_loans l JOIN lending_members m ON m.id = l.member_id"
                        + " WHERE l.tenant_id = ? AND m.full_name = ? AND l.status = 'active'")
                .params(t.tenantId(), MadeUpBook.borrower(borrower))
                .query(UUID.class)
                .single();
    }

    /** Late in two branches: the row stands for the loan with the most late money, and its branch decides about the number. */
    @Test
    void frAia23_theNumberFollowsTheBranchOfTheLoanTheRowOpens() {
        build(book(), t.headOffice());
        UUID larger = runningLoanOf(2);
        UUID smaller = runningLoanOf(3);
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET branch_id = ?,"
                        + " member_id = (SELECT member_id FROM lending_loans WHERE id = ?) WHERE id = ?")
                .params(t.secondBranch(), larger, smaller)
                .update();
        for (UUID branch : List.of(t.headOffice(), t.secondBranch())) {
            script().reset();
            looksUp("late_loans", "{}");
            callsFirst();
            HttpHeaders h = as(owner, OWNER + ",lending.members.contact", "*", null);
            h.add("X-Dev-Scopes", "lending.members.contact=" + branch);
            h.setContentType(MediaType.APPLICATION_JSON);
            h.setAccept(List.of(MediaType.TEXT_EVENT_STREAM));
            ResponseEntity<String> r = http.exchange(
                    ASK, HttpMethod.POST, new HttpEntity<>(Map.of("question", "who should I call"), h), String.class);
            JsonNode rows =
                    events(r.getBody(), "answer").getFirst().get("lines").get(1).get("rows");
            assertThat(rows).hasSize(1);
            JsonNode row = rows.get(0);
            assertThat(row.get("text").asString()).contains(" on 2 loans");
            assertThat(row.get("link").get("id").asString()).isEqualTo(larger.toString());
            if (branch.equals(t.headOffice())) {
                assertThat(row.get("call").get("phone").asString()).startsWith("+256");
            } else {
                assertThat(row.get("call").isNull()).isTrue();
                assertThat(r.getBody()).doesNotContain("+256");
            }
        }
    }

    /** Review of PR #1423: the second choice used to forget the first, and the question never ended. */
    @Test
    void frAia18_twoNamesThatFitSeveralAreEachChosenOnce() {
        String one = member("Veska Mosengo", "0700000051", t.headOffice(), true);
        member("Veska Harrowen", "0700000052", t.headOffice(), true);
        String two = member("Zanib Oskri", "0700000053", t.headOffice(), true);
        member("Zanib Trellin", "0700000054", t.headOffice(), true);
        String question = "who owes more, Veska or Zanib";
        JsonNode first = ask(question);
        assertThat(first.get("choice").get("word").asString()).isEqualTo("veska");
        JsonNode second = ask(Map.of(
                "question",
                question,
                "conversation_id",
                first.get("conversation_id").asString(),
                "chosen",
                Map.of("word", "veska", "id", one)));
        assertThat(second.get("choice").get("word").asString()).isEqualTo("zanib");
        assertThat(script().requests()).isEmpty();
        looksUp("one_borrower", "{\"member\": \"M1\"}");
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        JsonNode answered = ask(Map.of(
                "question",
                question,
                "conversation_id",
                second.get("conversation_id").asString(),
                "chosen",
                Map.of("word", "zanib", "id", two)));
        assertThat(lines(answered)).containsExactly("Veska Mosengo has no running loan now.");
    }

    @Test
    void frAia22_onlyTheOneWhoAskedMarksAnAnswerWrong() {
        looksUp("late_loans", "{}");
        answers("{\"lines\": [\"a1\"], \"step\": \"\", \"cannot\": \"none\"}");
        String id = ask("who is late").get("question_id").asString();
        assertThat(ok(send(HttpMethod.POST, ASK + "/" + id + "/wrong", as(manager, OWNER, "*", null), null))
                        .get("noted")
                        .asBoolean())
                .isFalse();
        assertThat(ok(send(HttpMethod.POST, ASK + "/" + id + "/wrong", as(owner, OWNER, "*", null), null))
                        .get("noted")
                        .asBoolean())
                .isTrue();
        assertThat(TestDatabase.owner()
                        .sql("SELECT wrong_at IS NOT NULL FROM ai_questions WHERE id = ?::uuid")
                        .param(id)
                        .query(Boolean.class)
                        .single())
                .isTrue();
    }
}
