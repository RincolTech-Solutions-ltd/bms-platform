package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import com.rincoltech.bms.lending.insights.internal.MorningSamples;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.sql.Date;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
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
class MorningBriefIT extends LendingBookFixtures {

    static final String BRIEF = "/api/v1/lending/advisor/brief";
    static final String OWNER =
            "lending.advisor.use,lending.insights.read,lending.insights.all_officers,lending.members.read,"
                    + "lending.loans.read,lending.loans.approve,lending.investments.read";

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
