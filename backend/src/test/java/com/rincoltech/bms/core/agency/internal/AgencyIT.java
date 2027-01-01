package com.rincoltech.bms.core.agency.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.KeyOwnership;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Agent banking and mobile money counted every morning and evening (issue #1878, ADR-260, FR-AGB-01 to FR-AGB-08), through the real
 * application and PostgreSQL, on a clock the test moves. Fabricated businesses, people and round amounts only.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
class AgencyIT extends IntegrationTest {

    static final String BASE = "/api/v1/agency";
    static final String BOTH = "core.agency.count,core.agency.read_all";
    static final String COUNT = "core.agency.count";
    /** 08:00 in Kampala on 16 December 2026. */
    static final Instant MORNING = Instant.parse("2026-12-16T05:00:00Z");
    /** 19:00 in Kampala the same day. */
    static final Instant EVENING = Instant.parse("2026-12-16T16:00:00Z");

    @Autowired
    TestRestTemplate http;

    @Autowired
    MovableClock clock;

    TestDatabase.Fixture t;
    UUID owner;
    UUID counter;
    UUID other;
    String bank;
    String network;

    @BeforeEach
    void business() {
        clock.set(MORNING);
        t = TestDatabase.tenant("agency", true, false);
        owner = Api.staff(t, Api.email("agency-owner"), new Api.Role("tenant_admin", null));
        counter = Api.staff(t, Api.email("agency-counter"), new Api.Role("cashier", t.headOffice()));
        other = Api.staff(t, Api.email("agency-other"), new Api.Role("cashier", t.headOffice()));
        bank = addLine(t, "Test Bank A").get("id").asString();
        network = addLine(t, "Test Network B").get("id").asString();
    }

    // ---- FR-AGB-01: the lines ----------------------------------------------------------------

    @Test
    void fr_agb_01_offUntilTheFirstLineThenAddRenameAndStopInOnePlace() {
        TestDatabase.Fixture fresh = TestDatabase.tenant("agencyoff", true, false);
        UUID boss = Api.staff(fresh, Api.email("agency-boss"), new Api.Role("tenant_admin", null));
        assertThat(call(fresh, HttpMethod.GET, BASE + "/lines", boss, BOTH, "*", null, null)
                        .getBody()
                        .get("items")
                        .size())
                .as("no line, no agent banking: off")
                .isZero();

        ResponseEntity<JsonNode> twice =
                call(t, HttpMethod.POST, BASE + "/lines", owner, BOTH, "*", null, Map.of("name", " test bank a "));
        assertThat(twice.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(twice.getBody().get("code").asString()).isEqualTo("duplicate_line");

        ResponseEntity<JsonNode> renamed = call(
                t, HttpMethod.PATCH, BASE + "/lines/" + bank, owner, BOTH, "*", null, Map.of("name", "Test Bank C"));
        assertThat(renamed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(renamed.getBody().get("name").asString()).isEqualTo("Test Bank C");
    }

    @Test
    void fr_agb_07_onlyTheOneWhoSeesAllDaysSetsUpTheLines() {
        assertThat(call(
                                t,
                                HttpMethod.POST,
                                BASE + "/lines",
                                counter,
                                COUNT,
                                t.headOffice().toString(),
                                null,
                                Map.of("name", "X"))
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    // ---- FR-AGB-02 and 03: a day adds up ----------------------------------------------------

    @Test
    void fr_agb_03_aDayThatAddsUpSaysAllCorrectAndAShortDaySaysWhatIsMissing() {
        JsonNode morning = count(counter, "morning", 200_000, Map.of(bank, 300_000L, network, 100_000L), 0);
        assertThat(morning.get("state").asString()).isEqualTo("open");
        assertThat(morning.get("sums").get("start_minor").asLong()).isEqualTo(600_000);

        move(counter, "in", 50_000, "own_money");
        move(counter, "out", 20_000, "expense");
        move(counter, "in", 5_000, "commission");

        clock.set(EVENING);
        // Deposits and withdrawals moved money between cash and floats: the total is what it was, plus 35,000.
        JsonNode evening = count(counter, "evening", 335_000, Map.of(bank, 150_000L, network, 150_000L), 0);
        assertThat(evening.get("state").asString()).isEqualTo("closed");
        JsonNode sums = evening.get("sums");
        assertThat(sums.get("put_in_minor").asLong()).isEqualTo(55_000);
        assertThat(sums.get("taken_out_minor").asLong()).isEqualTo(20_000);
        assertThat(sums.get("expected_minor").asLong()).isEqualTo(635_000);
        assertThat(sums.get("counted_minor").asLong()).isEqualTo(635_000);
        assertThat(sums.get("difference_minor").asLong()).isZero();
        assertThat(sums.get("result").asString()).isEqualTo("correct");

        // The next morning the hint is last evening's count, and a start that differs from it is said.
        clock.set(MORNING.plus(Duration.ofDays(1)));
        JsonNode next = today(counter, t.headOffice());
        assertThat(next.get("state").asString()).isEqualTo("not_started");
        assertThat(next.get("hint").get("cash_minor").asLong()).isEqualTo(335_000);
        JsonNode started = count(counter, "morning", 315_000, Map.of(bank, 150_000L, network, 150_000L), 0);
        assertThat(started.get("start_differs_minor").asLong()).isEqualTo(-20_000);
        clock.set(EVENING.plus(Duration.ofDays(1)));
        JsonNode shortDay = count(counter, "evening", 295_000, Map.of(bank, 150_000L, network, 150_000L), 0);
        assertThat(shortDay.get("sums").get("difference_minor").asLong()).isEqualTo(-20_000);
        assertThat(shortDay.get("sums").get("result").asString()).isEqualTo("short");
    }

    @Test
    void fr_agb_02_theEveningNeedsTheMorningAndEveryLine() {
        clock.set(EVENING);
        ResponseEntity<JsonNode> noMorning =
                countCall(counter, COUNT, t.headOffice(), "morning", today(), 0, 1, Map.of(bank, 1L), "evening");
        assertThat(noMorning.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        ResponseEntity<JsonNode> missingLine =
                countCall(counter, COUNT, t.headOffice(), "morning", today(), 0, 1, Map.of(bank, 1L), "morning");
        assertThat(missingLine.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void fr_agb_03_aDayAcrossMidnightIsClosedOnTheDayItStarted() {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        // 00:30 in Kampala on the 17th: the evening of the 16th is still counted on the 16th.
        clock.set(Instant.parse("2026-12-16T21:30:00Z"));
        JsonNode next = today(counter, t.headOffice());
        assertThat(next.get("open_yesterday").asString()).isEqualTo("2026-12-16");
        ResponseEntity<JsonNode> closed = countCall(
                counter,
                COUNT,
                t.headOffice(),
                "evening",
                "2026-12-16",
                0,
                100_000,
                Map.of(bank, 0L, network, 0L),
                null);
        assertThat(closed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(closed.getBody().get("business_date").asString()).isEqualTo("2026-12-16");
        assertThat(closed.getBody().get("state").asString()).isEqualTo("closed");
        // FR-AGB-05: the count was made on the 17th, so its maker may put it right on the 17th.
        assertThat(closed.getBody().get("may_correct_evening").asBoolean()).isTrue();
        ResponseEntity<JsonNode> fixed = countCall(
                counter,
                COUNT,
                t.headOffice(),
                "evening",
                "2026-12-16",
                1,
                90_000,
                Map.of(bank, 0L, network, 0L),
                null);
        assertThat(fixed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(fixed.getBody().get("evening").get("revision").asInt()).isEqualTo(2);
        // Two days back is no longer open for counting: that day stays Not closed.
        ResponseEntity<JsonNode> tooOld = countCall(
                counter, COUNT, t.headOffice(), "evening", "2026-12-15", 0, 1, Map.of(bank, 0L, network, 0L), null);
        assertThat(tooOld.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        // 00:30 on the 18th the count is a day old: only the owner may put it right now.
        clock.set(Instant.parse("2026-12-17T21:30:00Z"));
        ResponseEntity<JsonNode> late = countCall(
                counter,
                COUNT,
                t.headOffice(),
                "evening",
                "2026-12-16",
                2,
                80_000,
                Map.of(bank, 0L, network, 0L),
                null);
        assertThat(late.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void fr_agb_04_twoPeopleClosingAtOnceMakeOneCountAndTheOtherIsTold() throws Exception {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        clock.set(EVENING);
        List<UUID> people = List.of(counter, other);
        List<Integer> turn = new ArrayList<>(List.of(0));
        var statuses = Api.race(2, () -> {
            UUID who;
            synchronized (turn) {
                who = people.get(turn.get(0) % 2);
                turn.set(0, turn.get(0) + 1);
            }
            return countCall(
                    who, COUNT, t.headOffice(), "evening", today(), 0, 90_000, Map.of(bank, 0L, network, 0L), null);
        });
        assertThat(Api.count(statuses, HttpStatus.OK)).isEqualTo(1);
        assertThat(Api.count(statuses, HttpStatus.CONFLICT)).isEqualTo(1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM agency_counts WHERE tenant_id = ? AND kind = 'evening'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
    }

    @Test
    void fr_agb_05_aCountIsPutRightByItsMakerTheSameDayAndLaterByTheOwnerAndTheEarlierIsKept() {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        clock.set(EVENING);
        count(counter, "evening", 80_000, Map.of(bank, 0L, network, 0L), 0);
        ResponseEntity<JsonNode> byOther = countCall(
                other, COUNT, t.headOffice(), "evening", today(), 1, 100_000, Map.of(bank, 0L, network, 0L), null);
        assertThat(byOther.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        JsonNode fixed = count(counter, "evening", 100_000, Map.of(bank, 0L, network, 0L), 1);
        assertThat(fixed.get("evening").get("revision").asInt()).isEqualTo(2);
        assertThat(fixed.get("evening").get("earlier").get(0).get("cash_minor").asLong())
                .isEqualTo(80_000);
        assertThat(fixed.get("sums").get("result").asString()).isEqualTo("correct");

        clock.set(MORNING.plus(Duration.ofDays(1)));
        ResponseEntity<JsonNode> late = countCall(
                counter,
                COUNT,
                t.headOffice(),
                "evening",
                "2026-12-16",
                2,
                90_000,
                Map.of(bank, 0L, network, 0L),
                null);
        assertThat(late.getStatusCode())
                .as("the next day only the owner puts it right")
                .isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> byOwner = call(
                t,
                HttpMethod.POST,
                BASE + "/counts",
                owner,
                BOTH,
                "*",
                key(),
                countBody(t.headOffice(), "evening", "2026-12-16", 2, 90_000, Map.of(bank, 0L, network, 0L)));
        assertThat(byOwner.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(byOwner.getBody().get("evening").get("earlier").size()).isEqualTo(2);
    }

    @Test
    void fr_agb_01_aLineStoppedWithMoneyOnItIsStillCountedTheSameEveningAndLeftOutTheNextMorning() {
        count(counter, "morning", 100_000, Map.of(bank, 50_000L, network, 0L), 0);
        ResponseEntity<JsonNode> elsewhere = countCall(
                owner, BOTH, t.secondBranch(), "morning", today(), 0, 10_000, Map.of(bank, 30_000L, network, 0L), null);
        assertThat(elsewhere.getStatusCode()).isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> stopped =
                call(t, HttpMethod.PATCH, BASE + "/lines/" + bank, owner, BOTH, "*", null, Map.of("active", false));
        assertThat(stopped.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stopped.getBody().get("last_float_minor").asLong())
                .as("what each branch last counted on it, added up")
                .isEqualTo(80_000);

        clock.set(EVENING);
        JsonNode evening = count(counter, "evening", 150_000, Map.of(bank, 0L, network, 0L), 0);
        assertThat(evening.get("sums").get("result").asString()).isEqualTo("correct");

        clock.set(MORNING.plus(Duration.ofDays(1)));
        JsonNode next = today(counter, t.headOffice());
        assertThat(next.get("lines").findValuesAsString("id")).containsExactly(network);
    }

    // ---- FR-AGB-06 and 07: who sees what --------------------------------------------------------

    @Test
    void fr_agb_07_aCounterSeesTodayAndOwnDaysAndTheOwnerSeesEveryDayWithMonthTotals() {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        move(counter, "in", 7_000, "commission");
        clock.set(EVENING);
        count(counter, "evening", 100_000, Map.of(bank, 0L, network, 0L), 0);

        JsonNode mine = call(
                        t,
                        HttpMethod.GET,
                        BASE + "/days?month=2026-12",
                        counter,
                        COUNT,
                        t.headOffice().toString(),
                        null,
                        null)
                .getBody();
        assertThat(mine.get("items").size()).isEqualTo(1);
        JsonNode notMine = call(
                        t,
                        HttpMethod.GET,
                        BASE + "/days?month=2026-12",
                        other,
                        COUNT,
                        t.headOffice().toString(),
                        null,
                        null)
                .getBody();
        assertThat(notMine.get("items").size()).isZero();
        String dayId = mine.get("items").get(0).get("day_id").asString();
        assertThat(call(
                                t,
                                HttpMethod.GET,
                                BASE + "/days/" + dayId,
                                other,
                                COUNT,
                                t.headOffice().toString(),
                                null,
                                null)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        JsonNode all = call(t, HttpMethod.GET, BASE + "/days?month=2026-12", owner, BOTH, "*", null, null)
                .getBody();
        assertThat(all.get("items").get(0).get("difference_minor").asLong()).isEqualTo(-7_000);
        assertThat(all.get("totals").get("short_minor").asLong()).isEqualTo(7_000);
        assertThat(all.get("totals").get("commission_minor").asLong()).isEqualTo(7_000);
        JsonNode day = call(t, HttpMethod.GET, BASE + "/days/" + dayId, owner, BOTH, "*", null, null)
                .getBody();
        assertThat(day.get("movements").get(0).get("made_by_name").asString()).startsWith("Test Staff");
    }

    @Test
    void fr_agb_07_aDayNeverClosedIsShownAsNotClosed() {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        clock.set(MORNING.plus(Duration.ofDays(3)));
        JsonNode all = call(t, HttpMethod.GET, BASE + "/days?month=2026-12", owner, BOTH, "*", null, null)
                .getBody();
        assertThat(all.get("items").get(0).get("state").asString()).isEqualTo("open");
        assertThat(all.get("totals").get("not_closed").asInt()).isEqualTo(1);
    }

    @Test
    void fr_agb_06_anotherBranchIsRefusedAndAnotherBusinessSeesNothing() {
        // The counter's scope is the head office; the count names the second branch.
        ResponseEntity<JsonNode> elsewhere = call(
                t,
                HttpMethod.POST,
                BASE + "/counts",
                counter,
                COUNT,
                t.headOffice().toString(),
                key(),
                countBody(t.secondBranch(), "morning", today(), 0, 1, Map.of(bank, 0L, network, 0L)));
        assertThat(elsewhere.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        TestDatabase.Fixture b = TestDatabase.tenant("agencyb", true, false);
        UUID bOwner = Api.staff(b, Api.email("agency-b-owner"), new Api.Role("tenant_admin", null));
        assertThat(call(b, HttpMethod.GET, BASE + "/lines", bOwner, BOTH, "*", null, null)
                        .getBody()
                        .get("items")
                        .size())
                .isZero();
        assertThat(call(b, HttpMethod.GET, BASE + "/days?month=2026-12", bOwner, BOTH, "*", null, null)
                        .getBody()
                        .get("items")
                        .size())
                .isZero();
        ResponseEntity<JsonNode> theirs =
                countCall(bOwner, BOTH, b.headOffice(), "morning", today(), 0, 1, Map.of(bank, 0L), b, null);
        assertThat(theirs.getStatusCode())
                .as("a line of another business is unknown")
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void fr_agb_08_aShopWithoutLendingCountsTheSameWay() {
        TestDatabase.Fixture shop = TestDatabase.tenant("agencyshop", false, true);
        UUID boss = Api.staff(shop, Api.email("agency-shop-owner"), new Api.Role("tenant_admin", null));
        String line = call(
                        shop, HttpMethod.POST, BASE + "/lines", boss, BOTH, "*", null, Map.of("name", "Test Network C"))
                .getBody()
                .get("id")
                .asString();
        ResponseEntity<JsonNode> morning = countCall(
                boss, BOTH, shop.headOffice(), "morning", today(), 0, 10_000, Map.of(line, 20_000L), shop, null);
        assertThat(morning.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(morning.getBody().get("sums").get("start_minor").asLong()).isEqualTo(30_000);
    }

    @Test
    void fr_agb_02_anotherPersonsKeyIsRefusedAndMovesNothing() {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        String k = key();
        Map<String, Object> body = movementBody("in", 10_000, "from_bank");
        String path = BASE + "/movements";
        String branch = t.headOffice().toString();
        ResponseEntity<JsonNode> first = call(t, HttpMethod.POST, path, counter, COUNT, branch, k, body);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);

        KeyOwnership.refused(call(t, HttpMethod.POST, path, other, COUNT, branch, k, body), first, path, body);

        assertThat(KeyOwnership.holders(t.tenantId(), k)).containsExactly(counter);
        ResponseEntity<JsonNode> again = call(t, HttpMethod.POST, path, counter, COUNT, branch, k, body);
        KeyOwnership.replayed(again, first);
        assertThat(again.getBody().get("movements").size()).isEqualTo(1);
    }

    @Test
    void fr_agb_02_theSameKeySentAgainMakesOneMovement() {
        count(counter, "morning", 100_000, Map.of(bank, 0L, network, 0L), 0);
        String k = key();
        Map<String, Object> body = movementBody("in", 10_000, "from_bank");
        assertThat(call(
                                t,
                                HttpMethod.POST,
                                BASE + "/movements",
                                counter,
                                COUNT,
                                t.headOffice().toString(),
                                k,
                                body)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> again = call(
                t,
                HttpMethod.POST,
                BASE + "/movements",
                counter,
                COUNT,
                t.headOffice().toString(),
                k,
                body);
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(again.getBody().get("movements").size()).isEqualTo(1);
        ResponseEntity<JsonNode> noKey = call(
                t,
                HttpMethod.POST,
                BASE + "/movements",
                counter,
                COUNT,
                t.headOffice().toString(),
                null,
                body);
        assertThat(noKey.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    // ---- Helpers ---------------------------------------------------------------------------------

    String today() {
        return clock.instant()
                .atZone(java.time.ZoneId.of("Africa/Kampala"))
                .toLocalDate()
                .toString();
    }

    static String key() {
        return "agency-" + UUID.randomUUID();
    }

    JsonNode addLine(TestDatabase.Fixture f, String name) {
        ResponseEntity<JsonNode> r =
                call(f, HttpMethod.POST, BASE + "/lines", owner, BOTH, "*", null, Map.of("name", name));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return r.getBody();
    }

    JsonNode today(UUID who, UUID branch) {
        ResponseEntity<JsonNode> r =
                call(t, HttpMethod.GET, BASE + "/today?branch_id=" + branch, who, COUNT, branch.toString(), null, null);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode count(UUID who, String kind, long cash, Map<String, Long> floats, int revision) {
        ResponseEntity<JsonNode> r = countCall(who, COUNT, t.headOffice(), kind, today(), revision, cash, floats, null);
        assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    /** {@code kindOverride} sends another kind than {@code kind} names, for the refused cases. */
    ResponseEntity<JsonNode> countCall(
            UUID who,
            String perms,
            UUID branch,
            String kind,
            String date,
            int revision,
            long cash,
            Map<String, Long> floats,
            String kindOverride) {
        return countCall(
                who, perms, branch, kindOverride == null ? kind : kindOverride, date, revision, cash, floats, t, null);
    }

    ResponseEntity<JsonNode> countCall(
            UUID who,
            String perms,
            UUID branch,
            String kind,
            String date,
            int revision,
            long cash,
            Map<String, Long> floats,
            TestDatabase.Fixture f,
            Object unused) {
        return call(
                f,
                HttpMethod.POST,
                BASE + "/counts",
                who,
                perms,
                branch.toString(),
                key(),
                countBody(branch, kind, date, revision, cash, floats));
    }

    static Map<String, Object> countBody(
            UUID branch, String kind, String date, int revision, long cash, Map<String, Long> floats) {
        List<Map<String, Object>> lines = new ArrayList<>();
        floats.forEach((line, amount) -> lines.add(Map.of("line_id", line, "amount_minor", amount)));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", branch);
        body.put("business_date", date);
        body.put("kind", kind);
        body.put("revision", revision);
        body.put("cash_minor", cash);
        body.put("floats", lines);
        return body;
    }

    Map<String, Object> movementBody(String direction, long amount, String purpose) {
        Map<String, Object> body = new HashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("business_date", today());
        body.put("direction", direction);
        body.put("amount_minor", amount);
        body.put("purpose", purpose);
        return body;
    }

    void move(UUID who, String direction, long amount, String purpose) {
        ResponseEntity<JsonNode> r = call(
                t,
                HttpMethod.POST,
                BASE + "/movements",
                who,
                COUNT,
                t.headOffice().toString(),
                key(),
                movementBody(direction, amount, purpose));
        assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK);
    }

    ResponseEntity<JsonNode> call(
            TestDatabase.Fixture f,
            HttpMethod method,
            String path,
            UUID user,
            String perms,
            String branches,
            String key,
            Object body) {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", f.slug());
        h.add("X-Dev-User-Id", user.toString());
        h.add("X-Dev-Permissions", perms);
        h.add("X-Dev-Branch-Ids", branches);
        if (key != null) {
            h.add("Idempotency-Key", key);
        }
        return http.exchange(path, method, new HttpEntity<>(body, h), JsonNode.class);
    }
}
