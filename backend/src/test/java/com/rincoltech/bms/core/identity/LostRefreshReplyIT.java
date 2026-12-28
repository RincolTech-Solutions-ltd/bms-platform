package com.rincoltech.bms.core.identity;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Role;
import com.rincoltech.bms.testsupport.Api.Session;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * A refresh whose reply never reached the browser (issue #1489, ADR-014): the page was reloaded or the signal dropped after
 * the server rotated, so the browser sends the cookie it still holds. A lost reply is played here by not using the answer; a
 * thief is whoever else sends the same cookie. All users fabricated.
 */
class LostRefreshReplyIT extends IntegrationTest {

    /** How often each race is run: one round may happen to fall in order. */
    static final int ROUNDS = 12;

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    Api api;
    String email;
    UUID seller;
    Session first;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("lost", true);
        api = Api.tenant(http, t.slug());
        email = Api.email("seller");
        seller = Api.staff(t, email, new Role("cashier", t.headOffice()));
        first = api.signIn(seller, email, Api.PASSWORD, null);
    }

    // ---- Helpers --------------------------------------------------------------------------

    static String access(ResponseEntity<JsonNode> refreshed) {
        assertThat(refreshed.getStatusCode()).as("%s", refreshed.getBody()).isEqualTo(HttpStatus.OK);
        return refreshed.getBody().get("access_token").asString();
    }

    /** The server rotated and nobody got the answer; what it carried is returned for the tests that need it. */
    ResponseEntity<JsonNode> lostRefresh(String cookie) {
        ResponseEntity<JsonNode> lost = api.refresh(cookie);
        access(lost);
        return lost;
    }

    String code(ResponseEntity<JsonNode> refused) {
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNAUTHORIZED);
        return refused.getBody().get("code").asString();
    }

    HttpStatus me(String accessToken) {
        return HttpStatus.valueOf(
                api.get("/api/v1/me", accessToken).getStatusCode().value());
    }

    long audits(String action) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ? AND entity_id = ?")
                .params(t.tenantId(), action, seller)
                .query(Long.class)
                .single();
    }

    long live(UUID userId) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL")
                .param(userId)
                .query(Long.class)
                .single();
    }

    /** The sessions that can still be refreshed or, unused, still be given out. */
    long current(UUID userId) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM auth_sessions"
                        + " WHERE user_id = ? AND revoked_at IS NULL AND rotated_at IS NULL")
                .param(userId)
                .query(Long.class)
                .single();
    }

    /** The expiries of the one session that is neither rotated nor revoked. */
    Map<String, Object> expiries() {
        return TestDatabase.owner()
                .sql("SELECT expires_at, idle_expires_at FROM auth_sessions"
                        + " WHERE user_id = ? AND revoked_at IS NULL AND rotated_at IS NULL")
                .param(seller)
                .query()
                .singleRow();
    }

    /** As if this much time had passed since every rotation of the seller. */
    void rotatedEarlierBy(String interval) {
        TestDatabase.owner()
                .sql("UPDATE auth_sessions SET rotated_at = rotated_at - ?::interval WHERE user_id = ?")
                .params(interval, seller)
                .update();
    }

    /** The old cookie is refused as a reuse: every session of the family is over, and the audit log says why. */
    void assertReuseEndsTheFamily(String cookie) {
        assertThat(code(api.refresh(cookie))).isEqualTo("session_revoked");
        assertThat(live(seller)).isZero();
        assertThat(audits("core.auth.refresh_token_reused")).isEqualTo(1);
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT count(*) FROM auth_sessions WHERE user_id = ? AND revoked_reason = 'rotation_reuse'")
                        .param(seller)
                        .query(Long.class)
                        .single())
                .isPositive();
    }

    /** Releases two different calls at once and returns their answers, in the order given. */
    static List<ResponseEntity<JsonNode>> together(
            Supplier<ResponseEntity<JsonNode>> one, Supplier<ResponseEntity<JsonNode>> other) throws Exception {
        AtomicInteger turn = new AtomicInteger();
        Map<Integer, ResponseEntity<JsonNode>> answers = new ConcurrentHashMap<>();
        Api.race(2, () -> {
            int mine = turn.getAndIncrement();
            ResponseEntity<JsonNode> answer = mine == 0 ? one.get() : other.get();
            answers.put(mine, answer);
            return answer;
        });
        return List.of(answers.get(0), answers.get(1));
    }

    static boolean ok(ResponseEntity<JsonNode> answer) {
        return answer.getStatusCode().value() == 200;
    }

    // ---- The reply was lost ---------------------------------------------------------------

    /** The page is reloaded while its refresh is under way: the next load sends the same cookie and stays signed in. */
    @Test
    void aRefreshSentAgainAfterItsReplyWasLostKeepsThePersonSignedIn() {
        ResponseEntity<JsonNode> lost = lostRefresh(first.refreshToken());

        ResponseEntity<JsonNode> again = api.refresh(first.refreshToken());

        assertThat(me(access(again))).isEqualTo(HttpStatus.OK);
        assertThat(api.refresh(api.refreshCookie(again)).getStatusCode()).isEqualTo(HttpStatus.OK);
        // What the lost reply carried is dead, and the audit log says what happened.
        assertThat(me(access(lost))).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(audits("core.auth.refresh_reply_lost")).isEqualTo(1);
        assertThat(audits("core.auth.refresh_token_reused")).isZero();
    }

    /** A refresh sent from this address with this browser, both made up. */
    ResponseEntity<JsonNode> refreshFrom(String address, String browser, String cookie) {
        return api.refresh(cookie, Map.of(HttpHeaders.USER_AGENT, browser, "X-Forwarded-For", address));
    }

    /** What the audit rows of lost replies say, the first one first. */
    List<JsonNode> lostReplyAudits() {
        return TestDatabase.owner()
                .sql("SELECT data ->> 'after' FROM audit_log WHERE tenant_id = ? AND entity_id = ?"
                        + " AND action = 'core.auth.refresh_reply_lost' ORDER BY created_at")
                .params(t.tenantId(), seller)
                .query(String.class)
                .list()
                .stream()
                .map(JsonMapper.shared()::readTree)
                .toList();
    }

    /** Issue #1636: enough to tell a phone that lost a reply from somebody else, and never where or with what. */
    @Test
    void theAuditSaysHowLongAfterAndWhetherTheAddressOrTheBrowserChanged() {
        String home = "203.0.113.7";
        String phone = "Test Browser 01 " + "x".repeat(400);
        access(refreshFrom(home, phone, first.refreshToken()));
        rotatedEarlierBy("2 hours");
        access(refreshFrom(home, phone, first.refreshToken()));
        access(refreshFrom("203.0.113.8", phone, first.refreshToken()));
        access(refreshFrom("203.0.113.8", "Test Browser 02", first.refreshToken()));

        List<JsonNode> said = lostReplyAudits();
        assertThat(said).hasSize(3).allSatisfy(row -> {
            assertThat(row.propertyNames())
                    .containsExactlyInAnyOrder(
                            "family_id", "seconds_since_rotation", "address_changed", "browser_changed");
            assertThat(row.get("seconds_since_rotation").asLong()).isBetween(7_200L, 7_800L);
            assertThat(row.toString()).doesNotContain("203.0.113", "Test Browser");
        });
        assertThat(said)
                .extracting(row -> row.get("address_changed").asBoolean())
                .containsExactly(false, true, false);
        assertThat(said)
                .extracting(row -> row.get("browser_changed").asBoolean())
                .containsExactly(false, false, true);
    }

    /** Several replies lost in a row (a slow page, reloaded again and again) leave one session, the last given out. */
    @Test
    void repliesLostInARowLeaveOneSession() {
        lostRefresh(first.refreshToken());
        lostRefresh(first.refreshToken());
        lostRefresh(first.refreshToken());
        ResponseEntity<JsonNode> last = api.refresh(first.refreshToken());

        assertThat(current(seller)).isEqualTo(1);
        assertThat(me(access(last))).isEqualTo(HttpStatus.OK);
        assertThat(audits("core.auth.refresh_reply_lost")).isEqualTo(3);
    }

    /** One cookie is good for three lost replies; sent once more it is a reuse, though nobody used what it gave out. */
    @Test
    void theFourthLostReplyOfOneCookieIsAReuse() {
        for (int sent = 0; sent < 4; sent++) {
            lostRefresh(first.refreshToken());
        }
        assertThat(audits("core.auth.refresh_reply_lost")).isEqualTo(3);

        assertReuseEndsTheFamily(first.refreshToken());
    }

    /** The count is of one cookie: the next cookie of the session starts its own. */
    @Test
    void theNextCookieHasItsOwnCount() {
        for (int sent = 0; sent < 3; sent++) {
            lostRefresh(first.refreshToken());
        }
        ResponseEntity<JsonNode> arrived = api.refresh(first.refreshToken());
        assertThat(me(access(arrived))).isEqualTo(HttpStatus.OK);
        String next = api.refreshCookie(arrived);
        lostRefresh(next);

        assertThat(me(access(api.refresh(next)))).isEqualTo(HttpStatus.OK);
    }

    /** A reply lost later in the same session is no different from the first one. */
    @Test
    void aReplyLostLaterInTheSessionIsRecoveredToo() {
        ResponseEntity<JsonNode> second = api.refresh(first.refreshToken());
        assertThat(me(access(second))).isEqualTo(HttpStatus.OK);
        String cookie = api.refreshCookie(second);
        lostRefresh(cookie);

        assertThat(me(access(api.refresh(cookie)))).isEqualTo(HttpStatus.OK);
    }

    /** The access token the page still holds is of the session before: using it does not mean the reply arrived. */
    @Test
    void theOldAccessTokenDoesNotCountAsUseOfTheLostReply() {
        lostRefresh(first.refreshToken());
        assertThat(me(first.accessToken())).isEqualTo(HttpStatus.OK);

        assertThat(me(access(api.refresh(first.refreshToken())))).isEqualTo(HttpStatus.OK);
    }

    // ---- The time it holds for, and the limits it must not move ---------------------------

    /** The case measured in a pilot shop (issue #1633), then a phone left over a weekend, just inside the three days. */
    @Test
    void aPhoneOpenedAgainWithinThreeDaysStaysSignedIn() {
        for (String away : List.of("3 hours 39 minutes", "71 hours 55 minutes")) {
            Session session = api.signIn(seller, email, Api.PASSWORD, null);
            lostRefresh(session.refreshToken());
            rotatedEarlierBy(away);

            assertThat(me(access(api.refresh(session.refreshToken())))).as(away).isEqualTo(HttpStatus.OK);
        }
        assertThat(audits("core.auth.refresh_reply_lost")).isEqualTo(2);
        assertThat(audits("core.auth.refresh_token_reused")).isZero();
    }

    @Test
    void theOldCookieIsAReuseOnceThreeDaysHavePassed() {
        lostRefresh(first.refreshToken());
        rotatedEarlierBy("72 hours");

        assertReuseEndsTheFamily(first.refreshToken());
    }

    /** The three days count from the first rotation: sending the cookie again never makes them longer. */
    @Test
    void sendingItAgainDoesNotStartTheThreeDaysAgain() {
        lostRefresh(first.refreshToken());
        rotatedEarlierBy("40 hours");
        lostRefresh(first.refreshToken());
        rotatedEarlierBy("33 hours");

        assertReuseEndsTheFamily(first.refreshToken());
    }

    /** The cookie's own idle or absolute limit falls on the second of the three days: good until then, and not after. */
    @Test
    void aLimitThatFallsInsideTheThreeDaysStillHolds() {
        for (String limit : List.of("idle_expires_at", "expires_at")) {
            Session session = api.signIn(seller, email, Api.PASSWORD, null);
            UUID family = familyOfNewest();
            lostRefresh(session.refreshToken());
            rotatedEarlierBy("30 hours");
            String moved = "UPDATE auth_sessions SET " + limit
                    + " = now() + ?::interval WHERE family_id = ? AND rotated_at IS NOT NULL";
            TestDatabase.owner().sql(moved).params("10 minutes", family).update();
            lostRefresh(session.refreshToken());

            TestDatabase.owner().sql(moved).params("-1 minute", family).update();

            assertThat(code(api.refresh(session.refreshToken()))).as(limit).isEqualTo("session_revoked");
            assertThat(liveIn(family)).as(limit).isZero();
        }
    }

    @Test
    void neitherTheIdleNorTheAbsoluteLimitMoves() {
        lostRefresh(first.refreshToken());
        // Whole days back, so a limit counted from now again would show.
        TestDatabase.owner()
                .sql("UPDATE auth_sessions SET expires_at = expires_at - interval '20 days',"
                        + " idle_expires_at = idle_expires_at - interval '3 days' WHERE user_id = ?")
                .param(seller)
                .update();
        Map<String, Object> before = expiries();

        access(api.refresh(first.refreshToken()));

        assertThat(expiries()).isEqualTo(before);
    }

    /** A cookie past its own idle or absolute limit brings nothing back, however recent its rotation. */
    @Test
    void aCookiePastItsOwnLimitsBringsNothingBack() {
        for (String limit : List.of("idle_expires_at", "expires_at")) {
            UUID person = Api.staff(t, Api.email("late"), new Role("cashier", t.headOffice()));
            String login = TestDatabase.owner()
                    .sql("SELECT email FROM users WHERE id = ?")
                    .param(person)
                    .query(String.class)
                    .single();
            Session session = api.signIn(person, login, Api.PASSWORD, null);
            lostRefresh(session.refreshToken());
            TestDatabase.owner()
                    .sql("UPDATE auth_sessions SET " + limit
                            + " = now() - interval '1 minute' WHERE user_id = ? AND rotated_at IS NOT NULL")
                    .param(person)
                    .update();

            assertThat(code(api.refresh(session.refreshToken()))).as(limit).isEqualTo("session_revoked");
            assertThat(live(person)).as(limit).isZero();
        }
    }

    // ---- Two holders of one cookie --------------------------------------------------------

    /** A thief sends a cookie whose successor the person is already working with. */
    @Test
    void aStolenCookieIsAReuseOnceTheNewAccessTokenWasUsed() {
        ResponseEntity<JsonNode> arrived = api.refresh(first.refreshToken());
        assertThat(me(access(arrived))).isEqualTo(HttpStatus.OK);

        assertReuseEndsTheFamily(first.refreshToken());
        assertThat(me(access(arrived))).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    /** The successor was refreshed and its access token never sent: that is use as well. */
    @Test
    void aStolenCookieIsAReuseOnceTheNewCookieWasRefreshed() {
        ResponseEntity<JsonNode> arrived = api.refresh(first.refreshToken());
        access(api.refresh(api.refreshCookie(arrived)));

        assertReuseEndsTheFamily(first.refreshToken());
    }

    /** Only the direct predecessor may be sent again, even while the newest session is unused. */
    @Test
    void aCookieOlderThanTheDirectPredecessorIsAlwaysAReuse() {
        ResponseEntity<JsonNode> second = api.refresh(first.refreshToken());
        lostRefresh(api.refreshCookie(second));

        assertReuseEndsTheFamily(first.refreshToken());
    }

    /** The thief came first and works with the session: the person's next refresh throws both out. */
    @Test
    void aThiefWhoRefreshedFirstAndUsedItIsThrownOut() {
        ResponseEntity<JsonNode> thief = api.refresh(first.refreshToken());
        assertThat(me(access(thief))).isEqualTo(HttpStatus.OK);

        assertReuseEndsTheFamily(first.refreshToken());
        assertThat(me(access(thief))).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(code(api.refresh(api.refreshCookie(thief)))).isEqualTo("session_revoked");
    }

    /** The thief came first and waited: what they hold died when the person refreshed, and showing it ends the family. */
    @Test
    void aThiefWhoRefreshedFirstAndWaitedHoldsNothing() {
        ResponseEntity<JsonNode> thief = api.refresh(first.refreshToken());
        ResponseEntity<JsonNode> person = api.refresh(first.refreshToken());
        assertThat(me(access(person))).isEqualTo(HttpStatus.OK);

        assertThat(me(access(thief))).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(me(access(person))).isEqualTo(HttpStatus.OK);
        assertReuseEndsTheFamily(api.refreshCookie(thief));
        assertThat(me(access(person))).isEqualTo(HttpStatus.UNAUTHORIZED);
        // Shown once more it finds nothing left to end, and writes no second audit row.
        assertThat(code(api.refresh(api.refreshCookie(thief)))).isEqualTo("session_revoked");
        assertThat(audits("core.auth.refresh_token_reused")).isEqualTo(1);
    }

    /** The thief came second, before the person used what they were given: the person's own next step ends it for both. */
    @Test
    void aThiefWhoReplacesAnUnusedSessionIsFoundOut() {
        ResponseEntity<JsonNode> person = api.refresh(first.refreshToken());
        ResponseEntity<JsonNode> thief = api.refresh(first.refreshToken());
        assertThat(me(access(thief))).isEqualTo(HttpStatus.OK);

        assertThat(me(access(person))).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertReuseEndsTheFamily(api.refreshCookie(person));
        assertThat(me(access(thief))).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    /** The reply was lost and only the thief sends the cookie, two days later: the person's next opening ends it for both. */
    @Test
    void aThiefWhoComesAloneBeforeThePersonIsFoundOut() {
        lostRefresh(first.refreshToken());
        rotatedEarlierBy("48 hours");
        ResponseEntity<JsonNode> thief = api.refresh(first.refreshToken());
        assertThat(me(access(thief))).isEqualTo(HttpStatus.OK);

        assertReuseEndsTheFamily(first.refreshToken());
        assertThat(me(access(thief))).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    /** A token rotated by the release before this one names no successor, so nothing says whether that one was used. */
    @Test
    void aCookieRotatedBeforeThisReleaseStaysAReuse() {
        lostRefresh(first.refreshToken());
        TestDatabase.owner()
                .sql("UPDATE auth_sessions SET replaced_by = NULL WHERE user_id = ?")
                .param(seller)
                .update();

        assertReuseEndsTheFamily(first.refreshToken());
    }

    /** The first use cannot be written: the request is not served, so no use goes unrecorded. The next one is served. */
    @Test
    void aRequestWhoseFirstUseCannotBeWrittenIsNotServed() {
        ResponseEntity<JsonNode> arrived = api.refresh(first.refreshToken());
        TestDatabase.owner().sql("""
                        CREATE FUNCTION test_refuse_first_use() RETURNS trigger LANGUAGE plpgsql AS
                        $$ BEGIN RAISE EXCEPTION 'test: the first use cannot be written'; END $$
                        """).update();
        try {
            TestDatabase.owner()
                    .sql("CREATE TRIGGER test_refuse_first_use BEFORE UPDATE OF first_used_at ON auth_sessions"
                            + " FOR EACH ROW WHEN (NEW.user_id = '" + seller
                            + "') EXECUTE FUNCTION test_refuse_first_use()")
                    .update();

            // A sign-out, so a request served all the same would show in the sessions.
            assertThat(api.postForText("/api/v1/auth/logout", null, access(arrived))
                            .getStatusCode()
                            .is5xxServerError())
                    .isTrue();
            assertThat(current(seller)).isEqualTo(1);
        } finally {
            TestDatabase.owner()
                    .sql("DROP FUNCTION test_refuse_first_use() CASCADE")
                    .update();
        }
        assertThat(me(access(arrived))).isEqualTo(HttpStatus.OK);
    }

    // ---- What ends a session still ends it ------------------------------------------------

    /** Sign out with the access token the page still holds: neither the old cookie nor the lost reply comes back. */
    @Test
    void signOutAfterALostReplyEndsTheSession() {
        for (String path : List.of("/api/v1/auth/logout", "/api/v1/auth/logout-everywhere")) {
            Session session = api.signIn(seller, email, Api.PASSWORD, null);
            ResponseEntity<JsonNode> lost = lostRefresh(session.refreshToken());
            assertThat(api.post(path, null, session.accessToken()).getStatusCode())
                    .isEqualTo(HttpStatus.NO_CONTENT);

            assertThat(code(api.refresh(session.refreshToken()))).as(path).isEqualTo("session_revoked");
            assertThat(code(api.refresh(api.refreshCookie(lost)))).as(path).isEqualTo("session_revoked");
            assertThat(me(access(lost))).as(path).isEqualTo(HttpStatus.UNAUTHORIZED);
        }
        assertThat(audits("core.auth.refresh_reply_lost")).isZero();
    }

    @Test
    void aDeactivatedPersonGetsNothingBack() {
        lostRefresh(first.refreshToken());
        // The status alone, as if the sessions had been missed: the refresh itself must refuse.
        TestDatabase.owner()
                .sql("UPDATE users SET status = 'deactivated' WHERE id = ?")
                .param(seller)
                .update();

        assertThat(code(api.refresh(first.refreshToken()))).isEqualTo("session_revoked");
        assertThat(live(seller)).isZero();
        assertThat(audits("core.auth.refresh_reply_lost")).isZero();
    }

    @Test
    void aResetOfTheSecondFactorAfterALostReplyEndsTheSession() {
        Api.requireTwoStepForAdmins(t);
        String adminEmail = Api.email("admin");
        UUID admin = Api.staff(t, adminEmail, new Role("tenant_admin", null));
        Session adminSession = api.signIn(admin, adminEmail, Api.PASSWORD, null);
        String otherEmail = Api.email("admin2");
        UUID other = Api.staff(t, otherEmail, new Role("tenant_admin", null));
        Session otherSession = api.signIn(other, otherEmail, Api.PASSWORD, null);
        lostRefresh(adminSession.refreshToken());

        assertThat(api.post("/api/v1/users/" + admin + "/mfa/reset", null, otherSession.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        assertThat(code(api.refresh(adminSession.refreshToken()))).isEqualTo("session_revoked");
        assertThat(live(admin)).isZero();
    }

    /** Two-step sign-in became required while the reply was on its way: the session is not renewed (ADR-046). */
    @Test
    void aSessionThatNowNeedsASecondFactorIsNotGivenBack() {
        lostRefresh(first.refreshToken());
        TestDatabase.owner().sql("""
                        INSERT INTO tenant_settings (id, tenant_id, settings) VALUES (?, ?, '{"require_mfa_all_staff": true}')
                        ON CONFLICT (tenant_id) DO UPDATE
                           SET settings = tenant_settings.settings || '{"require_mfa_all_staff": true}'
                        """).params(UUID.randomUUID(), t.tenantId()).update();

        ResponseEntity<JsonNode> refused = api.refresh(first.refreshToken());

        assertThat(refused.getBody().get("status").asString()).isEqualTo("sign_in_required");
        assertThat(refused.getBody().get("access_token").isNull()).isTrue();
        assertThat(live(seller)).isZero();
    }

    // ---- At the same moment ---------------------------------------------------------------

    /** The new access token's first request and the old cookie arrive together: one of them holds, never both. */
    @Test
    void theFirstUseAndTheOldCookieNeverBothSucceed() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            Session session = api.signIn(seller, email, Api.PASSWORD, null);
            String arrived = access(api.refresh(session.refreshToken()));

            List<ResponseEntity<JsonNode>> answers =
                    together(() -> api.get("/api/v1/me", arrived), () -> api.refresh(session.refreshToken()));

            assertThat(answers.stream().filter(LostRefreshReplyIT::ok))
                    .as("round %s: %s", round, answers)
                    .hasSize(1);
        }
    }

    /**
     * The same race with its order fixed: the first use is written and not yet committed when the old cookie arrives. The
     * refresh waits for it and then finds the session used; a check made before the wait would have replaced it.
     */
    @Test
    void anOldCookieThatWaitsForTheFirstUseIsAReuse() throws Exception {
        lostRefresh(first.refreshToken());
        try (Connection use = TestDatabase.ownerDataSource().getConnection()) {
            use.setAutoCommit(false);
            onSuccessor(use, "first_used_at = now()");
            CompletableFuture<ResponseEntity<JsonNode>> refresh =
                    CompletableFuture.supplyAsync(() -> api.refresh(first.refreshToken()));
            waitingOn(use);
            use.commit();

            assertThat(code(refresh.get(30, TimeUnit.SECONDS))).isEqualTo("session_revoked");
        }
        assertThat(live(seller)).isZero();
    }

    /** The other order: the replacement is not yet committed when the first request comes, which waits and is refused. */
    @Test
    void aFirstUseThatWaitsForTheReplacementIsRefused() throws Exception {
        String arrived = access(api.refresh(first.refreshToken()));
        try (Connection replacing = TestDatabase.ownerDataSource().getConnection()) {
            replacing.setAutoCommit(false);
            onSuccessor(replacing, "revoked_at = now(), revoked_reason = 'reply_lost'");
            CompletableFuture<ResponseEntity<JsonNode>> use =
                    CompletableFuture.supplyAsync(() -> api.get("/api/v1/me", arrived));
            waitingOn(replacing);
            replacing.commit();

            assertThat(code(use.get(30, TimeUnit.SECONDS))).isEqualTo("session_revoked");
        }
    }

    /**
     * A sign-out that arrives while a refresh has written its new session and not committed it. The refresh is held at its
     * audit row. Without the lock on the user's row the sign-out would wait on the old session, and miss the new one.
     */
    @Test
    void aSignOutWaitsForARefreshAndEndsWhatItAdded() throws Exception {
        assertThat(me(first.accessToken())).isEqualTo(HttpStatus.OK);
        lostRefresh(first.refreshToken());
        try (Connection held = TestDatabase.ownerDataSource().getConnection();
                Statement statement = held.createStatement()) {
            held.setAutoCommit(false);
            statement.execute("LOCK TABLE audit_log IN SHARE MODE");
            CompletableFuture<ResponseEntity<JsonNode>> refresh =
                    CompletableFuture.supplyAsync(() -> api.refresh(first.refreshToken()));
            int refreshing = waitingOn(held);
            CompletableFuture<ResponseEntity<JsonNode>> signOut =
                    CompletableFuture.supplyAsync(() -> api.post("/api/v1/auth/logout", null, first.accessToken()));
            waitingOn(refreshing);
            held.commit();

            access(refresh.get(30, TimeUnit.SECONDS));
            assertThat(signOut.get(30, TimeUnit.SECONDS).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
        }
        assertThat(live(seller)).isZero();
    }

    /** Writes to the seller's newest session, neither rotated nor revoked, in a transaction the test holds open. */
    void onSuccessor(Connection connection, String set) throws SQLException {
        try (PreparedStatement update = connection.prepareStatement("UPDATE auth_sessions SET " + set
                + " WHERE user_id = ? AND rotated_at IS NULL AND revoked_at IS NULL")) {
            update.setObject(1, seller);
            assertThat(update.executeUpdate()).isEqualTo(1);
        }
    }

    static int waitingOn(Connection connection) throws Exception {
        try (Statement statement = connection.createStatement();
                ResultSet pid = statement.executeQuery("SELECT pg_backend_pid()")) {
            pid.next();
            return waitingOn(pid.getInt(1));
        }
    }

    /** The backend that waits on a lock the given backend holds, once there is one (10 seconds at most). */
    static int waitingOn(int pid) throws InterruptedException {
        for (int i = 0; i < 200; i++) {
            List<Integer> waiting = TestDatabase.owner()
                    .sql("SELECT pid FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))")
                    .param(pid)
                    .query(Integer.class)
                    .list();
            if (!waiting.isEmpty()) {
                return waiting.getFirst();
            }
            Thread.sleep(50);
        }
        throw new AssertionError("nothing waited on backend " + pid);
    }

    /** The new cookie and the old one are refreshed together: whatever the order, the family is over. */
    @Test
    void theNewCookieAndTheOldOneRefreshedTogetherEndTheFamily() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            Session session = api.signIn(seller, email, Api.PASSWORD, null);
            String arrived = api.refreshCookie(api.refresh(session.refreshToken()));
            UUID family = familyOfNewest();

            List<ResponseEntity<JsonNode>> answers =
                    together(() -> api.refresh(arrived), () -> api.refresh(session.refreshToken()));

            assertThat(answers.stream().filter(LostRefreshReplyIT::ok))
                    .as("round %s: %s", round, answers)
                    .hasSize(1);
            assertThat(liveIn(family)).as("round %s", round).isZero();
        }
    }

    /** Sign out while the old cookie is sent again: no session is added behind the sign-out. */
    @Test
    void aSignOutAtTheSameMomentLeavesNoSession() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            Session session = api.signIn(seller, email, Api.PASSWORD, null);
            lostRefresh(session.refreshToken());
            UUID family = familyOfNewest();

            List<ResponseEntity<JsonNode>> answers = together(
                    () -> api.post("/api/v1/auth/logout", null, session.accessToken()),
                    () -> api.refresh(session.refreshToken()));

            assertThat(answers.getFirst().getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
            assertThat(liveIn(family)).as("round %s", round).isZero();
        }
    }

    UUID familyOfNewest() {
        return TestDatabase.owner()
                .sql("SELECT family_id FROM auth_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
                .param(seller)
                .query(UUID.class)
                .single();
    }

    long liveIn(UUID family) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM auth_sessions WHERE family_id = ? AND revoked_at IS NULL")
                .param(family)
                .query(Long.class)
                .single();
    }

    // ---- Platform operators ---------------------------------------------------------------

    long platformAudits(String action, UUID operator) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM platform_audit_log WHERE action = ? AND platform_user_id = ?")
                .params(action, operator)
                .query(Long.class)
                .single();
    }

    /** An operator's cookie is good for five minutes, not three days. */
    @Test
    void aPlatformOperatorHasFiveMinutes() {
        Api platform = Api.platform(http);
        String login = Api.email("operator");
        UUID operator = Api.platformUser(login);
        Session session = platform.signIn(operator, login, Api.PASSWORD, null);
        access(platform.refresh(session.refreshToken()));
        rotatedEarlier(operator, "4 minutes");
        access(platform.refresh(session.refreshToken()));
        rotatedEarlier(operator, "2 minutes");

        assertThat(code(platform.refresh(session.refreshToken()))).isEqualTo("session_revoked");
        assertThat(platformAudits("core.auth.refresh_token_reused", operator)).isEqualTo(1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM platform_sessions WHERE platform_user_id = ? AND revoked_at IS NULL")
                        .param(operator)
                        .query(Long.class)
                        .single())
                .isZero();
    }

    static void rotatedEarlier(UUID operator, String interval) {
        TestDatabase.owner()
                .sql("UPDATE platform_sessions SET rotated_at = rotated_at - ?::interval WHERE platform_user_id = ?")
                .params(interval, operator)
                .update();
    }

    /** The same rules on the platform console: a lost reply is recovered, a used one makes the old cookie a reuse. */
    @Test
    void aPlatformOperatorHasTheSameRules() {
        Api platform = Api.platform(http);
        String login = Api.email("operator");
        UUID operator = Api.platformUser(login);
        Session session = platform.signIn(operator, login, Api.PASSWORD, null);
        ResponseEntity<JsonNode> lost = platform.refresh(session.refreshToken());

        String again = access(platform.refresh(session.refreshToken()));

        assertThat(platform.get("/api/v1/platform/me", access(lost)).getStatusCode())
                .isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(platform.get("/api/v1/platform/me", again).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(platformAudits("core.auth.refresh_reply_lost", operator)).isEqualTo(1);

        assertThat(code(platform.refresh(session.refreshToken()))).isEqualTo("session_revoked");
        assertThat(platform.get("/api/v1/platform/me", again).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(platformAudits("core.auth.refresh_token_reused", operator)).isEqualTo(1);
    }
}
